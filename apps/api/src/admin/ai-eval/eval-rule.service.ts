import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { CreateEvalRuleVersionDto } from './dto/eval-config.dto';

/**
 * 评测规则与指派服务（本轮只做配置读写，不执行采样/过滤）。
 *
 * 规则按 `ruleKey` 追加版本行；当前版本 = 同 key 下未删除的最大 version。
 * 指派用 `enabledAt/disabledAt` 表达生效区间：停用只关区间，不删行。
 */
@Injectable()
export class EvalRuleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  async list() {
    const rules = await this.prisma.evalRule.findMany({
      orderBy: [{ ruleKey: 'asc' }, { version: 'desc' }],
      include: {
        assignments: {
          orderBy: { enabledAt: 'desc' },
          include: {
            evaluatorVersion: {
              include: { evaluator: { select: { key: true, name: true } } },
            },
          },
        },
      },
    });
    // 当前版本 = 同 ruleKey 下未删除的最大 version；列表已按版本倒序，
    // 每个 key 第一次出现的那行就是当前版本，UI 直接看 isCurrent。
    const seen = new Set<string>();
    return rules.map((rule) => {
      const isCurrent = !seen.has(rule.ruleKey);
      seen.add(rule.ruleKey);
      return {
        ...rule,
        isCurrent,
        assignments: rule.assignments.map((assignment) => ({
          ...assignment,
          active: assignment.disabledAt === null,
        })),
      };
    });
  }

  async appendVersion(dto: CreateEvalRuleVersionDto, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockRuleKey(tx, dto.ruleKey);
      const aggregate = await tx.evalRule.aggregate({
        where: { ruleKey: dto.ruleKey },
        _max: { version: true },
      });
      const currentVersion = aggregate._max.version ?? 0;
      this.assertExpectedVersion(currentVersion, dto.expectedVersion);

      const created = await tx.evalRule.create({
        data: {
          ruleKey: dto.ruleKey,
          version: currentVersion + 1,
          name: dto.name,
          targetObject: dto.targetObject,
          filter: (dto.filter ?? undefined) as
            | Prisma.InputJsonValue
            | undefined,
          sampling: dto.sampling,
          delayMs: dto.delayMs,
          createdBy: actorId,
        },
      });
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_RULE_WRITE,
        target: dto.ruleKey,
        from: currentVersion,
        to: created.version,
        reason: dto.reason ?? null,
        actorId,
      });
      return created;
    });
  }

  /**
   * 指派（或重新启用）一个判官版本；重复指派幂等。
   * expectedVersion 指规则的当前版本：两人基于同一规则版本改指派时，
   * 后手在规则被追加新版本后收到 409。
   */
  async assign(
    ruleId: string,
    evaluatorVersionId: string,
    actorId?: string,
    expectedVersion?: number,
    reason?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const rule = await tx.evalRule.findUnique({
        where: { id: ruleId },
        select: { id: true, ruleKey: true, isDeleted: true },
      });
      if (!rule || rule.isDeleted) {
        throw new NotFoundException('评测规则不存在');
      }
      await this.lockRuleKey(tx, rule.ruleKey);
      this.assertExpectedVersion(
        await this.currentRuleVersion(tx, rule.ruleKey),
        expectedVersion,
      );

      const version = await tx.evalEvaluatorVersion.findUnique({
        where: { id: evaluatorVersionId },
        select: { id: true, isDeleted: true },
      });
      if (!version || version.isDeleted) {
        throw new NotFoundException('判官版本不存在或已删除');
      }

      const assignment = await tx.evalRuleEvaluatorAssignment.upsert({
        where: {
          ruleId_evaluatorVersionId: { ruleId, evaluatorVersionId },
        },
        create: { ruleId, evaluatorVersionId, createdBy: actorId },
        update: { disabledAt: null },
        include: { evaluatorVersion: true },
      });
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_RULE_ASSIGN,
        target: ruleId,
        from: null,
        to: evaluatorVersionId,
        reason: reason ?? null,
        actorId,
      });
      return assignment;
    });
  }

  /** 停用指派：关闭生效区间，历史行保留；重复停用保持幂等。 */
  async disableAssignment(
    assignmentId: string,
    expectedVersion?: number,
    reason?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const assignment =
        await tx.evalRuleEvaluatorAssignment.findUnique({
          where: { id: assignmentId },
          select: { id: true, ruleId: true, disabledAt: true },
        });
      if (!assignment) throw new NotFoundException('规则指派不存在');

      const rule = await tx.evalRule.findUnique({
        where: { id: assignment.ruleId },
        select: { ruleKey: true },
      });
      if (rule) {
        await this.lockRuleKey(tx, rule.ruleKey);
        this.assertExpectedVersion(
          await this.currentRuleVersion(tx, rule.ruleKey),
          expectedVersion,
        );
      }

      if (assignment.disabledAt) {
        await this.audit.recordTx(tx, {
          module: AUDIT_MODULE.EVAL,
          action: AUDIT_ACTION.EVAL_RULE_ASSIGN,
          target: assignmentId,
          from: 'disabled',
          to: 'disabled',
          reason: reason ?? null,
        });
        return assignment;
      }
      const disabled = await tx.evalRuleEvaluatorAssignment.update({
        where: { id: assignmentId },
        data: { disabledAt: new Date() },
      });
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_RULE_ASSIGN,
        target: assignmentId,
        from: 'enabled',
        to: 'disabled',
        reason: reason ?? null,
      });
      return disabled;
    });
  }

  private async currentRuleVersion(
    tx: Prisma.TransactionClient,
    ruleKey: string,
  ): Promise<number> {
    const aggregate = await tx.evalRule.aggregate({
      where: { ruleKey },
      _max: { version: true },
    });
    return aggregate._max.version ?? 0;
  }

  /** 与 appendVersion 共用同一把对象锁：规则版本与指派变更串行化。 */
  private async lockRuleKey(
    tx: Prisma.TransactionClient,
    ruleKey: string,
  ): Promise<void> {
    await tx.$queryRawUnsafe(
      'SELECT pg_advisory_xact_lock(hashtext($1))::text',
      `eval-rule:${ruleKey}`,
    );
  }

  private assertExpectedVersion(
    current: number,
    expected: number | undefined,
  ): void {
    if (expected === undefined) return;
    if (current === expected) return;
    throw new ConflictException(
      `规则版本已变化（当前 ${current}，期望 ${expected}），请刷新后重试`,
    );
  }
}
