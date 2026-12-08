import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AUDIT_ACTION, AUDIT_MODULE, Role } from '@lucky/shared';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { AiConfigCacheService } from './ai-config.cache.service';
import {
  AiConfigAppliesAt,
  AiConfigDefinition,
  AiConfigValue,
  listAiConfigDefinitions,
  lookupAiConfigDefinition,
  resolveFallbackValue,
  toAiConfigSchema,
  validateAiConfigValue,
} from './ai-config.registry';
import { AiConfigEntry, getAiConfigEntry } from './ai-config.runtime';
import { getEffectiveSessionAttributeSchema } from '@api/common/ai/session-attribute-runtime';
import { buildSessionAttributePrompt } from '@api/common/ai/session-attribute-prompt';
import {
  getEffectiveMemoryKeySchema,
  getUnknownKeyPolicy,
} from '@api/common/ai/memory-key-schema-runtime';
import { buildMemoryKeyPrompt } from '@api/common/ai/memory-key-prompt';

export interface AiConfigWriteInput {
  value?: unknown;
  expectedVersion: number;
  reason?: string;
  confirm?: boolean;
  /** 回滚目标版本。 */
  version?: number;
}

export interface AiConfigWriteResult {
  key: string;
  value: AiConfigValue;
  version: number;
  previousValue: unknown;
  previousVersion: number;
  source: 'db' | 'env' | 'default';
  appliesAt: AiConfigAppliesAt;
}

interface TxWriteResult {
  version: number;
  previousValue: unknown;
  previousVersion: number;
}

/**
 * 配置中心写入与查询。
 *
 * 写入顺序：注册表校验 → 角色复核 → 危险项 confirm → 事务内 CAS + 版本行
 * + 审计（fail-closed）→ 提交后更新本实例缓存、Redis 与失效广播。
 * 任何一步失败都不会留下半截配置。
 */
