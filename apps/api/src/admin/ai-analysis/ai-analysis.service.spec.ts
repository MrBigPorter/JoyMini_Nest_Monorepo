import { BadRequestException, ConflictException } from '@nestjs/common';
import { AiAnalysisService, parseTrafficScope } from './ai-analysis.service';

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
      expect.objectContaining({
        where: {
          trafficScope_signature: {
            trafficScope: 'business',
            signature: expect.any(String),
          },
        },
      }),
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
      'business',
    );
    expect(prisma.$queryRawUnsafe.mock.calls[0][0]).toContain(
      'traffic_scope = $2',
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
        {
          id: 'conv-accept',
          createdAt: new Date('2026-11-20T01:00:00.000Z'),
          aiMetadata: { trafficSource: 'e2e_acceptance_v1' },
        },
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
        {
          id: 'conv-accept',
          createdAt: new Date('2026-11-20T01:00:00.000Z'),
          aiMetadata: { trafficSource: 'e2e_acceptance_v1' },
        },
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
          where: {
            trafficScope_type_sourceId: {
              trafficScope: 'business',
              type: 'ZERO_HIT',
              sourceId: 'src-kept',
            },
          },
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
    it('先算后写：采集、聚类计划与指标在事务外完成，事务内按顺序落库并写 run metadata', async () => {
      const { service, prisma } = makeService();
      const order: string[] = [];
      jest
        .spyOn(service as any, 'collectEvents')
        .mockImplementation(async () => {
          order.push('collect');
          return {
            events: [{ type: 'ZERO_HIT', sourceId: 'src-1' }],
            acceptance: {
              conversationIds: new Set(['conv-accept']),
              traces: 2,
              conversations: 1,
            },
            traffic: {
              kinds: new Map([
                ['conv-real', 'real'],
                ['conv-accept', 'acceptance'],
              ]),
            },
            intentClass: EMPTY_INTENT_CLASS,
            excludedEvents: 3,
            scopeCounts: {
              trafficScope: 'business',
              included: {
                events: 1,
                traces: 1,
                conversations: 1,
                byTraffic: { real: 1, sim: 0, acceptance: 0 },
              },
              excluded: {
                events: 0,
                draftsFiltered: 3,
                traces: 2,
                conversations: 1,
                byTraffic: { real: 0, sim: 0, acceptance: 1 },
              },
            },
          };
        });
      jest
        .spyOn(service as any, 'computeClusterPlan')
        .mockImplementation(async () => {
          order.push('compute');
          expect(prisma.$transaction).not.toHaveBeenCalled();
          return {
            trafficScope: 'business',
            groupCount: 0,
            existingTargets: new Map(),
            signatureClusters: [],
          };
        });
      jest
        .spyOn(service as any, 'collectMetrics')
        .mockImplementation(async () => {
          order.push('metrics');
          expect(prisma.$transaction).not.toHaveBeenCalled();
          return [];
        });
      jest
        .spyOn(service as any, 'reconcileEventsInTx')
        .mockImplementation(async () => {
          order.push('reconcile');
          return {
            affectedClusters: ['cluster-1'],
            deletedTrafficEvents: 3,
            deletedAcceptanceEvents: 3,
            eventIds: new Map(),
          };
        });
      jest
        .spyOn(service as any, 'applyClusterPlanInTx')
        .mockImplementation(async () => {
          order.push('applyCluster');
        });
      jest
        .spyOn(service as any, 'persistMetricsInTx')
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
        'compute',
        'metrics',
        'reconcile',
        'applyCluster',
        'persistMetrics',
        'alerts',
      ]);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.aiAnalysisRun.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            metadata: expect.objectContaining({
              createdBy: 'admin-1',
              trafficScope: 'business',
              excludedAcceptance: {
                events: 3,
                draftsFiltered: 3,
                traces: 2,
                conversations: 1,
              },
              excludedReason: 'acceptance_traffic_excluded',
              scopeCounts: expect.objectContaining({
                trafficScope: 'business',
                included: expect.objectContaining({ events: 1 }),
                excluded: expect.objectContaining({ events: 3 }),
              }),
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

      const where = { trafficScope: 'business', count: { gt: 0 } };
      expect(prisma.aiProblemCluster.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where }),
      );
      expect(prisma.aiProblemCluster.count).toHaveBeenCalledWith({ where });
    });

    it('includeEmpty 时不做计数过滤', async () => {
      const { service, prisma } = makeService();

      await service.listClusters({ includeEmpty: true });

      expect(prisma.aiProblemCluster.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { trafficScope: 'business' } }),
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

  describe('trafficScope 解析与锁键', () => {
    it('parseTrafficScope 默认 business，支持 acceptance/all，非法值 400', () => {
      expect(parseTrafficScope()).toBe('business');
      expect(parseTrafficScope('')).toBe('business');
      expect(parseTrafficScope(' business ')).toBe('business');
      expect(parseTrafficScope('acceptance')).toBe('acceptance');
      expect(parseTrafficScope('all')).toBe('all');
      expect(() => parseTrafficScope('other')).toThrow(BadRequestException);
    });

    it('runWindow 非法 trafficScope 在取锁前抛 400', async () => {
      const { service, locks } = makeService();

      await expect(
        (service as any).runWindow('2026-11-20', 'admin-1', 'other'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(locks.runWithLock).not.toHaveBeenCalled();
    });

    it('运行锁键按窗口+范围隔离，三范围键互不相同', async () => {
      const { service, locks } = makeService();
      jest.spyOn(service as any, 'collectEvents').mockResolvedValue({
        events: [],
        acceptance: {
          conversationIds: new Set<string>(),
          traces: 0,
          conversations: 0,
        },
        traffic: { kinds: new Map() },
        intentClass: EMPTY_INTENT_CLASS,
        excludedEvents: 0,
        scopeCounts: {
          trafficScope: 'business',
          included: {
            events: 0,
            traces: 0,
            conversations: 0,
            byTraffic: { real: 0, sim: 0, acceptance: 0 },
          },
          excluded: {
            events: 0,
            draftsFiltered: 0,
            traces: 0,
            conversations: 0,
            byTraffic: { real: 0, sim: 0, acceptance: 0 },
          },
        },
      });
      jest.spyOn(service as any, 'computeClusterPlan').mockResolvedValue({
        trafficScope: 'business',
        groupCount: 0,
        existingTargets: new Map(),
        signatureClusters: [],
      });
      jest.spyOn(service as any, 'collectMetrics').mockResolvedValue([]);

      await service.runWindow('2026-11-20', 'admin-1');
      await service.runWindow('2026-11-20', 'admin-1', 'acceptance');
      await service.runWindow('2026-11-20', 'admin-1', 'all');

      expect(locks.runWithLock.mock.calls.map((call: any[]) => call[0])).toEqual([
        'ai:analysis:2026-11-20T00:00:00.000Z:business',
        'ai:analysis:2026-11-20T00:00:00.000Z:acceptance',
        'ai:analysis:2026-11-20T00:00:00.000Z:all',
      ]);
    });

    it('不同范围可并行执行，同范围并发第二个返回 409', async () => {
      const { service, locks } = makeService();
      const active = new Set<string>();
      const entered: string[] = [];
      let releaseBoth!: () => void;
      const barrier = new Promise<void>((resolve) => {
        releaseBoth = resolve;
      });
      locks.runWithLock.mockImplementation(
        async (key: string, _ttl: number, callback: () => Promise<unknown>) => {
          if (active.has(key)) throw new Error(`Lock busy: ${key}`);
          active.add(key);
          entered.push(key);
          if (entered.length === 2) releaseBoth();
          await barrier;
          try {
            return await callback();
          } finally {
            active.delete(key);
          }
        },
      );

      const [business, acceptance] = await Promise.all([
        service.runWindow('2026-11-20', 'admin-1', 'business'),
        service.runWindow('2026-11-20', 'admin-1', 'acceptance'),
      ]);
      expect(business).toMatchObject({ status: 'COMPLETED' });
      expect(acceptance).toMatchObject({ status: 'COMPLETED' });
      expect(new Set(entered).size).toBe(2);

      const { service: sameService, locks: sameLocks } = makeService();
      const activeSame = new Set<string>();
      let releaseFirst!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let firstEntered!: () => void;
      const firstEnteredPromise = new Promise<void>((resolve) => {
        firstEntered = resolve;
      });
      let calls = 0;
      sameLocks.runWithLock.mockImplementation(
        async (key: string, _ttl: number, callback: () => Promise<unknown>) => {
          if (activeSame.has(key)) throw new Error(`Lock busy: ${key}`);
          activeSame.add(key);
          calls += 1;
          if (calls === 1) {
            firstEntered();
            await gate;
          }
          try {
            return await callback();
          } finally {
            activeSame.delete(key);
          }
        },
      );

      const first = sameService.runWindow('2026-11-20', 'admin-1', 'business');
      await firstEnteredPromise;
      await expect(
        sameService.runWindow('2026-11-20', 'admin-1', 'business'),
      ).rejects.toBeInstanceOf(ConflictException);
      releaseFirst();
      await expect(first).resolves.toMatchObject({ status: 'COMPLETED' });
    });
  });

  describe('流量范围归属与分母口径', () => {
    function scopedConversations() {
      return [
        {
          id: 'conv-real',
          createdAt: new Date('2026-11-20T01:00:00.000Z'),
          aiMetadata: null,
        },
        {
          id: 'conv-sim',
          createdAt: new Date('2026-11-20T01:00:00.000Z'),
          aiMetadata: { trafficSource: 'simulation_support_v1' },
        },
        {
          id: 'conv-accept',
          createdAt: new Date('2026-11-20T01:00:00.000Z'),
          aiMetadata: { trafficSource: 'e2e_acceptance_v1' },
        },
      ];
    }

    it('混合流量日按会话归属事件：business=real/sim、acceptance=acceptance、all=全收，无会话事件只归 business/all', async () => {
      const { service, prisma } = makeService();
      prisma.conversation.findMany.mockResolvedValue(scopedConversations());
      prisma.aiTrace.findMany.mockResolvedValue([
        traceRow({ id: 'trace-real', conversationId: 'conv-real' }),
        traceRow({ id: 'trace-sim', conversationId: 'conv-sim' }),
        traceRow({ id: 'trace-accept', conversationId: 'conv-accept' }),
      ]);
      prisma.aiSecurityEvent.findMany.mockResolvedValue([
        {
          id: 'sec-1',
          conversationId: null,
          type: 'INJECTION',
          createdAt: new Date('2026-11-20T02:00:00.000Z'),
        },
      ]);

      const business = await (service as any).collectEvents(
        DAY,
        NEXT_DAY,
        'business',
      );
      expect(business.events.map((e: any) => e.sourceId).sort()).toEqual([
        'sec-1',
        'trace-real',
        'trace-sim',
      ]);
      expect(business.excludedEvents).toBe(1);
      expect(business.intentClass).toEqual({
        ragByClass: { knowledge: 2, tool: 0, unknown: 0 },
        zeroByClass: { knowledge: 2, tool: 0, unknown: 0 },
      });
      expect(business.scopeCounts).toMatchObject({
        trafficScope: 'business',
        included: {
          events: 3,
          traces: 2,
          conversations: 2,
          byTraffic: { real: 1, sim: 1, acceptance: 0 },
        },
        excluded: {
          draftsFiltered: 1,
          traces: 1,
          conversations: 1,
          byTraffic: { real: 0, sim: 0, acceptance: 1 },
        },
      });

      const acceptance = await (service as any).collectEvents(
        DAY,
        NEXT_DAY,
        'acceptance',
      );
      expect(acceptance.events.map((e: any) => e.sourceId)).toEqual([
        'trace-accept',
      ]);
      expect(acceptance.excludedEvents).toBe(3);
      expect(acceptance.intentClass).toEqual({
        ragByClass: { knowledge: 1, tool: 0, unknown: 0 },
        zeroByClass: { knowledge: 1, tool: 0, unknown: 0 },
      });
      expect(acceptance.scopeCounts).toMatchObject({
        trafficScope: 'acceptance',
        included: {
          events: 1,
          traces: 1,
          conversations: 1,
          byTraffic: { real: 0, sim: 0, acceptance: 1 },
        },
        excluded: {
          draftsFiltered: 3,
          traces: 2,
          conversations: 2,
          byTraffic: { real: 1, sim: 1, acceptance: 0 },
        },
      });

      const all = await (service as any).collectEvents(DAY, NEXT_DAY, 'all');
      expect(all.events.map((e: any) => e.sourceId).sort()).toEqual([
        'sec-1',
        'trace-accept',
        'trace-real',
        'trace-sim',
      ]);
      expect(all.excludedEvents).toBe(0);
      expect(all.intentClass).toEqual({
        ragByClass: { knowledge: 3, tool: 0, unknown: 0 },
        zeroByClass: { knowledge: 3, tool: 0, unknown: 0 },
      });
      expect(all.scopeCounts).toMatchObject({
        trafficScope: 'all',
        included: {
          events: 4,
          traces: 3,
          conversations: 3,
          byTraffic: { real: 1, sim: 1, acceptance: 1 },
        },
        excluded: {
          draftsFiltered: 0,
          traces: 0,
          conversations: 0,
          byTraffic: { real: 0, sim: 0, acceptance: 0 },
        },
      });
    });

    it('collectMetrics 按范围选择分母：acceptance 只取验收会话，all 不筛选', async () => {
      const { service, prisma } = makeService();
      prisma.aiTrace.count.mockResolvedValue(4);
      prisma.conversation.count.mockResolvedValue(2);
      prisma.aiTrace.groupBy.mockResolvedValue([]);
      const acceptance = {
        conversationIds: new Set(['conv-accept']),
        traces: 0,
        conversations: 0,
      };

      const accRows = await (service as any).collectMetrics(
        DAY,
        NEXT_DAY,
        [],
        acceptance,
        EMPTY_INTENT_CLASS,
        'acceptance',
      );
      expect(prisma.aiTrace.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            conversationId: { in: ['conv-accept'] },
          }),
        }),
      );
      expect(prisma.conversation.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: { in: ['conv-accept'] } }),
        }),
      );
      expect(prisma.aiTrace.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            conversationId: { in: ['conv-accept'] },
          }),
        }),
      );
      expect(
        accRows.find(
          (row: any) =>
            row.metric === 'problem_rate' &&
            row.dimension === 'ALL' &&
            row.dimensionValue === 'ALL',
        ),
      ).toMatchObject({ numerator: 0, denominator: 4 });

      prisma.aiTrace.count.mockClear();
      prisma.conversation.count.mockClear();
      prisma.aiTrace.groupBy.mockClear();
      const allRows = await (service as any).collectMetrics(
        DAY,
        NEXT_DAY,
        [],
        acceptance,
        EMPTY_INTENT_CLASS,
        'all',
      );
      const traceWhere = prisma.aiTrace.count.mock.calls[0][0].where;
      const conversationWhere = prisma.conversation.count.mock.calls[0][0].where;
      const groupWhere = prisma.aiTrace.groupBy.mock.calls[0][0].where;
      expect(traceWhere).not.toHaveProperty('conversationId');
      expect(conversationWhere).not.toHaveProperty('id');
      expect(groupWhere).not.toHaveProperty('conversationId');
      expect(
        allRows.find(
          (row: any) =>
            row.metric === 'problem_rate' &&
            row.dimension === 'ALL' &&
            row.dimensionValue === 'ALL',
        ),
      ).toMatchObject({ numerator: 0, denominator: 4 });
    });

    it('business 分母为 0 时指标仍输出且分母保持 0', async () => {
      const { service, prisma } = makeService();
      prisma.aiTrace.count.mockResolvedValue(0);
      prisma.conversation.count.mockResolvedValue(0);
      prisma.aiTrace.groupBy.mockResolvedValue([]);

      const rows = await (service as any).collectMetrics(
        DAY,
        NEXT_DAY,
        [],
        {
          conversationIds: new Set(['conv-accept']),
          traces: 0,
          conversations: 0,
        },
        EMPTY_INTENT_CLASS,
      );

      const problem = rows.find(
        (row: any) =>
          row.metric === 'problem_rate' &&
          row.dimension === 'ALL' &&
          row.dimensionValue === 'ALL',
      );
      expect(problem).toMatchObject({ numerator: 0, denominator: 0 });
      expect(
        rows.find(
          (row: any) =>
            row.metric === 'zero_hit_rate' &&
            row.dimension === 'INTENT_CLASS' &&
            row.dimensionValue === 'knowledge',
        ),
      ).toMatchObject({ numerator: 0, denominator: 0 });
    });
  });

  describe('范围隔离、幂等与失败保护', () => {
    function emptyCollected(
      scope: 'business' | 'acceptance' | 'all',
      events: any[] = [],
    ) {
      return {
        events,
        acceptance: {
          conversationIds: new Set<string>(),
          traces: 0,
          conversations: 0,
        },
        traffic: { kinds: new Map() },
        intentClass: EMPTY_INTENT_CLASS,
        excludedEvents: 0,
        scopeCounts: {
          trafficScope: scope,
          included: {
            events: events.length,
            traces: 0,
            conversations: 0,
            byTraffic: { real: 0, sim: 0, acceptance: 0 },
          },
          excluded: {
            events: 0,
            draftsFiltered: 0,
            traces: 0,
            conversations: 0,
            byTraffic: { real: 0, sim: 0, acceptance: 0 },
          },
        },
      };
    }

    it('acceptance 范围聚类只查 acceptance 簇并按范围 upsert', async () => {
      const { service, prisma, ai } = makeService();
      prisma.aiProblemEvent.findMany.mockResolvedValue([eventRow()]);
      prisma.aiProblemCluster.upsert.mockResolvedValue({ id: 'cluster-acc' });
      prisma.aiProblemEvent.count.mockResolvedValue(1);
      ai.generateEmbedding.mockResolvedValue(Array(1024).fill(0.01));
      prisma.$queryRawUnsafe.mockResolvedValue([]);

      await (service as any).clusterWindow(DAY, 'acceptance');

      expect(prisma.aiProblemEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { windowStart: DAY, trafficScope: 'acceptance' },
        }),
      );
      expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(
        expect.stringContaining('traffic_scope = $2'),
        expect.stringMatching(/^\[/),
        'acceptance',
      );
      expect(prisma.aiProblemCluster.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            trafficScope_signature: {
              trafficScope: 'acceptance',
              signature: expect.any(String),
            },
          },
          create: expect.objectContaining({ trafficScope: 'acceptance' }),
        }),
      );
    });

    it('acceptance 运行只读写 acceptance 范围数据，不动 business 与告警', async () => {
      const { service, prisma } = makeService();
      prisma.conversation.findMany.mockResolvedValue([
        {
          id: 'conv-accept',
          createdAt: new Date('2026-11-20T01:00:00.000Z'),
          aiMetadata: { trafficSource: 'e2e_acceptance_v1' },
        },
      ]);
      prisma.aiTrace.findMany.mockResolvedValue([
        traceRow({ id: 'trace-accept', conversationId: 'conv-accept' }),
      ]);
      prisma.aiProblemEvent.findMany.mockImplementation(async (args: any) => {
        if (args?.where?.trafficScope === 'acceptance') {
          return [
            {
              id: 'ev-old-acc',
              type: 'ZERO_HIT',
              sourceId: 'old-source',
              conversationId: 'conv-accept',
              clusterId: 'cluster-old-acc',
            },
          ];
        }
        return [];
      });
      prisma.aiProblemEvent.upsert.mockResolvedValue({ id: 'ev-new-acc' });
      prisma.aiProblemCluster.upsert.mockResolvedValue({ id: 'cluster-acc' });
      prisma.aiProblemEvent.count.mockResolvedValue(1);

      await service.runWindow('2026-11-20', 'admin-1', 'acceptance');

      expect(prisma.aiProblemEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { windowStart: DAY, trafficScope: 'acceptance' },
        }),
      );
      expect(prisma.aiProblemEvent.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['ev-old-acc'] } },
      });
      expect(prisma.aiProblemEvent.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            trafficScope_type_sourceId: {
              trafficScope: 'acceptance',
              type: 'ZERO_HIT',
              sourceId: 'trace-accept',
            },
          },
          create: expect.objectContaining({ trafficScope: 'acceptance' }),
        }),
      );
      expect(prisma.aiProblemCluster.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            trafficScope_signature: {
              trafficScope: 'acceptance',
              signature: expect.any(String),
            },
          },
          create: expect.objectContaining({ trafficScope: 'acceptance' }),
        }),
      );
      expect(prisma.aiMetricWindow.deleteMany).toHaveBeenCalledWith({
        where: { windowStart: DAY, windowType: 'DAY', trafficScope: 'acceptance' },
      });
      const metricRows = prisma.aiMetricWindow.createMany.mock.calls[0][0].data;
      expect(metricRows.length).toBeGreaterThan(0);
      expect(
        metricRows.every((row: any) => row.trafficScope === 'acceptance'),
      ).toBe(true);
      expect(prisma.aiAnalysisAlert.upsert).not.toHaveBeenCalled();
      expect(prisma.aiAnalysisAlert.findMany).not.toHaveBeenCalled();
      expect(prisma.aiAnalysisAlert.deleteMany).not.toHaveBeenCalled();
      expect(prisma.aiAnalysisRun.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'COMPLETED',
            metadata: expect.objectContaining({
              trafficScope: 'acceptance',
            }),
          }),
        }),
      );
      const metadata = prisma.aiAnalysisRun.update.mock.calls.find(
        (call: any[]) => call[0]?.data?.status === 'COMPLETED',
      )?.[0]?.data?.metadata;
      expect(metadata).not.toHaveProperty('excludedAcceptance');
    });

    it('同范围重复重跑按窗口+范围替换指标与 upsert 事件，不累加不重复', async () => {
      const { service, prisma } = makeService();
      jest
        .spyOn(service as any, 'collectEvents')
        .mockResolvedValue(emptyCollected('acceptance'));
      jest.spyOn(service as any, 'computeClusterPlan').mockResolvedValue({
        trafficScope: 'acceptance',
        groupCount: 0,
        existingTargets: new Map(),
        signatureClusters: [],
      });
      jest.spyOn(service as any, 'collectMetrics').mockResolvedValue([
        {
          metric: 'problem_rate',
          dimension: 'ALL',
          dimensionValue: 'ALL',
          numerator: 0,
          denominator: 0,
        },
      ]);

      await service.runWindow('2026-11-20', 'admin-1', 'acceptance');
      await service.runWindow('2026-11-20', 'admin-1', 'acceptance');

      expect(prisma.aiMetricWindow.deleteMany).toHaveBeenCalledTimes(2);
      expect(
        prisma.aiMetricWindow.deleteMany.mock.calls.every(
          (call: any[]) => call[0].where.trafficScope === 'acceptance',
        ),
      ).toBe(true);
      expect(prisma.aiMetricWindow.createMany).toHaveBeenCalledTimes(2);
      expect(
        prisma.aiMetricWindow.createMany.mock.calls[0][0].data.every(
          (row: any) => row.trafficScope === 'acceptance',
        ),
      ).toBe(true);
      expect(prisma.aiAnalysisRun.upsert).toHaveBeenCalledTimes(2);
      expect(prisma.aiAnalysisRun.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            jobType_windowStart_trafficScope: {
              jobType: 'EVENT_BUILD',
              windowStart: DAY,
              trafficScope: 'acceptance',
            },
          },
        }),
      );
    });

    it('事务中途失败时回滚并标记 FAILED，上次成功结果不变', async () => {
      const { service, prisma } = makeService();
      jest
        .spyOn(service as any, 'collectEvents')
        .mockResolvedValue(emptyCollected('business'));
      jest.spyOn(service as any, 'computeClusterPlan').mockResolvedValue({
        trafficScope: 'business',
        groupCount: 0,
        existingTargets: new Map(),
        signatureClusters: [],
      });
      jest.spyOn(service as any, 'collectMetrics').mockResolvedValue([
        {
          metric: 'problem_rate',
          dimension: 'ALL',
          dimensionValue: 'ALL',
          numerator: 1,
          denominator: 10,
        },
      ]);
      jest.spyOn(service as any, 'evaluateAlerts').mockResolvedValue(undefined);

      const committed: any[] = [];
      let failCreate = false;
      const makeTx = (staged: any[]) => ({
        aiProblemEvent: {
          findMany: jest.fn(async () => []),
          deleteMany: jest.fn(),
          upsert: jest.fn(),
          updateMany: jest.fn(),
          count: jest.fn(async () => 0),
        },
        aiProblemCluster: {
          upsert: jest.fn(),
          update: jest.fn(),
        },
        aiProblemClusterDay: {
          upsert: jest.fn(),
          deleteMany: jest.fn(),
        },
        aiMetricWindow: {
          deleteMany: jest.fn(async () => {
            const count = staged.length;
            staged.length = 0;
            return { count };
          }),
          createMany: jest.fn(async (args: any) => {
            if (failCreate) throw new Error('db write failed');
            staged.push(...args.data);
            return { count: args.data.length };
          }),
        },
        aiAnalysisAlert: {
          upsert: jest.fn(),
          findMany: jest.fn(async () => []),
          deleteMany: jest.fn(),
        },
      });
      prisma.$transaction.mockImplementation(async (callback: any) => {
        const staged = committed.map((row) => ({ ...row }));
        await callback(makeTx(staged));
        committed.length = 0;
        committed.push(...staged);
      });

      await service.runWindow('2026-11-20', 'admin-1', 'business');
      expect(committed).toHaveLength(1);
      expect(committed[0]).toMatchObject({ metric: 'problem_rate' });
      const previous = committed.map((row) => ({ ...row }));

      failCreate = true;
      await expect(
        service.runWindow('2026-11-20', 'admin-1', 'business'),
      ).rejects.toThrow('db write failed');

      expect(committed).toEqual(previous);
      expect(prisma.aiAnalysisRun.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'FAILED',
            error: 'db write failed',
          }),
        }),
      );
    });

    it('指定范围失败时只把该范围 run 记为 FAILED，不写其他范围数据', async () => {
      const { service, prisma } = makeService();
      jest
        .spyOn(service as any, 'collectEvents')
        .mockRejectedValue(new Error('collection failed'));

      await expect(
        service.runWindow('2026-11-20', 'admin-1', 'acceptance'),
      ).rejects.toThrow('collection failed');

      expect(prisma.aiAnalysisRun.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            jobType_windowStart_trafficScope: {
              jobType: 'EVENT_BUILD',
              windowStart: DAY,
              trafficScope: 'acceptance',
            },
          },
        }),
      );
      expect(prisma.aiAnalysisRun.update).toHaveBeenCalledWith({
        where: { id: 'run-1' },
        data: expect.objectContaining({
          status: 'FAILED',
          error: 'collection failed',
        }),
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.aiProblemEvent.deleteMany).not.toHaveBeenCalled();
      expect(prisma.aiMetricWindow.deleteMany).not.toHaveBeenCalled();
      expect(prisma.aiAnalysisAlert.deleteMany).not.toHaveBeenCalled();
    });

    it.each(['acceptance', 'all'] as const)(
      '%s 运行不写告警也不清理告警',
      async (scope) => {
        const { service, prisma } = makeService();
        jest
          .spyOn(service as any, 'collectEvents')
          .mockResolvedValue(emptyCollected(scope));
        jest.spyOn(service as any, 'computeClusterPlan').mockResolvedValue({
          trafficScope: scope,
          groupCount: 0,
          existingTargets: new Map(),
          signatureClusters: [],
        });
        jest.spyOn(service as any, 'collectMetrics').mockResolvedValue([
          {
            metric: 'problem_rate',
            dimension: 'ALL',
            dimensionValue: 'ALL',
            numerator: 8,
            denominator: 10,
          },
        ]);
        const alertsSpy = jest.spyOn(service as any, 'evaluateAlerts');

        await service.runWindow('2026-11-20', 'admin-1', scope);

        expect(alertsSpy).not.toHaveBeenCalled();
        expect(prisma.aiAnalysisAlert.upsert).not.toHaveBeenCalled();
        expect(prisma.aiAnalysisAlert.findMany).not.toHaveBeenCalled();
        expect(prisma.aiAnalysisAlert.deleteMany).not.toHaveBeenCalled();
      },
    );
  });

  describe('列表接口按范围过滤与返回', () => {
    it('listRuns 默认只查 business，指定范围按范围过滤', async () => {
      const { service, prisma } = makeService();

      await service.listRuns(20);
      await service.listRuns(10, 'acceptance');

      expect(prisma.aiAnalysisRun.findMany).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ where: { trafficScope: 'business' } }),
      );
      expect(prisma.aiAnalysisRun.findMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: { trafficScope: 'acceptance' },
          take: 10,
        }),
      );
    });

    it('listMetrics 按范围查指标与 run，非业务 excluded=null 并透出 scopeCounts', async () => {
      const { service, prisma } = makeService();
      prisma.aiMetricWindow.findMany.mockResolvedValue([
        { metric: 'problem_rate' },
      ]);
      const scopeCounts = {
        trafficScope: 'acceptance',
        included: {
          events: 2,
          traces: 1,
          conversations: 1,
          byTraffic: { real: 0, sim: 0, acceptance: 1 },
        },
        excluded: {
          events: 0,
          draftsFiltered: 0,
          traces: 0,
          conversations: 0,
          byTraffic: { real: 0, sim: 0, acceptance: 0 },
        },
      };
      prisma.aiAnalysisRun.findUnique.mockResolvedValue({
        metadata: { scopeCounts },
      });

      const res = await service.listMetrics('2026-11-20', 'acceptance');

      expect(prisma.aiMetricWindow.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            windowStart: DAY,
            trafficScope: 'acceptance',
          }),
        }),
      );
      expect(prisma.aiAnalysisRun.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            jobType_windowStart_trafficScope: {
              jobType: 'EVENT_BUILD',
              windowStart: DAY,
              trafficScope: 'acceptance',
            },
          },
        }),
      );
      expect(res).toMatchObject({
        trafficScope: 'acceptance',
        excluded: null,
        scopeCounts,
      });
    });

    it('listMetrics 无窗口时返回当前范围空结构', async () => {
      const { service, prisma } = makeService();
      prisma.aiAnalysisRun.findFirst.mockResolvedValue(null);

      const res = await service.listMetrics(undefined, 'all');

      expect(prisma.aiAnalysisRun.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'COMPLETED',
            trafficScope: 'all',
          }),
        }),
      );
      expect(res).toEqual({
        windowStart: null,
        trafficScope: 'all',
        metrics: [],
        excluded: null,
        scopeCounts: null,
      });
    });

    it('listEvents 默认按 business 过滤并返回 trafficScope', async () => {
      const { service, prisma } = makeService();
      prisma.aiProblemEvent.findMany.mockResolvedValue([]);

      const business = await service.listEvents({ date: '2026-11-20' });
      expect(business.trafficScope).toBe('business');
      expect(prisma.aiProblemEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { windowStart: DAY, trafficScope: 'business' },
        }),
      );

      const all = await service.listEvents({
        date: '2026-11-20',
        trafficScope: 'all',
      });
      expect(all.trafficScope).toBe('all');
      expect(prisma.aiProblemEvent.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { windowStart: DAY, trafficScope: 'all' },
        }),
      );
      expect(prisma.aiProblemEvent.count).toHaveBeenLastCalledWith({
        where: { windowStart: DAY, trafficScope: 'all' },
      });
    });

    it('latestWindow 按范围选择最近完成窗口', async () => {
      const { service, prisma } = makeService();
      prisma.aiAnalysisRun.findFirst.mockResolvedValue({ windowStart: DAY });

      await service.listEvents({ trafficScope: 'all' });

      expect(prisma.aiAnalysisRun.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: 'COMPLETED', trafficScope: 'all' },
        }),
      );
    });

    it('listClusters 按范围过滤并返回 trafficScope', async () => {
      const { service, prisma } = makeService();

      const res = await service.listClusters({
        trafficScope: 'acceptance',
        status: 'NEW',
      });

      expect(prisma.aiProblemCluster.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            trafficScope: 'acceptance',
            status: 'NEW',
            count: { gt: 0 },
          },
        }),
      );
      expect(prisma.aiProblemCluster.count).toHaveBeenCalledWith({
        where: {
          trafficScope: 'acceptance',
          status: 'NEW',
          count: { gt: 0 },
        },
      });
      expect(res.trafficScope).toBe('acceptance');
    });
  });
});
