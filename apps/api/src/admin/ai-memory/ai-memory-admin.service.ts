import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AiMemoryService } from '@api/common/ai/ai-memory.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';
import { MemoryStatsQueryDto } from './dto/memory-stats-query.dto';

const STATS_MAX_SPAN_DAYS = 90;
const DEFAULT_STATS_DAYS = 7;
const DEFAULT_TOP_KEYS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class AiMemoryAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly memory: AiMemoryService,
    private readonly auditLog: AuditLogService,
  ) {}

  async getUserMemories(userId: string) {
    const [memories, summaries] = await Promise.all([
      this.prisma.aiUserMemory.findMany({
        where: { userId },
        orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
        take: 500,
        // 显式透出 v2 字段，避免上游默认 select 变化时管理端静默丢字段。
        select: {
          id: true,
          userId: true,
          kind: true,
          key: true,
          value: true,
          confidence: true,
          importance: true,
          version: true,
          status: true,
          sourceConversationId: true,
          sourceMessageId: true,
          expiresAt: true,
          lastUsedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.aiMemorySummary.findMany({
        where: { userId },
        orderBy: { updatedAt: 'desc' },
        take: 100,
      }),
    ]);

    // 覆盖率滞后：一次批量查会话最新游标，避免逐行 N+1。
    const conversationIds = summaries
      .map((summary) => summary.conversationId)
      .filter((id): id is string => !!id);
    const conversations = conversationIds.length
      ? await this.prisma.conversation.findMany({
          where: { id: { in: conversationIds } },
          select: { id: true, lastMsgSeqId: true },
        })
      : [];
    const latestSeqById = new Map(
      conversations.map((conversation) => [
        conversation.id,
        conversation.lastMsgSeqId,
      ]),
    );
    const summariesWithLag = summaries.map((summary) => {
      const latestSeq = summary.conversationId
        ? latestSeqById.get(summary.conversationId)
        : undefined;
      return {
        ...summary,
        /** 最新消息游标 − 摘要镜像游标；无会话时为 null。 */
        coverageLag:
          latestSeq === undefined
            ? null
            : Math.max(0, latestSeq - summary.coveredToSeqId),
      };
    });

    return { userId, memories, summaries: summariesWithLag };
  }

  /** 单条记忆的变更历史（ADD/UPDATE/DELETE/NO-OP），按时间倒序。 */
  async getMemoryEvents(id: string) {
    const memory = await this.prisma.aiUserMemory.findUnique({
      where: { id },
      select: { id: true, userId: true, kind: true, key: true },
    });
    if (!memory) throw new NotFoundException('Memory not found');

    const events = await this.prisma.aiMemoryEvent.findMany({
      where: {
        userId: memory.userId,
        kind: memory.kind,
        key: memory.key,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { memory, events };
  }

  /**
   * 记忆质量聚合（只读）：总数、各动作计数、纠正生效数、Top keys，
   * 可选按天分桶。不返回任何记忆值或用户原文。
   */
  async getMemoryStats(query: MemoryStatsQueryDto) {
    const range = this.resolveStatsRange(query);
    const where = { createdAt: { gte: range.from, lte: range.to } };
    const topKeys = query.topKeys ?? DEFAULT_TOP_KEYS;

    const [total, actionGroups, corrections, keyGroups, dailyRows] =
      await Promise.all([
        this.prisma.aiMemoryEvent.count({ where }),
        this.prisma.aiMemoryEvent.groupBy({
          by: ['action'],
          where,
          _count: { _all: true },
        }),
        this.prisma.aiMemoryEvent.count({
          where: {
            ...where,
            reason: 'correction',
            action: { in: ['UPDATE', 'DELETE'] },
          },
        }),
        this.prisma.aiMemoryEvent.groupBy({
          by: ['key'],
          where,
          _count: { _all: true },
          orderBy: { _count: { key: 'desc' } },
          take: topKeys,
        }),
        query.groupBy === 'day'
          ? this.prisma.$queryRaw<Array<{ date: string; count: number }>>`
              SELECT to_char(date_trunc('day', "created_at"), 'YYYY-MM-DD') AS date,
                     COUNT(*)::int AS count
              FROM "ai_memory_events"
              WHERE "created_at" >= ${range.from} AND "created_at" <= ${range.to}
              GROUP BY 1
              ORDER BY 1 ASC
            `
          : Promise.resolve(null),
      ]);

    const byAction: Record<string, number> = {
      ADD: 0,
      UPDATE: 0,
      DELETE: 0,
      'NO-OP': 0,
    };
    for (const group of actionGroups) {
      byAction[group.action] = group._count._all;
    }

    return {
      range: {
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        days: range.days,
      },
      total,
      byAction,
      corrections,
      topKeys: keyGroups.map((group) => ({
        key: group.key,
        count: group._count._all,
      })),
      ...(dailyRows
        ? {
            daily: dailyRows.map((row) => ({
              date: row.date,
              count: Number(row.count),
            })),
          }
        : {}),
    };
  }

  /** `days` 与 `from/to` 二选一；成对出现且跨度不超过 90 天。 */
  private resolveStatsRange(query: MemoryStatsQueryDto) {
    const hasFrom = query.from !== undefined;
    const hasTo = query.to !== undefined;
    if (hasFrom !== hasTo) {
      throw new BadRequestException('from 与 to 必须同时提供');
    }
    if (hasFrom) {
      if (query.days !== undefined) {
        throw new BadRequestException('days 与 from/to 只能二选一');
      }
      const from = new Date(query.from as string);
      const to = new Date(query.to as string);
      if (from.getTime() > to.getTime()) {
        throw new BadRequestException('from 不能晚于 to');
      }
      if (to.getTime() - from.getTime() > STATS_MAX_SPAN_DAYS * DAY_MS) {
        throw new BadRequestException(
          `时间跨度不能超过 ${STATS_MAX_SPAN_DAYS} 天`,
        );
      }
      return { from, to, days: null };
    }

    const days = query.days ?? DEFAULT_STATS_DAYS;
    const to = new Date();
    const from = new Date(to.getTime() - days * DAY_MS);
    return { from, to, days };
  }

  async deleteMemory(id: string, adminId: string) {
    const memory = await this.prisma.aiUserMemory.findUnique({ where: { id } });
    if (!memory) throw new NotFoundException('Memory not found');

    const updated = await this.prisma.aiUserMemory.update({
      where: { id },
      data: { status: 'DELETED' },
    });
    await this.auditLog.record({
      module: AUDIT_MODULE.MEMORY,
      action: AUDIT_ACTION.MEMORY_DELETE,
      target: id,
      from: `status=${memory.status}`,
      to: 'status=DELETED',
      reason: `user=${memory.userId}`,
      actorId: adminId,
    });
    return updated;
  }

  async restoreMemory(id: string, adminId: string) {
    const memory = await this.prisma.aiUserMemory.findUnique({ where: { id } });
    if (!memory) throw new NotFoundException('Memory not found');

    const expiresAt = new Date(
      Math.max(
        Date.now() + 30 * 24 * 60 * 60 * 1000,
        memory.expiresAt.getTime(),
      ),
    );
    const updated = await this.prisma.aiUserMemory.update({
      where: { id },
      data: { status: 'ACTIVE', expiresAt },
    });
    await this.auditLog.record({
      module: AUDIT_MODULE.MEMORY,
      action: AUDIT_ACTION.MEMORY_RESTORE,
      target: id,
      from: `status=${memory.status}`,
      to: 'status=ACTIVE',
      reason: `user=${memory.userId}`,
      actorId: adminId,
    });
    return updated;
  }

  async deleteUserMemories(userId: string, adminId: string) {
    const result = await this.memory.deleteUserMemories(userId);
    await this.auditLog.record({
      module: AUDIT_MODULE.MEMORY,
      action: AUDIT_ACTION.MEMORY_PURGE,
      target: userId,
      from: 'user-memories',
      to: `memories=${result.memories},summaries=${result.summaries}`,
      reason: 'admin:delete-user-memories',
      actorId: adminId,
    });
    return result;
  }
}
