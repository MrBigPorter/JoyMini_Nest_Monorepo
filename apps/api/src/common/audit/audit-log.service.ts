import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { incCounter } from '@api/common/metrics/metrics';
import {
  getAuditContext,
  markAuditHandled,
} from '@api/common/logger/trace-context';
import { AUDIT_WRITE_FAILURES_TOTAL } from './audit-log.constants';
import { serializeAuditDetails } from './audit-log.util';

export interface AuditRecordParams {
  module: string;
  action: string;
  target?: string;
  from?: string | number | null;
  to?: string | number | null;
  reason?: string | null;
  role?: string | null;
  actorId?: string | null;
  actorName?: string | null;
  ip?: string;
}

/** 审计写入时从请求上下文补全的字段。 */
interface ResolvedAuditActor {
  actorId: string | null;
  actorName?: string | null;
  role?: string | null;
  ip?: string;
  requestId?: string;
}

/**
 * 治理审计写入。
 *
 * 两种入口：
 * - `record`：fail-open，写失败只告警并计数，不向调用方抛错；
 * - `recordTx`：在业务事务内写入，写失败抛出使事务回滚（高风险操作）。
 *
 * 操作者优先取显式参数，其次取请求上下文；上下文由全局拦截器建立，
 * 因此调用方不需要也不应该信任 body 里的 actorId。
 */
@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(params: AuditRecordParams): Promise<void> {
    // 先置位：即使写入失败（fail-open），拦截器也不再补基线，避免重复。
    markAuditHandled();
    const actor = this.resolveActor(params);
    const adminName =
      actor.actorName ?? (await this.resolveActorName(actor.actorId));

    try {
      await this.prisma.adminOperationLog.create({
        data: this.buildData(params, { ...actor, actorName: adminName }),
      });
    } catch (error) {
      incCounter(AUDIT_WRITE_FAILURES_TOTAL, {
        module: params.module,
        action: params.action,
      });
      this.logger.error(
        `[AuditLog] write failed module=${params.module} action=${params.action} target=${params.target ?? '-'}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * 同事务写入。失败直接抛出，由业务事务回滚。
   * 仅用于高风险操作；既有 spec 要求 fail-open 的模块不要使用。
   */
  async recordTx(
    tx: Prisma.TransactionClient,
    params: AuditRecordParams,
  ): Promise<{ id: string }> {
    markAuditHandled();
    const actor = this.resolveActor(params);
    const adminName =
      actor.actorName ?? (await this.resolveActorName(actor.actorId, tx));

    return tx.adminOperationLog.create({
      data: {
        ...this.buildData(params, actor),
        adminName,
      },
      select: { id: true },
    });
  }

  /**
   * 批量聚合审计收尾：同一行补上最终成功/失败数量，仍然只算「一条」记录。
   * 失败保持 fail-open —— 前面写下的预检记录仍然存在，不会因为收尾失败丢审计。
   */
  async finalizeDetails(
    id: string,
    details: {
      target?: string;
      from?: string | number | null;
      to?: string | number | null;
      reason?: string | null;
    },
  ): Promise<void> {
    try {
      const existing = await this.prisma.adminOperationLog.findUnique({
        where: { id },
        select: { details: true },
      });
      if (!existing) return;

      const parsed = (
        existing.details ? JSON.parse(existing.details) : {}
      ) as Record<string, unknown>;
      const merged = {
        ...parsed,
        ...(details.target !== undefined ? { target: details.target } : {}),
        ...(details.from !== undefined ? { from: details.from } : {}),
        ...(details.to !== undefined ? { to: details.to } : {}),
        ...(details.reason !== undefined ? { reason: details.reason } : {}),
      };
      await this.prisma.adminOperationLog.update({
        where: { id },
        data: { details: JSON.stringify(merged) },
      });
    } catch (error) {
      incCounter(AUDIT_WRITE_FAILURES_TOTAL, {
        module: 'audit',
        action: 'finalize',
      });
      this.logger.error(
        `[AuditLog] finalize failed id=${id}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private buildData(
    params: AuditRecordParams,
    actor: ResolvedAuditActor,
  ): Prisma.AdminOperationLogUncheckedCreateInput {
    return {
      adminId: actor.actorId,
      adminName: actor.actorName ?? 'system',
      module: params.module,
      action: params.action,
      details: serializeAuditDetails({
        target: params.target,
        from: params.from,
        to: params.to,
        reason: params.reason,
        role: actor.role ?? undefined,
        actorId: actor.actorId,
      }),
      requestIp: actor.ip,
      requestId: actor.requestId,
    };
  }

  private resolveActor(params: AuditRecordParams): ResolvedAuditActor {
    const context = getAuditContext();
    return {
      actorId: params.actorId ?? context?.actorId ?? null,
      actorName: params.actorName ?? context?.actorName ?? null,
      role: params.role ?? context?.role ?? null,
      ip: params.ip ?? context?.ip,
      requestId: context?.requestId,
    };
  }

  private async resolveActorName(
    actorId?: string | null,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    if (!actorId) return 'system';
    const client = tx ?? this.prisma;
    try {
      const admin = await client.adminUser.findUnique({
        where: { id: actorId },
        select: { username: true },
      });
      return admin?.username ?? `unknown:${actorId}`;
    } catch (error) {
      this.logger.warn(
        `[AuditLog] actor lookup failed actorId=${actorId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return `unknown:${actorId}`;
    }
  }
}
