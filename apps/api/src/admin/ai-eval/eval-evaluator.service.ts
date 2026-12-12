import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { isPrismaUniqueConstraintError } from '@api/common/prisma/prisma-error';
import { hashPrompt } from '@api/admin/rag/judge-prompts';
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
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    return this.prisma.evalEvaluator.findMany({
      orderBy: { key: 'asc' },
      include: {
        activeVersion: true,
        versions: {
          where: { isDeleted: false },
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
        return tx.evalEvaluator.update({
          where: { id: evaluator.id },
          data: { activeVersionId: version.id },
          include: { activeVersion: true },
        });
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
      });
      if (!evaluator) throw new NotFoundException('评测判官不存在');
      if (evaluator.source === 'BUILTIN') {
        throw new BadRequestException(
          '内置判官版本不可修改；请新建 CUSTOM 判官再编辑',
        );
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
          promptHash: hashPrompt(dto.promptTemplate),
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
      return version;
    });
  }

  /** 回滚：只切换激活指针，历史版本内容与历史运行不动。 */
  async activate(evaluatorId: string, versionId: string) {
    const version = await this.prisma.evalEvaluatorVersion.findFirst({
      where: { id: versionId, evaluatorId, isDeleted: false },
    });
    if (!version) throw new NotFoundException('判官版本不存在或已删除');
    return this.prisma.evalEvaluator.update({
      where: { id: evaluatorId },
      data: { activeVersionId: version.id },
      include: { activeVersion: true },
    });
  }

  /** 停用：清空激活指针；历史与版本内容保留。 */
  async deactivate(evaluatorId: string) {
    const evaluator = await this.prisma.evalEvaluator.findUnique({
      where: { id: evaluatorId },
      select: { id: true },
    });
    if (!evaluator) throw new NotFoundException('评测判官不存在');
    return this.prisma.evalEvaluator.update({
      where: { id: evaluatorId },
      data: { activeVersionId: null },
      include: { activeVersion: true },
    });
  }

  async softDeleteVersion(versionId: string) {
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

      return tx.evalEvaluatorVersion.update({
        where: { id: versionId },
        data: { isDeleted: true, deletedAt: new Date() },
      });
    });
  }

  async restoreVersion(versionId: string) {
    const version = await this.prisma.evalEvaluatorVersion.findUnique({
      where: { id: versionId },
      select: { id: true, isDeleted: true },
    });
    if (!version) throw new NotFoundException('判官版本不存在');
    if (!version.isDeleted) return version;
    return this.prisma.evalEvaluatorVersion.update({
      where: { id: versionId },
      data: { isDeleted: false, deletedAt: null },
    });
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
