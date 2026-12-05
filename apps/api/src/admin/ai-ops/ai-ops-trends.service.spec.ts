import { AiOpsTrendsService } from './ai-ops-trends.service';

function createPrismaMock() {
  return {
    aiOpsMetricDaily: { findMany: jest.fn() },
  };
}

type PrismaMock = ReturnType<typeof createPrismaMock>;

function row(overrides: Record<string, unknown>) {
  return {
    id: 'x',
    day: new Date('2026-12-01T00:00:00.000Z'),
    metric: 'session_volume',
    dimension: 'ALL',
    dimensionValue: 'ALL',
    numerator: 10,
    denominator: 1,
    value: 10,
    sampleSize: 10,
    meta: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('AiOpsTrendsService', () => {
  let prisma: PrismaMock;
  let service: AiOpsTrendsService;

  beforeEach(() => {
    prisma = createPrismaMock();
    service = new AiOpsTrendsService(prisma as never);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('空表返回空序列与 daysWithData = 0', async () => {
    prisma.aiOpsMetricDaily.findMany.mockResolvedValue([]);

    const result = await service.getTrends(30);

    expect(result).toMatchObject({
      days: 30,
      timezone: 'UTC',
      daysWithData: 0,
      series: [],
      diagnostics: [],
    });
    expect(typeof result.generatedAt).toBe('string');
  });

  it('只查询完整 UTC 日窗口（不含今天）', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-02T16:00:00.000Z'));
    prisma.aiOpsMetricDaily.findMany.mockResolvedValue([]);

    await service.getTrends(3);

    expect(prisma.aiOpsMetricDaily.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          day: {
            gte: new Date('2026-11-29T00:00:00.000Z'),
            lte: new Date('2026-12-01T23:59:59.999Z'),
          },
        },
      }),
    );
  });

  it('days 被 clamp 到 1..90', async () => {
    prisma.aiOpsMetricDaily.findMany.mockResolvedValue([]);

    expect((await service.getTrends(0)).days).toBe(1);
    expect((await service.getTrends(999)).days).toBe(90);
    expect((await service.getTrends(undefined)).days).toBe(30);
  });

  it('缺失日不补点，序列只含已存在的快照日且按日期升序', async () => {
    prisma.aiOpsMetricDaily.findMany.mockResolvedValue([
      row({ day: new Date('2026-12-01T00:00:00.000Z'), value: 10 }),
      row({ day: new Date('2026-11-29T00:00:00.000Z'), value: 8 }),
      // 2026-11-30 缺失，不得补 0
    ]);

    const result = await service.getTrends(7);
    const volume = result.series.find((s) => s.key === 'session_volume');

    expect(volume?.points.map((p) => p.date)).toEqual([
      '2026-11-29',
      '2026-12-01',
    ]);
    expect(volume?.points.map((p) => p.value)).toEqual([8, 10]);
    expect(result.daysWithData).toBe(2);
  });

  it('分母为 0 的点保留 null，不转成 0', async () => {
    prisma.aiOpsMetricDaily.findMany.mockResolvedValue([
      row({
        metric: 'handoff_rate',
        numerator: 0,
        denominator: 0,
        value: null,
        sampleSize: 0,
      }),
    ]);

    const result = await service.getTrends(7);
    const handoff = result.series.find((s) => s.key === 'handoff_rate');

    expect(handoff?.points[0]).toMatchObject({
      value: null,
      numerator: 0,
      denominator: 0,
      sampleSize: 0,
    });
    expect(handoff?.points[0].value).not.toBe(0);
  });

  it('诊断行与未知指标不进入业务序列，但诊断行单独返回', async () => {
    prisma.aiOpsMetricDaily.findMany.mockResolvedValue([
      row({ metric: 'session_volume', value: 3 }),
      row({
        metric: 'acceptance_excluded_conversations',
        dimension: 'source',
        dimensionValue: 'acceptance',
        numerator: 2,
        denominator: 1,
        value: 2,
        sampleSize: 2,
        meta: { kind: 'diagnostic', reason: 'acceptance in day' },
      }),
      row({ metric: 'legacy_unknown_metric', value: 9 }),
    ]);

    const result = await service.getTrends(7);

    expect(result.series.map((s) => s.key)).toEqual(['session_volume']);
    expect(result.daysWithData).toBe(1);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        metric: 'acceptance_excluded_conversations',
        value: 2,
        meta: { kind: 'diagnostic', reason: 'acceptance in day' },
      }),
    ]);
  });

  it('意图序列带可读标签，响应不含会话正文/用户字段', async () => {
    prisma.aiOpsMetricDaily.findMany.mockResolvedValue([
      row({
        metric: 'intent_order',
        dimension: 'intent',
        dimensionValue: 'order',
        numerator: 30,
        denominator: 40,
        value: 0.75,
        sampleSize: 40,
      }),
    ]);

    const result = await service.getTrends(7);
    const intent = result.series.find((s) => s.key === 'intent_order');

    expect(intent).toMatchObject({
      label: '意图：order',
      unit: 'ratio',
      dimension: 'intent',
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('"input"');
    expect(serialized).not.toContain('"output"');
    expect(serialized).not.toContain('userId');
  });
});