@Injectable()
export class AiConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: AiConfigCacheService,
    private readonly auditLog: AuditLogService,
  ) {}

  async getAll(group?: string): Promise<{ items: AiConfigEntry[] }> {
    const entries = await this.cache.getAll();
    const items = group
      ? entries.filter((item) => this.groupOf(item.key) === group)
      : entries;
    return { items };
  }

  getSchema() {
    return {
      items: listAiConfigDefinitions().map((def) => toAiConfigSchema(def)),
    };
  }

  /** 管理端预览：当前生效的会话属性 schema 与生成的抽取指令。 */
  getSessionAttributePreview() {
    const schema = getEffectiveSessionAttributeSchema();
    const entry = getAiConfigEntry('session.attributeSchema');
    return {
      schema,
      prompt: buildSessionAttributePrompt(schema),
      source: entry?.source ?? 'default',
      version: entry?.version ?? 0,
    };
  }

  /** 管理端预览：当前生效的长期记忆键 schema、策略与抽取指令。 */
  getMemoryKeyPreview() {
    const schema = getEffectiveMemoryKeySchema();
    const entry = getAiConfigEntry('memory.keySchema');
    return {
      schema,
      policy: getUnknownKeyPolicy(),
      prompt: buildMemoryKeyPrompt(schema),
      source: entry?.source ?? 'default',
      version: entry?.version ?? 0,
    };
  }

  async listVersions(
    key: string,
    opts: { cursor?: number; pageSize?: number } = {},
  ) {
    this.requireDefinition(key);
    const pageSize = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
    const rows = await this.prisma.aiConfigVersion.findMany({
      where: {
        key,
        ...(opts.cursor ? { version: { lt: opts.cursor } } : {}),
      },
      orderBy: { version: 'desc' },
      take: pageSize + 1,
    });

    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    const actorIds = [
      ...new Set(page.map((row) => row.actorId).filter(Boolean)),
    ] as string[];
    const admins = actorIds.length
      ? await this.prisma.adminUser.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, username: true },
        })
      : [];
    const names = new Map(admins.map((admin) => [admin.id, admin.username]));

    const list = page.map((row) => ({
      ...row,
      actorName: row.actorId ? (names.get(row.actorId) ?? null) : null,
    }));

    return {
      list,
      nextCursor: hasMore ? list[list.length - 1].version : null,
    };
  }

  async update(
    key: string,
    input: AiConfigWriteInput,
    actor: { id: string | null; role: string | null },
  ): Promise<AiConfigWriteResult> {
    const def = this.requireDefinition(key);
    this.assertCanWrite(def, actor.role);
    this.assertConfirm(def, input.confirm);

    const parsed = validateAiConfigValue(def, input.value);
    if (!parsed.ok) throw new BadRequestException(parsed.message);

    const result = await this.runCasWrite({
      def,
      value: parsed.value,
      expectedVersion: input.expectedVersion,
      changeType: 'update',
      restoreFromVersion: null,
      reason: input.reason,
      actor,
      auditAction: AUDIT_ACTION.CONFIG_UPDATE,
    });

    await this.cache.applyAfterWrite(key, parsed.value, result.version);
    return {
      key,
      value: parsed.value,
      version: result.version,
      previousValue: result.previousValue,
      previousVersion: result.previousVersion,
      source: 'db',
      appliesAt: def.appliesAt,
    };
  }

  async rollback(
    key: string,
    input: AiConfigWriteInput,
    actor: { id: string | null; role: string | null },
  ): Promise<AiConfigWriteResult> {
    const def = this.requireDefinition(key);
    this.assertCanWrite(def, actor.role);
    this.assertConfirm(def, input.confirm);

    if (!input.version) {
      throw new BadRequestException('缺少要回滚到的历史版本号');
    }

    const snapshot = await this.prisma.aiConfigVersion.findUnique({
      where: { key_version: { key, version: input.version } },
      select: { value: true },
    });
    if (!snapshot) {
      throw new NotFoundException(`配置 ${key} 不存在版本 v${input.version}`);
    }
    const parsed = validateAiConfigValue(def, snapshot.value);
    if (!parsed.ok) {
      throw new BadRequestException(
        `历史值 v${input.version} 与当前注册表不兼容：${parsed.message}`,
      );
    }

    const result = await this.runCasWrite({
      def,
      value: parsed.value,
      expectedVersion: input.expectedVersion,
      changeType: 'rollback',
      restoreFromVersion: input.version,
      reason: input.reason,
      actor,
      auditAction: AUDIT_ACTION.CONFIG_ROLLBACK,
      rejectIfTargetIsCurrent: input.version,
    });

    await this.cache.applyAfterWrite(key, parsed.value, result.version);
    return {
      key,
      value: parsed.value,
      version: result.version,
      previousValue: result.previousValue,
      previousVersion: result.previousVersion,
      source: 'db',
      appliesAt: def.appliesAt,
    };
  }

  async reset(
    key: string,
    input: AiConfigWriteInput,
    actor: { id: string | null; role: string | null },
  ): Promise<AiConfigWriteResult> {
    const def = this.requireDefinition(key);
    this.assertCanWrite(def, actor.role);
    this.assertConfirm(def, input.confirm);

    const fallback = resolveFallbackValue(def);

    const result = await this.prisma.$transaction(async (tx) => {
      const row = await tx.aiConfigItem.findUnique({
        where: { key },
        select: { version: true, value: true },
      });
      const currentVersion = row?.version ?? 0;
      if (currentVersion !== input.expectedVersion) {
        throw this.conflict(key, input.expectedVersion, currentVersion);
      }

      const nextVersion = await this.nextHistoryVersion(tx, key);
      if (row) {
        await tx.aiConfigItem.delete({ where: { key } });
      }
      await tx.aiConfigVersion.create({
        data: {
          key,
          version: nextVersion,
          value: fallback.value as Prisma.InputJsonValue,
          changeType: 'reset',
          reason: input.reason,
          actorId: actor.id,
        },
      });
      await this.auditLog.recordTx(tx, {
        module: AUDIT_MODULE.AI_CONFIG,
        action: AUDIT_ACTION.CONFIG_RESET,
        target: key,
        from: toAuditValue(row?.value),
        to: toAuditValue(fallback.value),
        reason: input.reason ?? 'reset-to-default',
        actorId: actor.id,
        role: actor.role,
      });
      return {
        version: nextVersion,
        previousValue: row?.value ?? null,
        previousVersion: currentVersion,
      } satisfies TxWriteResult;
    });

    await this.cache.applyReset(key);
    return {
      key,
      value: fallback.value,
      version: 0,
      previousValue: result.previousValue,
      previousVersion: result.previousVersion,
      source: fallback.source,
      appliesAt: def.appliesAt,
    };
  }

  private async runCasWrite(params: {
    def: AiConfigDefinition;
    value: AiConfigValue;
    expectedVersion: number;
    changeType: 'update' | 'rollback';
    restoreFromVersion: number | null;
    reason?: string;
    actor: { id: string | null; role: string | null };
    auditAction: string;
    /** 回滚时若目标版本就是当前版本，直接 409，避免产生无意义的新版本。 */
    rejectIfTargetIsCurrent?: number;
  }): Promise<TxWriteResult> {
    const { def, value, expectedVersion, actor } = params;

    return this.prisma.$transaction(async (tx) => {
      const row = await tx.aiConfigItem.findUnique({
        where: { key: def.key },
        select: { version: true, value: true },
      });
      const currentVersion = row?.version ?? 0;
      if (currentVersion !== expectedVersion) {
        throw this.conflict(def.key, expectedVersion, currentVersion);
      }
      if (
        params.rejectIfTargetIsCurrent !== undefined &&
        row?.version === params.rejectIfTargetIsCurrent
      ) {
        throw new ConflictException(
          `配置 ${def.key} 的目标版本已是当前版本，无需回滚`,
        );
      }

      const nextVersion = await this.nextHistoryVersion(tx, def.key);

      if (row) {
        const updated = await tx.aiConfigItem.updateMany({
          where: { key: def.key, version: expectedVersion },
          data: {
            value: value as Prisma.InputJsonValue,
            version: nextVersion,
            updatedBy: actor.id,
          },
        });
        if (updated.count !== 1) {
          throw new ConflictException(
            `配置 ${def.key} 已被其他操作更新，请刷新后重试`,
          );
        }
      } else {
        try {
          await tx.aiConfigItem.create({
            data: {
              key: def.key,
              value: value as Prisma.InputJsonValue,
              version: nextVersion,
              updatedBy: actor.id,
            },
          });
        } catch (error) {
          if (this.isUniqueViolation(error)) {
            throw new ConflictException(
              `配置 ${def.key} 已被其他操作更新，请刷新后重试`,
            );
          }
          throw error;
        }
      }

      await tx.aiConfigVersion.create({
        data: {
          key: def.key,
          version: nextVersion,
          value: value as Prisma.InputJsonValue,
          changeType: params.changeType,
          restoredFromVersion: params.restoreFromVersion,
          reason: params.reason,
          actorId: actor.id,
        },
      });

      // fail-closed：审计写不进去，整个事务回滚，配置不落地。
      await this.auditLog.recordTx(tx, {
        module: AUDIT_MODULE.AI_CONFIG,
        action: params.auditAction,
        target: def.key,
        from: toAuditValue(row?.value),
        to: toAuditValue(value),
        reason: params.reason ?? null,
        actorId: actor.id,
        role: actor.role,
      });

      return {
        version: nextVersion,
        previousValue: row?.value ?? null,
        previousVersion: currentVersion,
      } satisfies TxWriteResult;
    });
  }

  private async nextHistoryVersion(
    tx: Prisma.TransactionClient,
    key: string,
  ): Promise<number> {
    const aggregate = await tx.aiConfigVersion.aggregate({
      where: { key },
      _max: { version: true },
    });
    return (aggregate._max.version ?? 0) + 1;
  }

  private conflict(
    key: string,
    expectedVersion: number,
    currentVersion: number,
  ): ConflictException {
    return new ConflictException(
      `配置 ${key} 已被更新（期望 v${expectedVersion}，当前 v${currentVersion}），请刷新后重试`,
    );
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    );
  }

  private requireDefinition(key: string): AiConfigDefinition {
    const found = lookupAiConfigDefinition(key);
    if (!found.ok) throw new BadRequestException(found.message);
    return found.def;
  }

  private assertCanWrite(def: AiConfigDefinition, role: string | null): void {
    if (role !== Role.ADMIN && role !== Role.SUPER_ADMIN) {
      throw new ForbiddenException('配置中心仅管理员可写');
    }
    if (def.minRole === Role.SUPER_ADMIN && role !== Role.SUPER_ADMIN) {
      throw new ForbiddenException(`「${def.label}」仅超级管理员可修改`);
    }
  }

  private assertConfirm(def: AiConfigDefinition, confirm?: boolean): void {
    if (def.requiresConfirm && confirm !== true) {
      throw new BadRequestException(
        `「${def.label}」为危险项，请确认后再提交（confirm=true）`,
      );
    }
  }

  private groupOf(key: string): string {
    return key.split('.')[0];
  }
}

function toAuditValue(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return JSON.stringify(value);
}
