// ============================================================
// 文件: apps/api/src/common/ai/ai-memory.lifecycle.spec.ts
// 用途: 摘要生命周期（清历史置 CLEARED / 注销物理删除 / 过期 purge 审计）
// ============================================================

import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { AiMemoryService } from './ai-memory.service';

function makeService() {
  const prisma: any = {
    aiUserMemory: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    aiMemorySummary: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    aiMemoryEvent: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const auditLog = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new AiMemoryService(prisma, auditLog as any);
  return { service, prisma, auditLog };
}

describe('clearConversationSummaries · 清历史（3.1）', () => {
  it('置 CLEARED 并清空游标，不删除行、不碰用户偏好/事实', async () => {
    const { service, prisma } = makeService();
    prisma.aiMemorySummary.updateMany.mockResolvedValue({ count: 2 });

    const cleared = await service.clearConversationSummaries('u1', 'c1');

    expect(cleared).toBe(2);
    expect(prisma.aiMemorySummary.deleteMany).not.toHaveBeenCalled();
    expect(prisma.aiUserMemory.deleteMany).not.toHaveBeenCalled();
    expect(prisma.aiMemorySummary.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', conversationId: 'c1' },
      data: expect.objectContaining({
        summary: '',
        status: 'CLEARED',
        lastErrorCode: null,
        coveredMessageCount: 0,
        coveredToSeqId: 0,
        tokenCount: 0,
        expiresAt: expect.any(Date),
      }),
    });
  });

  it('不传 conversationId：只按 userId 清理', async () => {
    const { service, prisma } = makeService();

    await service.clearConversationSummaries('u1');

    expect(prisma.aiMemorySummary.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1' },
      data: expect.any(Object),
    });
  });
});

describe('deleteUserMemories · 注销（3.2）', () => {
  it('物理删除记忆与摘要并返回计数', async () => {
    const { service, prisma } = makeService();
    prisma.aiUserMemory.deleteMany.mockResolvedValue({ count: 3 });
    prisma.aiMemorySummary.deleteMany.mockResolvedValue({ count: 2 });

    const result = await service.deleteUserMemories('u1');

    expect(result).toEqual({ memories: 3, summaries: 2 });
    expect(prisma.aiUserMemory.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u1' },
    });
    expect(prisma.aiMemorySummary.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u1' },
    });
    // 变更历史随注销一并物理删除，避免残留可回溯的个人数据。
    expect(prisma.aiMemoryEvent.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u1' },
    });
  });
});

describe('purgeExpiredMemories · 每日清理（3.2）', () => {
  it('有删除时写一条系统审计，actor 为空、原因可追溯', async () => {
    const { service, prisma, auditLog } = makeService();
    prisma.aiUserMemory.deleteMany.mockResolvedValue({ count: 4 });
    prisma.aiMemorySummary.deleteMany.mockResolvedValue({ count: 1 });

    await service.purgeExpiredMemories();

    // 过期行立即清理；软删行保留 30 天后物理清理。
    const purgeArgs = prisma.aiUserMemory.deleteMany.mock.calls[0][0];
    expect(purgeArgs.where.OR).toEqual([
      { expiresAt: { lt: expect.any(Date) } },
      { status: 'DELETED', updatedAt: { lt: expect.any(Date) } },
    ]);
    const deletedBefore = purgeArgs.where.OR[1].updatedAt.lt as Date;
    expect(
      Math.round((Date.now() - deletedBefore.getTime()) / 86_400_000),
    ).toBe(30);

    expect(auditLog.record).toHaveBeenCalledWith({
      module: AUDIT_MODULE.MEMORY,
      action: AUDIT_ACTION.MEMORY_PURGE,
      target: 'expired',
      from: 'expired-memory',
      to: 'memories=4,summaries=1',
      reason: 'system:expired-purge',
      actorId: null,
    });
  });

  it('没有删除时不写审计，避免每日空跑刷噪音', async () => {
    const { service, auditLog } = makeService();

    await service.purgeExpiredMemories();

    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('未注入审计服务时清理照常完成', async () => {
    const prisma: any = {
      aiUserMemory: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
      aiMemorySummary: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const service = new AiMemoryService(prisma);

    await expect(service.purgeExpiredMemories()).resolves.toBeUndefined();
  });
});
