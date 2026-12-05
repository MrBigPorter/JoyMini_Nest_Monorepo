import { BadRequestException, ConflictException } from '@nestjs/common';
import { AiAnalysisService } from './ai-analysis.service';

function makeService() {
  const prisma: any = {
    aiAnalysisRun: {
      upsert: jest.fn().mockResolvedValue({ id: 'run-1' }),
      update: jest.fn().mockResolvedValue({ id: 'run-1', status: 'COMPLETED' }),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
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
      upsert: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    aiProblemCluster: {
      upsert: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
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
    $transaction: jest.fn(async (arg: any) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    ),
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
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  return {
    prisma,
    locks,
    ai,
    audit,
    evalDatasets: { addCases: jest.fn() },
    service: new AiAnalysisService(
      prisma as any,
      locks as any,
      { addCases: jest.fn() } as any,
      ai as any,
      audit as any,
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

    it('重跑对账：删除不在本轮保留集里的旧事件，保留命中事件', async () => {
      const { service, prisma } = makeService();
      prisma.aiProblemEvent.findMany.mockResolvedValueOnce([
        {
          id: 'event-accept',
          type: 'ZERO_HIT',
          sourceId: 'src-accept',
          conversationId: 'conv-accept',
          clusterId: 'cluster-1',
        },
        {
          id: 'event-attempted-false',
          type: 'ZERO_HIT',
          sourceId: 'src-not-attempted',
          conversationId: 'conv-real',
          clusterId: 'cluster-2',
        },
        {
          id: 'event-kept',
          type: 'ZERO_HIT',
          sourceId: 'src-kept',
          conversationId: 'conv-real',
          clusterId: 'cluster-3',
        },
      ]);

      const result = await (service as any).persistEvents(
        DAY,
        [
          {
            occurredAt: DAY,
            type: 'ZERO_HIT',
            severity: 1,
            confidence: 1,
            source: 'trace',
            sourceId: 'src-kept',
            conversationId: 'conv-real',
          },
        ],
        {
          conversationIds: new Set(['conv-accept']),
          traces: 0,
          conversations: 0,
        },
      );

      expect(prisma.aiProblemEvent.deleteMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['event-accept', 'event-attempted-false'] },
        },
      });
      expect(prisma.aiProblemEvent.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { type_sourceId: { type: 'ZERO_HIT', sourceId: 'src-kept' } },
        }),
      );
      expect(result.deletedAcceptanceEvents).toBe(1);
      expect(result.affectedClusters).toEqual(['cluster-1', 'cluster-2']);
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
    it('先对账持久化再聚类，并把操作人与排除计数写进 run metadata', async () => {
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
        .spyOn(service as any, 'persistEvents')
        .mockImplementation(async () => {
          order.push('persist');
          return {
            affectedClusters: ['cluster-1'],
            deletedAcceptanceEvents: 3,
          };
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
              createdBy: 'admin-1',
              excludedAcceptance: {
                events: 3,
                draftsFiltered: 3,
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
        acceptance: {
          events: 2,
          draftsFiltered: 0,
          traces: 1,
          conversations: 1,
        },
        reason: 'acceptance_traffic_excluded',
      });

      prisma.aiAnalysisRun.findUnique.mockResolvedValue({
        metadata: { createdBy: 'system' },
      });
      const legacy = await service.listMetrics('2026-11-20');
      expect(legacy.excluded).toBeNull();
    });
  });

  describe('告警方向与撤销', () => {
    const metric = (numerator: number, denominator: number): any => ({
      metric: 'problem_rate',
      dimension: 'ALL',
      dimensionValue: 'ALL',
      numerator,
      denominator,
    });
    const baseline = (value: number) =>
      jest.fn().mockResolvedValue([{ value }, { value }, { value }]);

    it('当日值低于基线时不告警，并撤销窗口内旧告警', async () => {
      const { service, prisma } = makeService();
      prisma.aiMetricWindow.findMany.mockImplementation(baseline(0.2));
      prisma.aiAnalysisAlert.findMany.mockResolvedValue([
        {
          id: 'alert-old',
          metric: 'problem_rate',
          dimension: 'ALL',
          dimensionValue: 'ALL',
        },
      ]);

      await (service as any).evaluateAlerts(DAY, [metric(1, 10)]);

      expect(prisma.aiAnalysisAlert.upsert).not.toHaveBeenCalled();
      expect(prisma.aiAnalysisAlert.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { windowStart: DAY } }),
      );
      expect(prisma.aiAnalysisAlert.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['alert-old'] } },
      });
    });

    it('显著高于基线且达到 20% 时告警，文案含两数与方向', async () => {
      const { service, prisma } = makeService();
      prisma.aiMetricWindow.findMany.mockImplementation(baseline(0.1));

      await (service as any).evaluateAlerts(DAY, [metric(3, 10)]);

      expect(prisma.aiAnalysisAlert.upsert).toHaveBeenCalledTimes(1);
      const args = prisma.aiAnalysisAlert.upsert.mock.calls[0][0];
      expect(args.create).toMatchObject({
        value: 0.3,
        sampleSize: 10,
      });
      expect(args.create.baseline).toBeCloseTo(0.1, 6);
      expect(args.create.message).toContain('30.0%');
      expect(args.create.message).toContain('10.0%');
      expect(args.create.message).toContain('+20.0 个百分点');
      expect(args.create.message).toContain('高于近 7 天基线');
    });

    it('高于基线但未达 20% 绝对水位时不告警', async () => {
      const { service, prisma } = makeService();
      prisma.aiMetricWindow.findMany.mockImplementation(baseline(0.05));

      await (service as any).evaluateAlerts(DAY, [metric(15, 100)]);

      expect(prisma.aiAnalysisAlert.upsert).not.toHaveBeenCalled();
    });

    it('分母小于 5 时不参与告警判断', async () => {
      const { service, prisma } = makeService();

      await (service as any).evaluateAlerts(DAY, [metric(3, 4)]);

      expect(prisma.aiMetricWindow.findMany).not.toHaveBeenCalled();
      expect(prisma.aiAnalysisAlert.upsert).not.toHaveBeenCalled();
    });

    it('重复重跑同一窗口按 upsert 幂等，且保留本轮仍成立的告警', async () => {
      const { service, prisma } = makeService();
      prisma.aiMetricWindow.findMany.mockImplementation(baseline(0.1));
      prisma.aiAnalysisAlert.findMany.mockResolvedValue([
        {
          id: 'alert-kept',
          metric: 'problem_rate',
          dimension: 'ALL',
          dimensionValue: 'ALL',
        },
      ]);

      await (service as any).evaluateAlerts(DAY, [metric(3, 10)]);
      await (service as any).evaluateAlerts(DAY, [metric(3, 10)]);

      expect(prisma.aiAnalysisAlert.upsert).toHaveBeenCalledTimes(2);
      expect(prisma.aiAnalysisAlert.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('空簇生命周期', () => {
    it('簇列表默认只返回 count>0 的簇', async () => {
      const { service, prisma } = makeService();

      await service.listClusters({});

      const where = { count: { gt: 0 } };
      expect(prisma.aiProblemCluster.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where }),
      );
      expect(prisma.aiProblemCluster.count).toHaveBeenCalledWith({ where });
    });

    it('includeEmpty 时不做计数过滤', async () => {
      const { service, prisma } = makeService();

      await service.listClusters({ includeEmpty: true });

      expect(prisma.aiProblemCluster.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} }),
      );
    });

    it('从空簇创建回归用例返回 400', async () => {
      const { service, prisma } = makeService();
      prisma.aiProblemCluster.findUnique.mockResolvedValue({
        id: 'cluster-empty',
        representativeText: 'Where is my order?',
        count: 0,
      });

      await expect(
        service.createRegressionFromCluster('cluster-empty', 'ds-1', '跟踪号'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('保留期清理删除 30 天未更新的空簇', async () => {
      const { service, prisma } = makeService();

      await service.purgeExpired();

      expect(prisma.aiProblemCluster.deleteMany).toHaveBeenCalledWith({
        where: { count: 0, updatedAt: { lt: expect.any(Date) } },
      });
    });
  });

  describe('簇与告警审计', () => {
    it('簇更新按实际变更分别留痕，目标与前后值完整', async () => {
      const { service, prisma, audit } = makeService();
      prisma.aiProblemCluster.findUnique.mockResolvedValue({
        id: 'cluster-1',
        status: 'NEW',
        ownerAdminId: null,
        fixType: null,
      });
      prisma.aiProblemCluster.update.mockResolvedValue({ id: 'cluster-1' });

      await service.updateCluster(
        'cluster-1',
        { status: 'FIXING', ownerAdminId: 'admin-9', fixType: 'prompt' },
        'admin-1',
      );

      expect(audit.record).toHaveBeenCalledTimes(3);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          module: 'ai-ops-clusters',
          action: 'update-status',
          target: 'cluster-1',
          from: 'NEW',
          to: 'FIXING',
          actorId: 'admin-1',
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          module: 'ai-ops-clusters',
          action: 'assign-owner',
          target: 'cluster-1',
          from: null,
          to: 'admin-9',
          actorId: 'admin-1',
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          module: 'ai-ops-clusters',
          action: 'set-fix-type',
          target: 'cluster-1',
          from: null,
          to: 'prompt',
          actorId: 'admin-1',
        }),
      );
    });

    it('簇更新无实际变更时不产生审计', async () => {
      const { service, prisma, audit } = makeService();
      prisma.aiProblemCluster.findUnique.mockResolvedValue({
        id: 'cluster-1',
        status: 'NEW',
        ownerAdminId: 'admin-9',
        fixType: 'prompt',
      });
      prisma.aiProblemCluster.update.mockResolvedValue({ id: 'cluster-1' });

      await service.updateCluster(
        'cluster-1',
        { status: 'NEW', ownerAdminId: 'admin-9', fixType: 'prompt' },
        'admin-1',
      );

      expect(audit.record).not.toHaveBeenCalled();
    });

    it('从簇创建回归后写一条 create-regression 审计', async () => {
      const { service, prisma, audit } = makeService();
      prisma.aiProblemCluster.findUnique.mockResolvedValue({
        id: 'cluster-1',
        representativeText: 'Where is my order?',
        count: 3,
      });
      prisma.aiProblemCluster.update.mockResolvedValue({ id: 'cluster-1' });

      await service.createRegressionFromCluster(
        'cluster-1',
        'ds-1',
        '跟踪号',
        'admin-1',
      );

      expect(audit.record).toHaveBeenCalledTimes(1);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          module: 'ai-ops-clusters',
          action: 'create-regression',
          target: 'cluster-1',
          to: 'ds-1',
          actorId: 'admin-1',
        }),
      );
    });

    it('告警确认写 ack 审计，记录前后状态', async () => {
      const { service, prisma, audit } = makeService();
      prisma.aiAnalysisAlert.findUnique.mockResolvedValue({
        id: 'alert-1',
        status: 'OPEN',
      });
      prisma.aiAnalysisAlert.update.mockResolvedValue({
        id: 'alert-1',
        status: 'ACK',
      });

      await service.ackAlert('alert-1', 'admin-1');

      expect(audit.record).toHaveBeenCalledTimes(1);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          module: 'ai-ops-alerts',
          action: 'ack',
          target: 'alert-1',
          from: 'OPEN',
          to: 'ACK',
          actorId: 'admin-1',
        }),
      );
    });

    it('审计写失败不阻塞簇更新与告警确认', async () => {
      const { service, prisma, audit } = makeService();
      audit.record.mockRejectedValue(new Error('audit down'));
      prisma.aiProblemCluster.findUnique.mockResolvedValue({
        id: 'cluster-1',
        status: 'NEW',
        ownerAdminId: null,
        fixType: null,
      });
      prisma.aiProblemCluster.update.mockResolvedValue({ id: 'cluster-1' });
      prisma.aiAnalysisAlert.findUnique.mockResolvedValue({
        id: 'alert-1',
        status: 'OPEN',
      });
      prisma.aiAnalysisAlert.update.mockResolvedValue({
        id: 'alert-1',
        status: 'ACK',
      });

      await expect(
        service.updateCluster('cluster-1', { status: 'FIXING' }, 'admin-1'),
      ).resolves.toBeTruthy();
      await expect(
        service.ackAlert('alert-1', 'admin-1'),
      ).resolves.toMatchObject({ status: 'ACK' });
    });
  });
});
