import { Injectable, NotFoundException } from '@nestjs/common';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { AiConfigCacheService } from '@api/admin/ai-config/ai-config.cache.service';
import { resolveInjectionMode } from '@api/client/ai-customer/injection-detector';
import { QuerySecurityEventsDto } from './dto/query-security.dto';

@Injectable()
export class AiSecurityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly aiConfigCache: AiConfigCacheService,
  ) {}

  async list(query: QuerySecurityEventsDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where = this.buildWhere(query);
    const [list, total] = await this.prisma.$transaction([
      this.prisma.aiSecurityEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.aiSecurityEvent.count({ where }),
    ]);
    return { list, total, page, pageSize };
  }

  /**
   * 安全事件处置是高风险写：事件状态与审计同一事务。
   * 审计写失败则处置回滚（fail-closed），不留下无法追责的状态变更。
   */
  async triage(
    id: string,
    input: { status?: string; note?: string },
    adminId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.aiSecurityEvent.findUnique({
        where: { id },
        select: { id: true, status: true },
      });
      if (!existing) throw new NotFoundException('Security event not found');

      const updated = await tx.aiSecurityEvent.update({
        where: { id },
        data: {
          ...(input.status ? { status: input.status } : {}),
          ...(input.note !== undefined
            ? { note: input.note.slice(0, 500) }
            : {}),
          ...(input.status
            ? { reviewedBy: adminId, reviewedAt: new Date() }
            : {}),
        },
      });

      await this.auditLog.recordTx(tx, {
        module: AUDIT_MODULE.SECURITY,
        action: AUDIT_ACTION.SECURITY_TRIAGE,
        target: id,
        from: `status=${existing.status}`,
        to: `status=${updated.status}`,
        reason: input.note ?? null,
        actorId: adminId,
      });

      return updated;
    });
  }

  async summary(query: QuerySecurityEventsDto) {
    const where = this.buildWhere(query);
    const [total, byType, byMode, byStatus, latest] = await Promise.all([
      this.prisma.aiSecurityEvent.count({ where }),
      this.prisma.aiSecurityEvent.groupBy({
        by: ['type'],
        where,
        _count: { id: true },
      }),
      this.prisma.aiSecurityEvent.groupBy({
        by: ['mode'],
        where,
        _count: { id: true },
      }),
      this.prisma.aiSecurityEvent.groupBy({
        by: ['status'],
        where,
        _count: { id: true },
      }),
      this.prisma.aiSecurityEvent.findFirst({
        where,
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
    ]);

    // 管理端读取可以等一次刷新：同步读取在 TTL 刚过期时会先把旧值标成
    // stale，页面会把「后台刷新中」误报成「刷新失败」。依赖真不可用时
    // get() 仍返回带 stale 的最后已知值，语义与 config-center spec 一致。
    await this.aiConfigCache.get('security.injectionMode');
    const injectionMode = resolveInjectionMode();

    return {
      total,
      byType: byType.map((row) => ({
        type: row.type,
        count: row._count.id,
      })),
      byMode: byMode.map((row) => ({
        mode: row.mode,
        count: row._count.id,
      })),
      byStatus: byStatus.map((row) => ({
        status: row.status,
        count: row._count.id,
      })),
      latestAt: latest?.createdAt ?? null,
      // 必须展示 detector 的生效值：只回显环境变量会把「落地 enforce」
      // 显示成配置原值，拼错时甚至显示成 off。
      mode: injectionMode.mode,
      configuredMode: injectionMode.configured,
      modeMismatch: injectionMode.mismatch,
      modeSource: injectionMode.source,
      modeStale: injectionMode.stale,
    };
  }

  private buildWhere(query: QuerySecurityEventsDto) {
    return {
      ...(query.type ? { type: query.type } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from
                ? { gte: new Date(`${query.from}T00:00:00.000Z`) }
                : {}),
              ...(query.to
                ? { lte: new Date(`${query.to}T23:59:59.999Z`) }
                : {}),
            },
          }
        : {}),
    };
  }
}
