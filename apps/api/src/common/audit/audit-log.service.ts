import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { incCounter } from '@api/common/metrics/metrics';
import {
  AUDIT_WRITE_FAILURES_TOTAL,
} from './audit-log.constants';
import { serializeAuditDetails } from './audit-log.util';

export interface AuditRecordParams {
  module: string;
  action: string;
  target?: string;
  from?: string | number | null;
  to?: string | number | null;
  reason?: string | null;
  actorId?: string | null;
  actorName?: string | null;
  ip?: string;
}

/**
 * 治理审计写入。
 *
 * 约定：调用点必须在业务事务提交之后调用；这里用 PrismaService 的独立查询，
 * 不加入业务事务。写失败只告警并计数，不向调用方抛错。
 */
@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(params: AuditRecordParams): Promise<void> {
    const adminName =
      params.actorName ?? (await this.resolveActorName(params.actorId));

    try {
      await this.prisma.adminOperationLog.create({
        data: {
          adminId: params.actorId ?? null,
          adminName,
          module: params.module,
          action: params.action,
          details: serializeAuditDetails({
            target: params.target,
            from: params.from,
            to: params.to,
            reason: params.reason,
            actorId: params.actorId ?? null,
          }),
          requestIp: params.ip,
        },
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

  private async resolveActorName(actorId?: string | null): Promise<string> {
    if (!actorId) return 'system';
    try {
      const admin = await this.prisma.adminUser.findUnique({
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
