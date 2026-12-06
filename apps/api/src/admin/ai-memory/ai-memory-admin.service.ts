import { Injectable, NotFoundException } from '@nestjs/common';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { AiMemoryService } from '@api/common/ai/ai-memory.service';
import { AuditLogService } from '@api/common/audit/audit-log.service';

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
