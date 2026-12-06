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
      }),
      this.prisma.aiMemorySummary.findMany({
        where: { userId },
        orderBy: { updatedAt: 'desc' },
        take: 100,
      }),
    ]);
    return { userId, memories, summaries };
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
      actorId: adminId,
    });
    return result;
  }
}
