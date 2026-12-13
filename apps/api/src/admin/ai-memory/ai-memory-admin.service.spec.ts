import { AiMemoryAdminService } from './ai-memory-admin.service';
import { AiMemoryAdminController } from './ai-memory-admin.controller';
import { AUDIT_ACTION, AUDIT_MODULE, Role } from '@lucky/shared';
import { ROLES_KEY } from '../auth/roles.decorator';

/** 取原型上的方法函数（装饰器元数据挂在函数对象上），避免把方法当裸值引用。 */
function methodOf(name: keyof AiMemoryAdminController) {
  return Reflect.get(AiMemoryAdminController.prototype, name);
}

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
    aiMemoryEvent: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    conversation: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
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
    // v2 字段必须显式透出，避免默认 select 变化时静默丢失。
    expect(prisma.aiUserMemory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          importance: true,
          version: true,
          sourceConversationId: true,
          sourceMessageId: true,
        }),
      }),
    );
    expect(prisma.aiMemorySummary.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1' } }),
    );
  });

  it('按记忆查变更历史，按 userId/kind/key 过滤', async () => {
    const { service, prisma } = makeService();
    prisma.aiUserMemory.findUnique.mockResolvedValue({
      id: 'm1',
      userId: 'u1',
      kind: 'preference',
      key: 'addressAs',
    });
    prisma.aiMemoryEvent.findMany.mockResolvedValue([
      { id: 'e1', action: 'UPDATE', oldValue: '小明', newValue: '小红' },
    ]);

    const result = await service.getMemoryEvents('m1');

    expect(result.events).toHaveLength(1);
    expect(prisma.aiMemoryEvent.findMany).toHaveBeenCalledWith({
      where: { userId: 'u1', kind: 'preference', key: 'addressAs' },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  });

  it('记忆不存在时查历史返回 404', async () => {
    const { service, prisma } = makeService();
    prisma.aiUserMemory.findUnique.mockResolvedValue(null);

    await expect(service.getMemoryEvents('missing')).rejects.toThrow(
      'Memory not found',
    );
    expect(prisma.aiMemoryEvent.findMany).not.toHaveBeenCalled();
  });

  it('管理端读接口仅 ADMIN/SUPER_ADMIN 可访问（角色元数据）', () => {
    expect(Reflect.getMetadata(ROLES_KEY, methodOf('getUserMemories'))).toEqual(
      [Role.SUPER_ADMIN, Role.ADMIN],
    );
    expect(Reflect.getMetadata(ROLES_KEY, methodOf('getMemoryEvents'))).toEqual(
      [Role.SUPER_ADMIN, Role.ADMIN],
    );
    expect(Reflect.getMetadata(ROLES_KEY, methodOf('getMemoryStats'))).toEqual([
      Role.SUPER_ADMIN,
      Role.ADMIN,
    ]);
  });

  it('管理端写接口仅 SUPER_ADMIN 可访问（角色元数据）', () => {
    expect(Reflect.getMetadata(ROLES_KEY, methodOf('deleteMemory'))).toEqual([
      Role.SUPER_ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, methodOf('restoreMemory'))).toEqual([
      Role.SUPER_ADMIN,
    ]);
    expect(
      Reflect.getMetadata(ROLES_KEY, methodOf('deleteUserMemories')),
    ).toEqual([Role.SUPER_ADMIN]);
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
      reason: 'admin:delete-user-memories',
      actorId: 'admin-1',
    });
  });

  it('单条删除不存在 → 404，不更新不写审计', async () => {
    const { service, prisma, auditLog } = makeService();
    prisma.aiUserMemory.findUnique.mockResolvedValue(null);

    await expect(service.deleteMemory('missing', 'admin-1')).rejects.toThrow(
      'Memory not found',
    );
    expect(prisma.aiUserMemory.update).not.toHaveBeenCalled();
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('恢复记忆：状态回到 ACTIVE，过期时间至少再保 30 天并写审计', async () => {
    const { service, prisma, auditLog } = makeService();
    const staleExpiry = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    prisma.aiUserMemory.findUnique.mockResolvedValue({
      id: 'm1',
      userId: 'u1',
      status: 'DELETED',
      expiresAt: staleExpiry,
    });
    prisma.aiUserMemory.update.mockResolvedValue({
      id: 'm1',
      status: 'ACTIVE',
    });

    await service.restoreMemory('m1', 'admin-1');

    const updateArgs = prisma.aiUserMemory.update.mock.calls[0][0];
    expect(updateArgs.data.status).toBe('ACTIVE');
    expect(updateArgs.data.expiresAt.getTime()).toBeGreaterThanOrEqual(
      Date.now() + 30 * 24 * 60 * 60 * 1000 - 5_000,
    );
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AUDIT_ACTION.MEMORY_RESTORE,
        target: 'm1',
        from: 'status=DELETED',
        to: 'status=ACTIVE',
        actorId: 'admin-1',
      }),
    );
  });

  it('恢复记忆时保留更远的未来过期时间', async () => {
    const { service, prisma } = makeService();
    const farFuture = new Date(Date.now() + 200 * 24 * 60 * 60 * 1000);
    prisma.aiUserMemory.findUnique.mockResolvedValue({
      id: 'm1',
      userId: 'u1',
      status: 'DELETED',
      expiresAt: farFuture,
    });
    prisma.aiUserMemory.update.mockResolvedValue({ id: 'm1' });

    await service.restoreMemory('m1', 'admin-1');

    const updateArgs = prisma.aiUserMemory.update.mock.calls[0][0];
    expect(updateArgs.data.expiresAt.getTime()).toBe(farFuture.getTime());
  });

  it('恢复不存在的记忆 → 404，不更新不写审计', async () => {
    const { service, prisma, auditLog } = makeService();
    prisma.aiUserMemory.findUnique.mockResolvedValue(null);

    await expect(service.restoreMemory('missing', 'admin-1')).rejects.toThrow(
      'Memory not found',
    );
    expect(prisma.aiUserMemory.update).not.toHaveBeenCalled();
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('摘要游标超前于会话最新游标时滞后夹到 0', async () => {
    const { service, prisma } = makeService();
    prisma.aiMemorySummary.findMany.mockResolvedValue([
      {
        id: 's1',
        userId: 'u1',
        conversationId: 'c1',
        coveredToSeqId: 20,
        status: 'ACTIVE',
      },
    ]);
    prisma.conversation.findMany.mockResolvedValue([
      { id: 'c1', lastMsgSeqId: 5 },
    ]);

    const result = await service.getUserMemories('u1');

    expect(result.summaries[0].coverageLag).toBe(0);
  });

  it('没有摘要时不查会话表', async () => {
    const { service, prisma } = makeService();

    await service.getUserMemories('u1');

    expect(prisma.conversation.findMany).not.toHaveBeenCalled();
  });

  describe('getMemoryStats', () => {
    it('返回总数、各动作计数、纠正生效数与 Top keys，且不含记忆值', async () => {
      const { service, prisma } = makeService();
      prisma.aiMemoryEvent.count
        .mockResolvedValueOnce(12) // total
        .mockResolvedValueOnce(3); // corrections
      prisma.aiMemoryEvent.groupBy
        .mockResolvedValueOnce([
          { action: 'ADD', _count: { _all: 5 } },
          { action: 'UPDATE', _count: { _all: 4 } },
          { action: 'DELETE', _count: { _all: 2 } },
          { action: 'NO-OP', _count: { _all: 1 } },
        ])
        .mockResolvedValueOnce([
          { key: 'city', _count: { _all: 6 } },
          { key: 'addressAs', _count: { _all: 4 } },
        ]);

      const result = await service.getMemoryStats({ days: 7 });

      expect(result.total).toBe(12);
      expect(result.byAction).toEqual({
        ADD: 5,
        UPDATE: 4,
        DELETE: 2,
        'NO-OP': 1,
      });
      expect(result.corrections).toBe(3);
      expect(result.topKeys).toEqual([
        { key: 'city', count: 6 },
        { key: 'addressAs', count: 4 },
      ]);
      expect(result.range.days).toBe(7);
      expect(result).not.toHaveProperty('daily');
      // 纠正口径：reason='correction' 且 action 为 UPDATE/DELETE。
      expect(prisma.aiMemoryEvent.count).toHaveBeenLastCalledWith({
        where: expect.objectContaining({
          reason: 'correction',
          action: { in: ['UPDATE', 'DELETE'] },
        }),
      });
      // 不查记忆表，统计接口不返回任何记忆值。
      expect(prisma.aiUserMemory.findMany).not.toHaveBeenCalled();
    });

    it('范围内无事件时 total=0 且动作计数补零', async () => {
      const { service } = makeService();

      const result = await service.getMemoryStats({ days: 7 });

      expect(result.total).toBe(0);
      expect(result.byAction).toEqual({
        ADD: 0,
        UPDATE: 0,
        DELETE: 0,
        'NO-OP': 0,
      });
      expect(result.corrections).toBe(0);
      expect(result.topKeys).toEqual([]);
    });

    it('groupBy=day 时按天分桶且不补零', async () => {
      const { service, prisma } = makeService();
      prisma.$queryRaw.mockResolvedValue([
        { date: '2026-12-07', count: 2 },
        { date: '2026-12-09', count: 5 },
      ]);

      const result = await service.getMemoryStats({ days: 7, groupBy: 'day' });

      expect(result.daily).toEqual([
        { date: '2026-12-07', count: 2 },
        { date: '2026-12-09', count: 5 },
      ]);
      expect(result.daily).toHaveLength(2);
    });

    it('from/to 成对时 days 为 null', async () => {
      const { service } = makeService();

      const result = await service.getMemoryStats({
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-09T00:00:00.000Z',
      });

      expect(result.range.days).toBeNull();
      expect(result.range.from).toBe('2026-12-01T00:00:00.000Z');
      expect(result.range.to).toBe('2026-12-09T00:00:00.000Z');
    });

    it('只给 from 或只给 to 时 400 且不查询', async () => {
      const { service, prisma } = makeService();

      await expect(
        service.getMemoryStats({ from: '2026-12-01T00:00:00.000Z' }),
      ).rejects.toThrow('from 与 to 必须同时提供');
      await expect(
        service.getMemoryStats({ to: '2026-12-09T00:00:00.000Z' }),
      ).rejects.toThrow('from 与 to 必须同时提供');
      expect(prisma.aiMemoryEvent.count).not.toHaveBeenCalled();
    });

    it('days 与 from/to 同时提供时 400', async () => {
      const { service, prisma } = makeService();

      await expect(
        service.getMemoryStats({
          days: 7,
          from: '2026-12-01T00:00:00.000Z',
          to: '2026-12-09T00:00:00.000Z',
        }),
      ).rejects.toThrow('days 与 from/to 只能二选一');
      expect(prisma.aiMemoryEvent.count).not.toHaveBeenCalled();
    });

    it('跨度超过 90 天时 400', async () => {
      const { service, prisma } = makeService();

      await expect(
        service.getMemoryStats({
          from: '2026-01-01T00:00:00.000Z',
          to: '2026-12-01T00:00:00.000Z',
        }),
      ).rejects.toThrow('时间跨度不能超过 90 天');
      expect(prisma.aiMemoryEvent.count).not.toHaveBeenCalled();
    });

    it('from 晚于 to 时 400', async () => {
      const { service } = makeService();

      await expect(
        service.getMemoryStats({
          from: '2026-12-09T00:00:00.000Z',
          to: '2026-12-01T00:00:00.000Z',
        }),
      ).rejects.toThrow('from 不能晚于 to');
    });
  });
});
