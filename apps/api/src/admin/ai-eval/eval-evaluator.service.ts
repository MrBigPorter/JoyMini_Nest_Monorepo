import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { isPrismaUniqueConstraintError } from '@api/common/prisma/prisma-error';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { hashPrompt } from '@api/admin/rag/judge-prompts';
import { hashCanonical } from './eval-canonical-json';
import {
  CreateEvalEvaluatorDto,
  CreateEvaluatorVersionDto,
} from './dto/eval-config.dto';

/**
 * 判官（evaluator）版本服务。
 *
 * 不变式：
 * - 版本内容只增不改：编辑 = 新建版本 + 切换激活指针；回滚 = 只改指针。
 * - 被分数或规则指派引用的版本不能删；内置版本永远不能删，只能停用。
 * - 草案（未被引用、非激活）可软删，也可恢复。
 */
@Injectable()
export class EvalEvaluatorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  async list() {
    return this.prisma.evalEvaluator.findMany({
      orderBy: { key: 'asc' },
      include: {
        activeVersion: true,
        // 含软删版本：UI 的历史区需要展示并允许恢复，由 isDeleted 区分。
        versions: {
          orderBy: { version: 'desc' },
        },
      },
    });
  }

  async listVersions(evaluatorId: string) {
    const evaluator = await this.prisma.evalEvaluator.findUnique({
      where: { id: evaluatorId },
      select: { id: true },
    });
    if (!evaluator) throw new NotFoundException('评测判官不存在');

    return this.prisma.evalEvaluatorVersion.findMany({
      where: { evaluatorId },
      orderBy: { version: 'desc' },
    });
  }

  /** 新建 CUSTOM 判官及其 v1，并立刻激活。 */
  async create(dto: CreateEvalEvaluatorDto, actorId?: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockKey(tx, dto.key);
        const evaluator = await tx.evalEvaluator.create({
          data: {
            key: dto.key,
            name: dto.name,
            description: dto.description,
            source: 'CUSTOM',
            createdBy: actorId,
          },
        });
        const version = await tx.evalEvaluatorVersion.create({
          data: {
            evaluatorId: evaluator.id,
            version: 1,
            promptTemplate: dto.promptTemplate,
            promptHash: hashPrompt(dto.promptTemplate),
            model: dto.model,
            vendor: dto.vendor,
            modelParams: (dto.modelParams ?? {}) as Prisma.InputJsonValue,
            outputDefinition: (dto.outputDefinition ??
              {}) as Prisma.InputJsonValue,
            variableMapping: (dto.variableMapping ??
              {}) as Prisma.InputJsonValue,
            createdBy: actorId,
          },
        });
        const created = await tx.evalEvaluator.update({
          where: { id: evaluator.id },
          data: { activeVersionId: version.id },
          include: { activeVersion: true },
        });
        await this.audit.recordTx(tx, {
          module: AUDIT_MODULE.EVAL,
          action: AUDIT_ACTION.EVAL_EVALUATOR_VERSION_CREATE,
          target: dto.key,
          from: null,
          to: 1,
          reason: dto.reason ?? null,
          actorId,
        });
        return created;
      });
    } catch (error) {
      if (isPrismaUniqueConstraintError(error)) {
        throw new ConflictException(`判官 key "${dto.key}" 已存在`);
      }
      throw error;
    }
  }

  /**
   * 基于当前内容复制出一个新版本并激活。
   * 内置判官不允许在这里派生版本：内置内容必须与代码常量一致，
   * 需要调整时请新建 CUSTOM 判官。
   */
  async createVersion(
    evaluatorId: string,
    dto: CreateEvaluatorVersionDto,
    actorId?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockKey(tx, evaluatorId);
      const evaluator = await tx.evalEvaluator.findUnique({
        where: { id: evaluatorId },
        include: { activeVersion: { select: { id: true, version: true } } },
      });
      if (!evaluator) throw new NotFoundException('评测判官不存在');
      if (evaluator.source === 'BUILTIN') {
        throw new BadRequestException(
          '内置判官版本不可修改；请新建 CUSTOM 判官再编辑',
        );
      }
      this.assertExpectedVersion(
        evaluator.activeVersion?.version ?? null,
        dto.expectedVersion,
      );

      const promptHash = hashPrompt(dto.promptTemplate);
      const fingerprint = this.versionFingerprint({
        evaluatorId,
        promptHash,
        model: dto.model,
        vendor: dto.vendor,
        modelParams: dto.modelParams ?? {},
        outputDefinition: dto.outputDefinition ?? {},
        variableMapping: dto.variableMapping ?? {},
      });

      // 复制幂等：与最新未删除版本内容完全相同则不产生新版本。
      // `force: true` 用于有意保留重复内容的场景（例如重跑历史口径）。
      const latest = await tx.evalEvaluatorVersion.findFirst({
        where: { evaluatorId, isDeleted: false },
        orderBy: { version: 'desc' },
      });
      if (
        !dto.force &&
        latest &&
        this.versionFingerprint(latest) === fingerprint
      ) {
        // 幂等命中：没有新内容，但仍记录一次「复制请求」审计。
        await this.audit.recordTx(tx, {
          module: AUDIT_MODULE.EVAL,
          action: AUDIT_ACTION.EVAL_EVALUATOR_VERSION_CREATE,
          target: evaluator.key,
          from: latest.version,
          to: latest.version,
          reason: dto.reason ?? null,
          actorId,
        });
        return { ...latest, created: false };
      }

      const aggregate = await tx.evalEvaluatorVersion.aggregate({
        where: { evaluatorId },
        _max: { version: true },
      });
      const nextVersion = (aggregate._max.version ?? 0) + 1;
      const version = await tx.evalEvaluatorVersion.create({
        data: {
          evaluatorId,
          version: nextVersion,
          promptTemplate: dto.promptTemplate,
          promptHash,
          model: dto.model,
          vendor: dto.vendor,
          modelParams: (dto.modelParams ?? {}) as Prisma.InputJsonValue,
          outputDefinition: (dto.outputDefinition ??
            {}) as Prisma.InputJsonValue,
          variableMapping: (dto.variableMapping ?? {}) as Prisma.InputJsonValue,
          createdBy: actorId,
        },
      });
      await tx.evalEvaluator.update({
        where: { id: evaluatorId },
        data: { activeVersionId: version.id },
      });
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_EVALUATOR_VERSION_CREATE,
        target: evaluator.key,
        from: evaluator.activeVersion?.version ?? null,
        to: nextVersion,
        reason: dto.reason ?? null,
        actorId,
      });
      return { ...version, created: true };
    });
  }

  /**
   * 回滚：只切换激活指针，历史版本内容与历史运行不动。
   * 携带 expectedVersion 时，指针已被别人改过就返回 409。
   */
  async activate(
    evaluatorId: string,
    versionId: string,
    expectedVersion?: number,
    reason?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockKey(tx, evaluatorId);
      const evaluator = await tx.evalEvaluator.findUnique({
        where: { id: evaluatorId },
        include: { activeVersion: { select: { id: true, version: true } } },
      });
      if (!evaluator) throw new NotFoundException('评测判官不存在');
      this.assertExpectedVersion(
        evaluator.activeVersion?.version ?? null,
        expectedVersion,
      );

      const version = await tx.evalEvaluatorVersion.findFirst({
        where: { id: versionId, evaluatorId, isDeleted: false },
      });
      if (!version) throw new NotFoundException('判官版本不存在或已删除');

      // 重复激活同一版本是幂等操作，直接返回当前状态。
      if (evaluator.activeVersionId === version.id) {
        await this.audit.recordTx(tx, {
          module: AUDIT_MODULE.EVAL,
          action: AUDIT_ACTION.EVAL_EVALUATOR_ACTIVATE,
          target: evaluator.key,
          from: version.version,
          to: version.version,
          reason: reason ?? null,
        });
        return tx.evalEvaluator.findUniqueOrThrow({
          where: { id: evaluatorId },
          include: { activeVersion: true },
        });
      }

      const updated = await tx.evalEvaluator.updateMany({
        where: { id: evaluatorId, activeVersionId: evaluator.activeVersionId },
        data: { activeVersionId: version.id },
      });
      if (updated.count === 0) {
        throw new ConflictException('判官激活版本已被其他请求修改，请刷新后重试');
      }
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_EVALUATOR_ACTIVATE,
        target: evaluator.key,
        from: evaluator.activeVersion?.version ?? null,
        to: version.version,
        reason: reason ?? null,
      });
      return tx.evalEvaluator.findUniqueOrThrow({
        where: { id: evaluatorId },
        include: { activeVersion: true },
      });
    });
  }

  /** 停用：清空激活指针；历史与版本内容保留。重复停用保持幂等。 */
  async deactivate(
    evaluatorId: string,
    expectedVersion?: number,
    reason?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockKey(tx, evaluatorId);
      const evaluator = await tx.evalEvaluator.findUnique({
        where: { id: evaluatorId },
        include: { activeVersion: { select: { id: true, version: true } } },
      });
      if (!evaluator) throw new NotFoundException('评测判官不存在');
      this.assertExpectedVersion(
        evaluator.activeVersion?.version ?? null,
        expectedVersion,
      );

      if (evaluator.activeVersionId === null) {
        await this.audit.recordTx(tx, {
          module: AUDIT_MODULE.EVAL,
          action: AUDIT_ACTION.EVAL_EVALUATOR_DEACTIVATE,
          target: evaluator.key,
          from: null,
          to: null,
          reason: reason ?? null,
        });
        return tx.evalEvaluator.findUniqueOrThrow({
          where: { id: evaluatorId },
          include: { activeVersion: true },
        });
      }
      const updated = await tx.evalEvaluator.updateMany({
        where: { id: evaluatorId, activeVersionId: evaluator.activeVersionId },
        data: { activeVersionId: null },
      });
      if (updated.count === 0) {
        throw new ConflictException('判官激活版本已被其他请求修改，请刷新后重试');
      }
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_EVALUATOR_DEACTIVATE,
        target: evaluator.key,
        from: evaluator.activeVersion?.version ?? null,
        to: null,
        reason: reason ?? null,
      });
      return tx.evalEvaluator.findUniqueOrThrow({
        where: { id: evaluatorId },
        include: { activeVersion: true },
      });
    });
  }

  async softDeleteVersion(versionId: string, reason?: string) {
    return this.prisma.$transaction(async (tx) => {
      const version = await tx.evalEvaluatorVersion.findUnique({
        where: { id: versionId },
        include: { evaluator: true },
      });
      if (!version) throw new NotFoundException('判官版本不存在');
      if (version.isDeleted) return version;
      if (version.evaluator.source === 'BUILTIN') {
        throw new BadRequestException('内置判官版本不可删除，只能停用');
      }
      if (version.evaluator.activeVersionId === version.id) {
        throw new BadRequestException(
          '该版本仍是激活版本，请先切换或停用后再删除',
        );
      }

      const [scoreCount, assignmentCount] = await Promise.all([
        tx.evalScore.count({ where: { evaluatorVersionId: versionId } }),
        tx.evalRuleEvaluatorAssignment.count({
          where: { evaluatorVersionId: versionId, disabledAt: null },
        }),
      ]);
      if (scoreCount > 0 || assignmentCount > 0) {
        throw new BadRequestException(
          `该版本已被 ${scoreCount} 条分数、${Math.max(
            assignmentCount,
            0,
          )} 条启用中的规则指派引用，不能删除；可改为停用`,
        );
      }

      const deleted = await tx.evalEvaluatorVersion.update({
        where: { id: versionId },
        data: { isDeleted: true, deletedAt: new Date() },
      });
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_EVALUATOR_DELETE,
        target: versionId,
        from: version.version,
        to: 'deleted',
        reason: reason ?? null,
      });
      return deleted;
    });
  }

  async restoreVersion(versionId: string, reason?: string) {
    return this.prisma.$transaction(async (tx) => {
      const version = await tx.evalEvaluatorVersion.findUnique({
        where: { id: versionId },
      });
      if (!version) throw new NotFoundException('判官版本不存在');
      let restored = version;
      if (version.isDeleted) {
        restored = await tx.evalEvaluatorVersion.update({
          where: { id: versionId },
          data: { isDeleted: false, deletedAt: null },
        });
      }
      await this.audit.recordTx(tx, {
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_EVALUATOR_RESTORE,
        target: versionId,
        from: version.isDeleted ? 'deleted' : version.version,
        to: version.version,
        reason: reason ?? null,
      });
      return restored;
    });
  }

  /**
   * 判官版本内容指纹：prompt hash、模型、供应商、模型参数、
   * 输出定义与变量映射共同决定。用于「复制为新版本」的幂等判定。
   */
  private versionFingerprint(version: {
    evaluatorId: string;
    promptHash: string;
    model: string;
    vendor: string;
    modelParams: unknown;
    outputDefinition: unknown;
    variableMapping: unknown;
  }): string {
    return hashCanonical({
      evaluatorId: version.evaluatorId,
      promptHash: version.promptHash,
      model: version.model,
      vendor: version.vendor,
      modelParams: version.modelParams ?? {},
      outputDefinition: version.outputDefinition ?? {},
      variableMapping: version.variableMapping ?? {},
    });
  }

  /**
   * 乐观并发校验：期望版本与当前激活版本不一致时返回 409。
   * 缺省 expectedVersion 时保持旧客户端行为。
   */
  private assertExpectedVersion(
    current: number | null,
    expected: number | undefined,
  ): void {
    if (expected === undefined) return;
    if (current === expected) return;
    throw new ConflictException(
      `判官激活版本已变化（当前 ${current ?? '未激活'}，期望 ${expected}），请刷新后重试`,
    );
  }

  /** 同一 key 的版本号分配串行化，避免并发创建拿到同一版本号。 */
  private async lockKey(
    tx: Prisma.TransactionClient,
    key: string,
  ): Promise<void> {
    await tx.$queryRawUnsafe(
      'SELECT pg_advisory_xact_lock(hashtext($1))::text',
      `eval-evaluator:${key}`,
    );
  }
}
