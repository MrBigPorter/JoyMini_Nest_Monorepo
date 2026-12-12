import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { isPrismaUniqueConstraintError } from '@api/common/prisma/prisma-error';
import {
  JudgeMappingValidationError,
  normalizeVariableMapping,
} from '@api/admin/rag/judge-input-spec';
import {
  BUILTIN_JUDGE_INPUT_MAPPING,
  type VariableMappingDefinition,
} from '@api/admin/rag/variable-mapping.definitions';
import { hashCanonical } from './eval-canonical-json';
import {
  CreateVariableMappingDto,
  CreateVariableMappingVersionDto,
} from './dto/eval-config.dto';

/**
 * 变量映射服务。
 *
 * 不变式：
 * - 版本内容只增不改：编辑 = 新版本 + 切激活指针；回滚 = 只改指针。
 * - 内置映射与代码常量保持一致，不允许在库里派生版本。
 * - 版本号分配用 advisory xact lock 串行化。
 */
@Injectable()
export class EvalVariableMappingService {
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    return this.prisma.evalVariableMapping.findMany({
      orderBy: { key: 'asc' },
      include: {
        activeVersion: true,
        versions: { orderBy: { version: 'desc' } },
      },
    });
  }

  async listVersions(mappingId: string) {
    await this.assertMapping(mappingId);
    return this.prisma.evalVariableMappingVersion.findMany({
      where: { mappingId },
      orderBy: { version: 'desc' },
    });
  }

  async getActiveByKey(key: string) {
    const mapping = await this.prisma.evalVariableMapping.findUnique({
      where: { key },
      include: { activeVersion: true },
    });
    if (!mapping) throw new NotFoundException(`变量映射 "${key}" 不存在`);
    if (!mapping.activeVersion) {
      throw new NotFoundException(`变量映射 "${key}" 没有激活版本`);
    }
    return mapping;
  }

  async create(dto: CreateVariableMappingDto, actorId?: string) {
    const definition = this.parse(dto.mapping);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockKey(tx, dto.key);
        const mapping = await tx.evalVariableMapping.create({
          data: {
            key: dto.key,
            name: dto.name,
            description: dto.description,
            source: 'CUSTOM',
            createdBy: actorId,
          },
        });
        const version = await tx.evalVariableMappingVersion.create({
          data: {
            mappingId: mapping.id,
            version: 1,
            mapping: definition as unknown as Prisma.InputJsonValue,
            mappingHash: hashCanonical(definition),
            createdBy: actorId,
          },
        });
        await tx.evalVariableMapping.update({
          where: { id: mapping.id },
          data: { activeVersionId: version.id },
        });
        return { mapping, version };
      });
    } catch (error) {
      if (isPrismaUniqueConstraintError(error)) {
        throw new ConflictException(`变量映射 key "${dto.key}" 已存在`);
      }
      throw error;
    }
  }

  async createVersion(
    mappingId: string,
    dto: CreateVariableMappingVersionDto,
    actorId?: string,
  ) {
    const definition = this.parse(dto.mapping);
    return this.prisma.$transaction(async (tx) => {
      await this.lockKey(tx, mappingId);
      const mapping = await tx.evalVariableMapping.findUnique({
        where: { id: mappingId },
      });
      if (!mapping) throw new NotFoundException('变量映射不存在');
      if (mapping.source === 'BUILTIN') {
        throw new BadRequestException(
          '内置变量映射不可修改；请新建 CUSTOM 映射再编辑',
        );
      }

      const aggregate = await tx.evalVariableMappingVersion.aggregate({
        where: { mappingId },
        _max: { version: true },
      });
      const version = await tx.evalVariableMappingVersion.create({
        data: {
          mappingId,
          version: (aggregate._max.version ?? 0) + 1,
          mapping: definition as unknown as Prisma.InputJsonValue,
          mappingHash: hashCanonical(definition),
          createdBy: actorId,
        },
      });
      await tx.evalVariableMapping.update({
        where: { id: mappingId },
        data: { activeVersionId: version.id },
      });
      return version;
    });
  }

  /** 激活/回滚：只切指针，版本内容与历史运行不动。 */
  async activate(mappingId: string, versionId: string) {
    const version = await this.prisma.evalVariableMappingVersion.findFirst({
      where: { id: versionId, mappingId },
      select: { id: true },
    });
    if (!version) throw new NotFoundException('变量映射版本不存在');
    return this.prisma.evalVariableMapping.update({
      where: { id: mappingId },
      data: { activeVersionId: version.id },
      include: { activeVersion: true },
    });
  }

  /**
   * 启动/修复种子：幂等写入内置 v5 映射与 v1。
   * 已存在版本不覆盖；并发插入由唯一键兜底后回读。
   */
  async ensureBuiltin(
    key: string,
    definition: VariableMappingDefinition = BUILTIN_JUDGE_INPUT_MAPPING,
    options: { activate?: boolean } = {},
  ): Promise<{ created: boolean }> {
    const existing = await this.prisma.evalVariableMapping.findUnique({
      where: { key },
    });
    const mapping =
      existing ??
      (await this.createBuiltinMapping(key, definition).catch(async (error) => {
        if (!isPrismaUniqueConstraintError(error)) throw error;
        const raced = await this.prisma.evalVariableMapping.findUnique({
          where: { key },
        });
        if (!raced) throw error;
        return raced;
      }));

    const normalized = normalizeVariableMapping(definition);
    const version = await this.ensureBuiltinVersion(
      mapping.id,
      normalized,
      1,
    );
    const shouldActivate =
      mapping.activeVersionId !== version.id &&
      (!existing || options.activate === true);
    if (shouldActivate) {
      await this.prisma.evalVariableMapping.update({
        where: { id: mapping.id },
        data: { activeVersionId: version.id },
      });
    }
    return { created: !existing || version.wasCreated };
  }

  private async createBuiltinMapping(
    key: string,
    definition: VariableMappingDefinition,
  ) {
    const normalized = normalizeVariableMapping(definition);
    return this.prisma.$transaction(async (tx) => {
      const mapping = await tx.evalVariableMapping.create({
        data: {
          key,
          name: '判官输入 v5（内置）',
          description:
            'QUESTION ← case.question、ANSWER ← result.answer、EXPECTED_ANSWER ← case.expectedAnswer',
          source: 'BUILTIN',
        },
      });
      const version = await tx.evalVariableMappingVersion.create({
        data: {
          mappingId: mapping.id,
          version: 1,
          mapping: normalized as unknown as Prisma.InputJsonValue,
          mappingHash: hashCanonical(normalized),
        },
      });
      await tx.evalVariableMapping.update({
        where: { id: mapping.id },
        data: { activeVersionId: version.id },
      });
      return mapping;
    });
  }

  private async ensureBuiltinVersion(
    mappingId: string,
    definition: VariableMappingDefinition,
    versionNumber: number,
  ): Promise<{ id: string; wasCreated: boolean }> {
    const existing = await this.prisma.evalVariableMappingVersion.findUnique({
      where: {
        mappingId_version: { mappingId, version: versionNumber },
      },
      select: { id: true },
    });
    if (existing) return { id: existing.id, wasCreated: false };

    try {
      const created = await this.prisma.evalVariableMappingVersion.create({
        data: {
          mappingId,
          version: versionNumber,
          mapping: definition as unknown as Prisma.InputJsonValue,
          mappingHash: hashCanonical(definition),
        },
        select: { id: true },
      });
      return { id: created.id, wasCreated: true };
    } catch (error) {
      if (!isPrismaUniqueConstraintError(error)) throw error;
      const raced = await this.prisma.evalVariableMappingVersion.findUnique({
        where: {
          mappingId_version: { mappingId, version: versionNumber },
        },
        select: { id: true },
      });
      if (!raced) throw error;
      return { id: raced.id, wasCreated: false };
    }
  }

  private parse(raw: unknown): VariableMappingDefinition {
    try {
      return normalizeVariableMapping(raw);
    } catch (error) {
      if (error instanceof JudgeMappingValidationError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  private async assertMapping(mappingId: string): Promise<void> {
    const mapping = await this.prisma.evalVariableMapping.findUnique({
      where: { id: mappingId },
      select: { id: true },
    });
    if (!mapping) throw new NotFoundException('变量映射不存在');
  }

  private async lockKey(
    tx: Prisma.TransactionClient,
    key: string,
  ): Promise<void> {
    await tx.$queryRawUnsafe(
      'SELECT pg_advisory_xact_lock(hashtext($1))::text',
      `eval-mapping-version:${key}`,
    );
  }
}
