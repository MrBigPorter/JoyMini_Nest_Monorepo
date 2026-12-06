import { AiMemoryAdminService } from './ai-memory-admin.service';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';

function makeService() {
  const prisma: any = {
    aiUserMemory: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    aiMemorySummary: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    conversation: {
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const memory = {
    deleteUserMemories: jest
      .fn()
      .mockResolvedValue({ memories: 3, summaries: 2 }),
  };
  const auditLog = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new AiMemoryAdminService(
    prisma,
    memory as any,
    auditLog as any,
  );
  return { service, prisma, memory, auditLog };
}

describe('AiMemoryAdminService', () => {
  it('按用户返回记忆与摘要', async () => {
    const { service, prisma } = makeService();
    prisma.aiUserMemory.findMany.mockResolvedValue([
      { id: 'm1', userId: 'u1', kind: 'preference' },
    ]);

    const result = await service.getUserMemories('u1');

    expect(result.userId).toBe('u1');
    expect(result.memories).toHaveLength(1);
    expect(prisma.aiMemorySummary.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1' } }),
    );
  });

  it('摘要返回覆盖游标/状态/错误码，并一次批量查询计算滞后', async () => {
    const { service, prisma } = makeService();
    prisma.aiMemorySummary.findMany.mockResolvedValue([
      {
        id: 's1',
        userId: 'u1',
        conversationId: 'c1',
        coveredMessageCount: 8,
        coveredToSeqId: 8,
        status: 'ACTIVE',
        lastErrorCode: null,
      },
      {
        id: 's2',
        userId: 'u1',
        conversationId: 'c2',
        coveredMessageCount: 0,
        coveredToSeqId: 0,
        status: 'FAILED',
        lastErrorCode: 'timeout',
      },
      {
        id: 's3',
        userId: 'u1',
        conversationId: null,
        coveredMessageCount: 0,
        coveredToSeqId: 0,
        status: 'CLEARED',
        lastErrorCode: null,
      },
    ]);
    prisma.conversation.findMany.mockResolvedValue([
      { id: 'c1', lastMsgSeqId: 12 },
      { id: 'c2', lastMsgSeqId: 0 },
    ]);

    const result = await service.getUserMemories('u1');

    // 一次批量查询，避免逐条摘要 N+1。
    expect(prisma.conversation.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.conversation.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['c1', 'c2'] } },
      select: { id: true, lastMsgSeqId: true },
    });

    expect(result.summaries[0]).toEqual(
      expect.objectContaining({
        coveredMessageCount: 8,
        status: 'ACTIVE',
        lastErrorCode: null,
        coverageLag: 4,
      }),
    );
    expect(result.summaries[1]).toEqual(
      expect.objectContaining({
        status: 'FAILED',
        lastErrorCode: 'timeout',
        coverageLag: 0,
      }),
    );
    // 无会话的摘要无法计算滞后。
    expect(result.summaries[2]).toEqual(
      expect.objectContaining({ status: 'CLEARED', coverageLag: null }),
    );
  });

  it('单条删除为软删并写审计', async () => {
    const { service, prisma, auditLog } = makeService();
    prisma.aiUserMemory.findUnique.mockResolvedValue({
      id: 'm1',
      userId: 'u1',
      status: 'ACTIVE',
    });
    prisma.aiUserMemory.update.mockResolvedValue({
      id: 'm1',
      status: 'DELETED',
    });

    await service.deleteMemory('m1', 'admin-1');

    expect(prisma.aiUserMemory.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { status: 'DELETED' },
    });
    expect(auditLog.record).toHaveBeenCalledWith({
      module: AUDIT_MODULE.MEMORY,
      action: AUDIT_ACTION.MEMORY_DELETE,
      target: 'm1',
      from: 'status=ACTIVE',
      to: 'status=DELETED',
      reason: 'user=u1',
      actorId: 'admin-1',
    });
  });

  it('整用户删除走 AiMemoryService 并写一条带数量的聚合审计', async () => {
    const { service, memory, auditLog } = makeService();

    const result = await service.deleteUserMemories('u1', 'admin-1');

    expect(result).toEqual({ memories: 3, summaries: 2 });
    expect(memory.deleteUserMemories).toHaveBeenCalledWith('u1');
    expect(auditLog.record).toHaveBeenCalledWith({
      module: AUDIT_MODULE.MEMORY,
      action: AUDIT_ACTION.MEMORY_PURGE,
      target: 'u1',
      from: 'user-memories',
      to: 'memories=3,summaries=2',
      actorId: 'admin-1',
    });
  });
});
