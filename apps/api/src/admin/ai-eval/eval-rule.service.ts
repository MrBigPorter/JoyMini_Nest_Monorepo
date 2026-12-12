import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { CreateEvalRuleVersionDto } from './dto/eval-config.dto';

/**
 * 评测规则与指派服务（本轮只做配置读写，不执行采样/过滤）。
 *
 * 规则按 `ruleKey` 追加版本行；当前版本 = 同 key 下未删除的最大 version。
 * 指派用 `enabledAt/disabledAt` 表达生效区间：停用只关区间，不删行。
 */
@Injectable()
export class EvalRuleService {
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    const rules = await this.prisma.evalRule.findMany({
      orderBy: [{ ruleKey: 'asc' }, { version: 'desc' }],
      include: {
        assignments: {
          orderBy: { enabledAt: 'desc' },
          include: { evaluatorVersion: true },
        },
      },
    });
    return rules.map((rule) => ({
      ...rule,
      assignments: rule.assignments.map((assignment) => ({
        ...assignment,
        active: assignment.disabledAt === null,
      })),
    }));
  }

  async appendVersion(dto: CreateEvalRuleVersionDto, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        'SELECT pg_advisory_xact_lock(hashtext($1))::text',
        `eval-rule:${dto.ruleKey}`,
      );
      const aggregate = await tx.evalRule.aggregate({
        where: { ruleKey: dto.ruleKey },
        _max: { version: true },
      });
      return tx.evalRule.create({
        data: {
          ruleKey: dto.ruleKey,
          version: (aggregate._max.version ?? 0) + 1,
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
    });
  }

  /** 指派（或重新启用）一个判官版本；重复指派幂等。 */
  async assign(ruleId: string, evaluatorVersionId: string, actorId?: string) {
    const [rule, version] = await Promise.all([
      this.prisma.evalRule.findUnique({
        where: { id: ruleId },
        select: { id: true, isDeleted: true },
      }),
      this.prisma.evalEvaluatorVersion.findUnique({
        where: { id: evaluatorVersionId },
        select: { id: true, isDeleted: true },
      }),
    ]);
    if (!rule || rule.isDeleted) throw new NotFoundException('评测规则不存在');
    if (!version || version.isDeleted) {
      throw new NotFoundException('判官版本不存在或已删除');
    }

    return this.prisma.evalRuleEvaluatorAssignment.upsert({
      where: {
        ruleId_evaluatorVersionId: { ruleId, evaluatorVersionId },
      },
      create: { ruleId, evaluatorVersionId, createdBy: actorId },
      update: { disabledAt: null },
      include: { evaluatorVersion: true },
    });
  }

  /** 停用指派：关闭生效区间，历史行保留。 */
  async disableAssignment(assignmentId: string) {
    const assignment = await this.prisma.evalRuleEvaluatorAssignment.findUnique(
      {
        where: { id: assignmentId },
        select: { id: true, disabledAt: true },
      },
    );
    if (!assignment) throw new NotFoundException('规则指派不存在');
    if (assignment.disabledAt) return assignment;
    return this.prisma.evalRuleEvaluatorAssignment.update({
      where: { id: assignmentId },
      data: { disabledAt: new Date() },
    });
  }
}
