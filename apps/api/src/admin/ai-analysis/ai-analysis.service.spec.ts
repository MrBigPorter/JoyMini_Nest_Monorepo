import { BadRequestException, ConflictException } from '@nestjs/common';
import { AiAnalysisService } from './ai-analysis.service';

function makeService() {
  const prisma = {
    aiAnalysisRun: {
      upsert: jest.fn().mockResolvedValue({ id: 'run-1' }),
      update: jest.fn().mockResolvedValue({ id: 'run-1', status: 'COMPLETED' }),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
    },
    aiAnswerFeedback: { findMany: jest.fn().mockResolvedValue([]) },
    aiTrace: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    aiSecurityEvent: { findMany: jest.fn().mockResolvedValue([]) },
    aiEvalResult: { findMany: jest.fn().mockResolvedValue([]) },
    conversation: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    aiMetricWindow: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    aiProblemEvent: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      count: jest.fn().mockResolvedValue(0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    aiProblemCluster: {
      upsert: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    aiProblemClusterDay: {
      upsert: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    aiAnalysisAlert: {
      upsert: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    $executeRawUnsafe: jest.fn().mockResolvedValue(1),
  };
  const locks = {
    runWithLock: jest.fn(
      async (_key: string, _ttl: number, callback: () => Promise<unknown>) =>
        callback(),
    ),
  };
  const ai = { generateEmbedding: jest.fn().mockResolvedValue(null) };
  return {
    prisma,
    locks,
    ai,
    evalDatasets: { addCases: jest.fn() },
    service: new AiAnalysisService(
      prisma as any,
      locks as any,
      { addCases: jest.fn() } as any,
      ai as any,
    ),
  };
}

const DAY = new Date('2026-11-20T00:00:00.000Z');
const NEXT_DAY = new Date('2026-11-21T00:00:00.000Z');

function traceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'trace-1',
    conversationId: 'conv-real',
    triggerMessageId: null,
    intent: 'rag',
    status: 'SUCCESS',
    input: 'How do I reset my password?',
    metadata: { retrieval: { attempted: true } },
    createdAt: new Date('2026-11-20T01:00:00.000Z'),
    spans: [{ type: 'rag', output: { sourceCount: 0 } }],
    ...overrides,
  };
}

const EMPTY_INTENT_CLASS = {
  ragByClass: { knowledge: 0, tool: 0, unknown: 0 },
  zeroByClass: { knowledge: 0, tool: 0, unknown: 0 },
};

function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'event-1',
    type: 'ZERO_HIT',
    intent: null,
    domain: null,
    severity: 1,
    occurredAt: new Date('2026-11-20T01:00:00.000Z'),
    metadata: { questionPreview: 'Where is my order?' },
    clusterId: null,
    ...overrides,
  };
}

describe('AiAnalysisService', () => {
  it('runWindow 通过 Redis 锁执行并写指标', async () => {
    const { service, prisma, locks } = makeService();

    const result = await service.runWindow('2026-11-20', 'admin-1');

    expect(locks.runWithLock).toHaveBeenCalledWith(
      expect.stringContaining('2026-11-20'),
      30 * 60 * 1000,
      expect.any(Function),
      true,
    );
    expect(prisma.aiAnalysisRun.upsert).toHaveBeenCalled();
    expect(prisma.aiMetricWindow.createMany).toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'COMPLETED' });
  });

  it('锁被占用时返回 409', async () => {
    const { service, locks } = makeService();
    locks.runWithLock.mockRejectedValueOnce(new Error('Lock busy: key'));

    await expect(service.runWindow('2026-11-20')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('非法日期直接 400', async () => {
    const { service, locks } = makeService();

    await expect(service.runWindow('2026-13-99')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(locks.runWithLock).not.toHaveBeenCalled();
  });

  it('embedding 为 null 时回退到 signature 精确聚类', async () => {
    const { service, prisma, ai } = makeService();
    prisma.aiProblemEvent.findMany.mockResolvedValue([eventRow()]);
    prisma.aiProblemCluster.upsert.mockResolvedValue({ id: 'cluster-1' });
    prisma.aiProblemEvent.count.mockResolvedValue(1);
    ai.generateEmbedding.mockResolvedValue(null);

    const created = await (service as any).clusterWindow(DAY);

    expect(created).toBe(1);
    expect(ai.generateEmbedding).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    expect(prisma.aiProblemCluster.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { signature: expect.any(String) } }),
    );
    expect(prisma.aiProblemEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['event-1'] } },
      data: { clusterId: 'cluster-1' },
    });
  });

  it('最近簇距离低于阈值时合并并保留目标簇代表问题', async () => {
    const { service, prisma, ai } = makeService();
    prisma.aiProblemEvent.findMany.mockResolvedValue([eventRow()]);
    prisma.aiProblemEvent.count.mockResolvedValue(2);
    prisma.$queryRawUnsafe.mockResolvedValue([
      {
        id: 'cluster-existing',
        distance: 0.05,
        severity: 3,
        last_seen_at: new Date('2026-11-19T00:00:00.000Z'),
      },
    ]);
    ai.generateEmbedding.mockResolvedValue(Array(1024).fill(0.01));

    await (service as any).clusterWindow(DAY);

    expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('<=> $1::vector'),
      expect.stringMatching(/^\[/),
    );
    expect(prisma.aiProblemCluster.upsert).not.toHaveBeenCalled();
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    const mergeCall = prisma.aiProblemCluster.update.mock.calls.find(
      ([arg]: any[]) => arg.where.id === 'cluster-existing',
    );
    expect(mergeCall?.[0].data).not.toHaveProperty('representativeText');
    expect(prisma.aiProblemEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['event-1'] } },
      data: { clusterId: 'cluster-existing' },
    });
    expect(prisma.aiProblemClusterDay.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          clusterId_day: { clusterId: 'cluster-existing', day: DAY },
        },
        update: { count: 2 },
      }),
    );
  });

  it('重跑同一窗口时计数从事件重算，不累加', async () => {
    const { service, prisma, ai } = makeService();
    prisma.aiProblemEvent.findMany.mockResolvedValue([eventRow()]);
    prisma.aiProblemCluster.upsert.mockResolvedValue({ id: 'cluster-1' });
    prisma.aiProblemEvent.count.mockResolvedValue(2);
    ai.generateEmbedding.mockResolvedValue(null);

    await (service as any).clusterWindow(DAY);
    await (service as any).clusterWindow(DAY);

    const counts = prisma.aiProblemCluster.update.mock.calls
      .map(([arg]: any[]) => arg?.data?.count)
      .filter((value: unknown) => value !== undefined);
    expect(counts).toEqual([2, 2]);
  });

  describe('验收流量排除', () => {
    it('acceptance-only 窗口不产生事件，指标桶全为 0，排除计数如实返回', async () => {
      const { service, prisma } = makeService();
      prisma.aiTrace.findMany.mockResolvedValue([
        traceRow({ conversationId: 'conv-accept' }),
      ]);
      prisma.conversation.findMany.mockResolvedValue([
        { id: 'conv-accept', createdAt: new Date('2026-11-20T01:00:00.000Z') },
      ]);

      const result = await (service as any).collectEvents(DAY, NEXT_DAY);

      expect(result.events).toEqual([]);
      expect(result.excludedEvents).toBe(1);
      expect(result.acceptance).toMatchObject({
        traces: 1,
        conversations: 1,
      });
      expect(result.intentClass).toEqual(EMPTY_INTENT_CLASS);
    });

    it('混合窗口只保留真实业务事件，验收轨迹不计入意图桶', async () => {
      const { service, prisma } = makeService();
      prisma.aiTrace.findMany.mockResolvedValue([
        traceRow({
          id: 'trace-real',
          conversationId: 'conv-real',
          intent: 'rag',
        }),
        traceRow({
          id: 'trace-accept',
          conversationId: 'conv-accept',
          intent: 'rag',
        }),
      ]);
      prisma.conversation.findMany.mockResolvedValue([
        { id: 'conv-accept', createdAt: new Date('2026-11-20T01:00:00.000Z') },
      ]);

      const result = await (service as any).collectEvents(DAY, NEXT_DAY);

      expect(result.events).toHaveLength(1);
      expect(result.events[0]).toMatchObject({
        type: 'ZERO_HIT',
        conversationId: 'conv-real',
      });
      expect(result.excludedEvents).toBe(1);
      expect(result.intentClass).toEqual({
        ragByClass: { knowledge: 1, tool: 0, unknown: 0 },
        zeroByClass: { knowledge: 1, tool: 0, unknown: 0 },
      });
    });

    it('工具型零命中只进意图桶，不落问题事件', async () => {
      const { service, prisma } = makeService();
      prisma.aiTrace.findMany.mockResolvedValue([
        traceRow({ conversationId: 'conv-real', intent: 'order' }),
      ]);

      const result = await (service as any).collectEvents(DAY, NEXT_DAY);

      expect(result.events).toEqual([]);
      expect(result.excludedEvents).toBe(0);
      expect(result.intentClass).toEqual({
        ragByClass: { knowledge: 0, tool: 1, unknown: 0 },
        zeroByClass: { knowledge: 0, tool: 1, unknown: 0 },
      });
    });

    it('未实际尝试检索的轨迹不计数也不落事件', async () => {
      const { service, prisma } = makeService();
      prisma.aiTrace.findMany.mockResolvedValue([
        traceRow({
          conversationId: 'conv-real',
          intent: 'rag',
          metadata: { retrieval: { attempted: false } },
        }),
      ]);

      const result = await (service as any).collectEvents(DAY, NEXT_DAY);

      expect(result.events).toEqual([]);
      expect(result.intentClass).toEqual(EMPTY_INTENT_CLASS);
    });

    it('未知意图零命中归 unknown，不落事件', async () => {
      const { service, prisma } = makeService();
      prisma.aiTrace.findMany.mockResolvedValue([
        traceRow({ conversationId: 'conv-real', intent: 'general' }),
      ]);

      const result = await (service as any).collectEvents(DAY, NEXT_DAY);

      expect(result.events).toEqual([]);
      expect(result.intentClass).toEqual({
        ragByClass: { knowledge: 0, tool: 0, unknown: 1 },
        zeroByClass: { knowledge: 0, tool: 0, unknown: 1 },
      });
    });

    it('重跑清理删除验收会话事件与旧的非知识型零命中，保留知识型', async () => {
      const { service, prisma } = makeService();
      prisma.aiProblemEvent.findMany
        .mockResolvedValueOnce([{ id: 'event-accept', clusterId: 'cluster-1' }])
        .mockResolvedValueOnce([
          { id: 'event-tool', intent: 'order', clusterId: 'cluster-2' },
          { id: 'event-null', intent: null, clusterId: null },
          { id: 'event-knowledge', intent: 'rag', clusterId: 'cluster-3' },
        ]);

      const affected = await (service as any).cleanupWindowEvents(DAY, {
        conversationIds: new Set(['conv-accept']),
        traces: 0,
        conversations: 0,
      });

      expect(prisma.aiProblemEvent.deleteMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['event-accept', 'event-tool', 'event-null'] },
        },
      });
      expect(affected).toEqual(['cluster-1', 'cluster-2']);
    });
  });

  describe('指标口径', () => {
    it('零命中率按知识型口径，并额外产出三类 INTENT_CLASS 行', async () => {
      const { service, prisma } = makeService();
      prisma.aiTrace.count.mockResolvedValue(4);
      prisma.conversation.count.mockResolvedValue(2);
      prisma.aiTrace.groupBy.mockResolvedValue([
        { intent: 'rag', _count: { id: 2 } },
        { intent: 'order', _count: { id: 1 } },
      ]);

      const events = [{ type: 'ZERO_HIT', intent: 'rag' }];
      const rows = await (service as any).collectMetrics(
        DAY,
        NEXT_DAY,
        events,
        {
          conversationIds: new Set(['conv-accept']),
          traces: 0,
          conversations: 0,
        },
        {
          ragByClass: { knowledge: 2, tool: 1, unknown: 0 },
          zeroByClass: { knowledge: 1, tool: 0, unknown: 0 },
        },
      );

      expect(prisma.aiTrace.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            conversationId: { notIn: ['conv-accept'] },
          }),
        }),
      );
      expect(prisma.conversation.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { notIn: ['conv-accept'] },
          }),
        }),
      );

      const find = (metric: string, dimension: string, value: string) =>
        rows.find(
          (row: any) =>
            row.metric === metric &&
            row.dimension === dimension &&
            row.dimensionValue === value,
        );
      expect(rows).toHaveLength(10);
      expect(find('zero_hit_rate', 'ALL', 'ALL')).toMatchObject({
        numerator: 1,
        denominator: 2,
      });
      expect(find('zero_hit_rate', 'INTENT_CLASS', 'knowledge')).toMatchObject({
        numerator: 1,
        denominator: 2,
      });
      expect(find('zero_hit_rate', 'INTENT_CLASS', 'tool')).toMatchObject({
        numerator: 0,
        denominator: 1,
      });
      expect(find('zero_hit_rate', 'INTENT_CLASS', 'unknown')).toMatchObject({
        numerator: 0,
        denominator: 0,
      });
      expect(find('problem_rate', 'INTENT', 'rag')).toMatchObject({
        numerator: 1,
        denominator: 2,
      });
    });
  });

  describe('窗口执行与运行元数据', () => {
    it('先清理再持久化，并把排除计数写进 run metadata', async () => {
      const { service, prisma } = makeService();
      const order: string[] = [];
      jest
        .spyOn(service as any, 'collectEvents')
        .mockImplementation(async () => {
          order.push('collect');
          return {
            events: [{ type: 'ZERO_HIT' }],
            acceptance: {
              conversationIds: new Set(['conv-accept']),
              traces: 2,
              conversations: 1,
            },
            intentClass: EMPTY_INTENT_CLASS,
            excludedEvents: 3,
          };
        });
      jest
        .spyOn(service as any, 'cleanupWindowEvents')
        .mockImplementation(async () => {
          order.push('cleanup');
          return [];
        });
      jest
        .spyOn(service as any, 'persistEvents')
        .mockImplementation(async () => {
          order.push('persist');
        });
      jest
        .spyOn(service as any, 'clusterWindow')
        .mockImplementation(async () => {
          order.push('cluster');
          return 0;
        });
      jest
        .spyOn(service as any, 'refreshAffectedClusters')
        .mockImplementation(async () => {
          order.push('refresh');
        });
      jest
        .spyOn(service as any, 'collectMetrics')
        .mockImplementation(async () => {
          order.push('metrics');
          return [];
        });
      jest
        .spyOn(service as any, 'persistMetrics')
        .mockImplementation(async () => {
          order.push('persistMetrics');
        });
      jest
        .spyOn(service as any, 'evaluateAlerts')
        .mockImplementation(async () => {
          order.push('alerts');
        });

      await service.runWindow('2026-11-20', 'admin-1');

      expect(order).toEqual([
        'collect',
        'cleanup',
        'persist',
        'cluster',
        'refresh',
        'metrics',
        'persistMetrics',
        'alerts',
      ]);
      expect(prisma.aiAnalysisRun.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            metadata: expect.objectContaining({
              excludedAcceptance: {
                events: 3,
                traces: 2,
                conversations: 1,
              },
              excludedReason: 'acceptance_traffic_excluded',
            }),
          }),
        }),
      );
    });

    it('listMetrics 从 run metadata 透出排除计数，旧 run 返回 null', async () => {
      const { service, prisma } = makeService();
      prisma.aiMetricWindow.findMany.mockResolvedValue([]);
      prisma.aiAnalysisRun.findUnique.mockResolvedValue({
        metadata: {
          createdBy: 'admin-1',
          excludedAcceptance: { events: 2, traces: 1, conversations: 1 },
          excludedReason: 'acceptance_traffic_excluded',
        },
      });

      const current = await service.listMetrics('2026-11-20');
      expect(current.excluded).toEqual({
        acceptance: { events: 2, traces: 1, conversations: 1 },
        reason: 'acceptance_traffic_excluded',
      });

      prisma.aiAnalysisRun.findUnique.mockResolvedValue({
        metadata: { createdBy: 'system' },
      });
      const legacy = await service.listMetrics('2026-11-20');
      expect(legacy.excluded).toBeNull();
    });
  });
});
