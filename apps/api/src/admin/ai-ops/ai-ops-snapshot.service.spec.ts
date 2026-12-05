import { BadRequestException } from '@nestjs/common';
import { AiOpsSnapshotService } from './ai-ops-snapshot.service';

/**
 * 快照服务的边界是 Prisma，因此这里 mock Prisma，验证「查询条件」与
 * 「落库行」两件事：
 * - 每个指标是否用了正确的分子/分母口径；
 * - 分母为 0 是否写 null 而不是 0；
 * - 业务分母是否保留 sim、只排除 acceptance；
 * - acceptance 是否按会话归属从动作/反馈/延迟/意图中隔离；
 * - 动作是否只统计终态；
 * - 同一天重算是否在事务内先删后写。
 */
function createPrismaMock() {
  const prisma = {
    conversation: { count: jest.fn(), findMany: jest.fn() },
    aiActionRequest: { count: jest.fn() },
    aiAnswerFeedback: { groupBy: jest.fn(), count: jest.fn() },
    supportSlaSnapshot: { aggregate: jest.fn(), count: jest.fn() },
    aiUsageDaily: { aggregate: jest.fn() },
    aiTrace: { groupBy: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    aiOpsMetricDaily: { deleteMany: jest.fn(), createMany: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  return prisma;
}

type PrismaMock = ReturnType<typeof createPrismaMock>;

function primeDefaults(prisma: PrismaMock) {
  // 默认没有 acceptance 会话，隔离逻辑不额外发查询。
  prisma.conversation.findMany.mockResolvedValue([]);
  prisma.aiTrace.findMany.mockResolvedValue([]);

  // 顺序与 service 的 Promise.all 参数顺序一致。
  prisma.conversation.count
    .mockResolvedValueOnce(10) // session_volume（real+sim）
    .mockResolvedValueOnce(2) // session_volume_sim
    .mockResolvedValueOnce(3) // handoff 分子
    .mockResolvedValueOnce(12); // handoff 分母

  prisma.aiActionRequest.count
    .mockResolvedValueOnce(4) // EXECUTED（分子）
    .mockResolvedValueOnce(5); // 终态总数（分母）

  prisma.aiAnswerFeedback.groupBy.mockResolvedValue([
    { failureKind: 'MODEL_ERROR', _count: { id: 1 } },
    { failureKind: 'SERVICE_ERROR', _count: { id: 2 } },
    // UNEXPECTED_TRANSFER 缺失 → 0
  ]);
  prisma.aiAnswerFeedback.count.mockResolvedValue(6);

  prisma.supportSlaSnapshot.aggregate.mockResolvedValue({
    _max: { waiting: 7, longestWait: 300 },
    _count: { _all: 10 },
  });
  prisma.supportSlaSnapshot.count.mockResolvedValue(2);

  prisma.aiUsageDaily.aggregate.mockResolvedValue({
    _sum: { totalTokens: 1000, requests: 50 },
  });

  prisma.$queryRaw.mockResolvedValue([
    { p50: 1200, p95: 3000, sample: BigInt(40) },
  ]);

  prisma.aiTrace.groupBy.mockResolvedValue([
    { intent: 'order', _count: { id: 30 } },
    { intent: 'refund', _count: { id: 10 } },
  ]);

  prisma.aiOpsMetricDaily.deleteMany.mockResolvedValue({ count: 19 });
  prisma.aiOpsMetricDaily.createMany.mockResolvedValue({ count: 19 });
  prisma.$transaction.mockImplementation(async (ops: unknown[]) =>
    Promise.all(ops),
  );
}

function rowsOf(prisma: PrismaMock): Array<Record<string, unknown>> {
  const call = prisma.aiOpsMetricDaily.createMany.mock.calls[0]?.[0] as
    | { data: Array<Record<string, unknown>> }
    | undefined;
  return call?.data ?? [];
}

function row(rows: Array<Record<string, unknown>>, metric: string) {
  return rows.find((r) => r.metric === metric);
}

describe('AiOpsSnapshotService', () => {
  let prisma: PrismaMock;
  let service: AiOpsSnapshotService;

  beforeEach(() => {
    prisma = createPrismaMock();
    primeDefaults(prisma);
    service = new AiOpsSnapshotService(prisma as never);
  });

  describe('snapshotDay', () => {
    it('按 UTC 日组装完整运营指标集', async () => {
      const result = await service.snapshotDay('2026-11-30');
      const rows = rowsOf(prisma);

      expect(result.day).toBe('2026-11-30');
      expect(rows).toHaveLength(19);

      expect(row(rows, 'session_volume')).toMatchObject({
        day: new Date('2026-11-30T00:00:00.000Z'),
        dimension: 'ALL',
        dimensionValue: 'ALL',
        numerator: 10,
        denominator: 1,
        value: 10,
        sampleSize: 10,
      });
      expect(row(rows, 'session_volume_sim')).toMatchObject({
        numerator: 2,
        denominator: 1,
        value: 2,
      });
      expect(row(rows, 'handoff_rate')).toMatchObject({
        numerator: 3,
        denominator: 12,
        value: 0.25,
        sampleSize: 12,
      });
      expect(row(rows, 'action_success_rate')).toMatchObject({
        numerator: 4,
        denominator: 5,
        value: 0.8,
        sampleSize: 5,
      });
      expect(row(rows, 'feedback_model_error')).toMatchObject({
        numerator: 1,
        value: 1,
      });
      expect(row(rows, 'feedback_service_error')).toMatchObject({
        numerator: 2,
        value: 2,
      });
      expect(row(rows, 'feedback_unexpected_transfer')).toMatchObject({
        numerator: 0,
        value: 0,
      });
      expect(row(rows, 'feedback_pending')).toMatchObject({
        numerator: 6,
        value: 6,
      });
      expect(row(rows, 'sla_waiting_peak')).toMatchObject({
        value: 7,
        sampleSize: 10,
      });
      expect(row(rows, 'sla_breached_ratio')).toMatchObject({
        numerator: 2,
        denominator: 10,
        value: 0.2,
      });
      expect(row(rows, 'sla_longest_wait')).toMatchObject({ value: 300 });
      expect(row(rows, 'token_total')).toMatchObject({
        numerator: 1000,
        value: 1000,
        sampleSize: 50,
      });
      expect(row(rows, 'request_count')).toMatchObject({
        numerator: 50,
        value: 50,
      });
      expect(row(rows, 'latency_p50')).toMatchObject({
        value: 1200,
        sampleSize: 40,
      });
      expect(row(rows, 'latency_p95')).toMatchObject({
        value: 3000,
        sampleSize: 40,
      });
      expect(row(rows, 'intent_order')).toMatchObject({
        dimension: 'intent',
        dimensionValue: 'order',
        numerator: 30,
        denominator: 40,
        value: 0.75,
        sampleSize: 40,
      });
      expect(row(rows, 'intent_refund')).toMatchObject({
        numerator: 10,
        denominator: 40,
        value: 0.25,
      });
      expect(row(rows, 'sla_breached_ratio')).toMatchObject({
        meta: {
          isolation: 'unavailable',
          reason: 'acceptance-not-attributable',
        },
      });
      expect(row(rows, 'request_count')).toMatchObject({
        meta: { isolation: 'unavailable' },
      });
      expect(row(rows, 'acceptance_excluded_conversations')).toMatchObject({
        dimension: 'source',
        dimensionValue: 'acceptance',
        numerator: 0,
        value: 0,
        meta: { kind: 'diagnostic' },
      });
      expect(row(rows, 'acceptance_excluded_events')).toMatchObject({
        numerator: 0,
        meta: { kind: 'diagnostic' },
      });
    });

    it('分母为 0 时 value 写 null，而不是 0', async () => {
      prisma.conversation.count
        .mockReset()
        .mockResolvedValueOnce(10)
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(0) // 分子也是 0
        .mockResolvedValueOnce(0); // 分母 0

      await service.snapshotDay('2026-11-30');
      const handoff = row(rowsOf(prisma), 'handoff_rate');

      expect(handoff).toMatchObject({
        numerator: 0,
        denominator: 0,
        value: null,
        sampleSize: 0,
      });
      expect(handoff?.value).not.toBe(0);
    });

    it('业务分母排除验收流量、模拟流量计入业务', async () => {
      await service.snapshotDay('2026-11-30');

      const calls = prisma.conversation.count.mock.calls;
      // 1. 会话量：业务口径 = real+sim，只排除 acceptance（OR 同时覆盖 NULL 元数据）
      expect(calls[0][0].where).toMatchObject({
        createdAt: expect.any(Object),
        OR: [
          { aiMetadata: { equals: expect.anything() } },
          {
            NOT: {
              aiMetadata: {
                path: ['trafficSource'],
                equals: 'e2e_acceptance_v1',
              },
            },
          },
        ],
      });
      // 2. 模拟会话量：只匹配模拟
      expect(calls[1][0].where).toMatchObject({
        aiMetadata: {
          path: ['trafficSource'],
          equals: 'simulation_support_v1',
        },
      });
      // 3/4. 转人工分子与分母同样按业务口径（排除 acceptance、保留 sim）
      const numeratorWhere = calls[2][0].where as {
        OR: Array<Record<string, unknown>>;
      };
      expect(numeratorWhere.OR.find((clause) => 'NOT' in clause)).toMatchObject(
        {
          NOT: {
            aiMetadata: {
              path: ['trafficSource'],
              equals: 'e2e_acceptance_v1',
            },
          },
        },
      );
      expect(calls[2][0].where).toMatchObject({
        transferredAt: expect.any(Object),
      });
      expect(calls[3][0].where).toMatchObject({
        AND: expect.any(Array),
      });
    });

    it('按会话归属排除 acceptance，并写诊断行', async () => {
      prisma.conversation.findMany
        .mockReset()
        .mockResolvedValueOnce([{ id: 'conv-acc-1' }]) // 当日创建的 acceptance
        .mockResolvedValueOnce([{ id: 'conv-acc-2' }]); // 当日有 trace 的 acceptance
      prisma.aiTrace.findMany
        .mockReset()
        .mockResolvedValueOnce([{ conversationId: 'conv-acc-2' }]);

      prisma.aiActionRequest.count
        .mockReset()
        .mockResolvedValueOnce(1) // 被排除的 acceptance 动作
        .mockResolvedValueOnce(4)
        .mockResolvedValueOnce(5);
      prisma.aiAnswerFeedback.count
        .mockReset()
        .mockResolvedValueOnce(1) // 被排除的 acceptance 反馈
        .mockResolvedValueOnce(6);
      prisma.aiTrace.count.mockResolvedValueOnce(2); // 被排除的 acceptance trace

      await service.snapshotDay('2026-11-30');
      const rows = rowsOf(prisma);

      // 动作排除：分子/分母都带 conversationId notIn
      expect(prisma.aiActionRequest.count.mock.calls[1][0].where).toMatchObject(
        {
          status: 'EXECUTED',
          conversationId: { notIn: ['conv-acc-1', 'conv-acc-2'] },
        },
      );
      // 反馈排除
      expect(
        prisma.aiAnswerFeedback.groupBy.mock.calls[0][0].where,
      ).toMatchObject({
        conversationId: { notIn: ['conv-acc-1', 'conv-acc-2'] },
      });
      // 意图按 trace 的会话归属排除
      expect(prisma.aiTrace.groupBy.mock.calls[0][0].where).toMatchObject({
        conversationId: { notIn: ['conv-acc-1', 'conv-acc-2'] },
      });
      // 延迟原始 SQL 追加 NOT IN
      const latencySql = prisma.$queryRaw.mock.calls[0]
        .map((part: unknown) =>
          typeof part === 'string' ? part : JSON.stringify(part),
        )
        .join(' ');
      expect(latencySql).toContain('NOT IN');

      expect(row(rows, 'acceptance_excluded_conversations')).toMatchObject({
        dimension: 'source',
        dimensionValue: 'acceptance',
        numerator: 2,
        value: 2,
        meta: { kind: 'diagnostic' },
      });
      expect(row(rows, 'acceptance_excluded_events')).toMatchObject({
        numerator: 4, // 1 动作 + 1 反馈 + 2 trace
        value: 4,
        meta: { kind: 'diagnostic' },
      });
    });

    it('只有 acceptance 的日期，可归属指标为空值、诊断行可读', async () => {
      prisma.conversation.findMany
        .mockReset()
        .mockResolvedValueOnce([{ id: 'conv-acc-1' }]);
      prisma.aiTrace.findMany.mockReset().mockResolvedValueOnce([]);

      prisma.conversation.count
        .mockReset()
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);
      prisma.aiActionRequest.count
        .mockReset()
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);
      prisma.aiAnswerFeedback.groupBy.mockResolvedValue([]);
      prisma.aiAnswerFeedback.count
        .mockReset()
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);
      prisma.aiTrace.count.mockResolvedValueOnce(0);
      prisma.supportSlaSnapshot.aggregate.mockResolvedValue({
        _max: { waiting: null, longestWait: null },
        _count: { _all: 0 },
      });
      prisma.supportSlaSnapshot.count.mockResolvedValue(0);
      prisma.aiUsageDaily.aggregate.mockResolvedValue({
        _sum: { totalTokens: null, requests: null },
      });
      prisma.$queryRaw.mockResolvedValue([
        { p50: null, p95: null, sample: BigInt(0) },
      ]);
      prisma.aiTrace.groupBy.mockResolvedValue([]);

      await service.snapshotDay('2026-11-30');
      const rows = rowsOf(prisma);

      expect(row(rows, 'handoff_rate')).toMatchObject({
        numerator: 0,
        denominator: 0,
        value: null,
      });
      expect(row(rows, 'action_success_rate')).toMatchObject({
        numerator: 0,
        denominator: 0,
        value: null,
      });
      expect(row(rows, 'latency_p50')).toMatchObject({
        value: null,
        sampleSize: 0,
      });
      expect(rows.some((r) => String(r.metric).startsWith('intent_'))).toBe(
        false,
      );
      expect(row(rows, 'acceptance_excluded_conversations')).toMatchObject({
        numerator: 1,
        meta: { kind: 'diagnostic' },
      });
    });

    it('动作成功率只统计终态，CONFIRM_CREATED/CONFIRMED 不入分母', async () => {
      await service.snapshotDay('2026-11-30');

      expect(prisma.aiActionRequest.count).toHaveBeenNthCalledWith(1, {
        where: {
          status: 'EXECUTED',
          executedAt: expect.any(Object),
        },
      });

      const terminalWhere = prisma.aiActionRequest.count.mock.calls[1][0]
        .where as {
        OR: Array<{ status: string | { in: string[] }; updatedAt?: unknown }>;
      };
      const statuses = terminalWhere.OR.flatMap((clause) =>
        typeof clause.status === 'string' ? [clause.status] : clause.status.in,
      );

      expect(statuses).toEqual(
        expect.arrayContaining([
          'EXECUTED',
          'EXPIRED',
          'CANCELLED',
          'FAILED',
          'TRANSFERRED',
        ]),
      );
      expect(statuses).not.toContain('CONFIRM_CREATED');
      expect(statuses).not.toContain('CONFIRMED');
      expect(statuses).not.toContain('REQUESTED');
    });

    it('事务失败时向上抛出，由调度层记录并保留原数据', async () => {
      prisma.aiOpsMetricDaily.createMany.mockRejectedValueOnce(
        new Error('deadlock'),
      );

      await expect(service.snapshotDay('2026-11-30')).rejects.toThrow(
        'deadlock',
      );
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('同一天重算在事务内先删后写（幂等）', async () => {
      await service.snapshotDay('2026-11-30');

      expect(prisma.aiOpsMetricDaily.deleteMany).toHaveBeenCalledWith({
        where: { day: new Date('2026-11-30T00:00:00.000Z') },
      });
      expect(prisma.aiOpsMetricDaily.createMany).toHaveBeenCalledWith({
        data: expect.arrayContaining([
          expect.objectContaining({ metric: 'session_volume' }),
        ]),
      });

      const order = (fn: { mock: { invocationCallOrder: number[] } }) =>
        fn.mock.invocationCallOrder[0];
      expect(order(prisma.aiOpsMetricDaily.deleteMany)).toBeLessThan(
        order(prisma.aiOpsMetricDaily.createMany),
      );
      expect(order(prisma.aiOpsMetricDaily.createMany)).toBeLessThan(
        order(prisma.$transaction),
      );
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('拒绝非法日期格式', async () => {
      await expect(service.snapshotDay('2026-11-30x')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.conversation.count).not.toHaveBeenCalled();
    });

    it('拒绝尚未结束的 UTC 日（今日与未来不进入快照）', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-03T03:00:00.000Z'));
      try {
        await expect(service.snapshotDay('2026-12-03')).rejects.toBeInstanceOf(
          BadRequestException,
        );
        await expect(service.snapshotDay('2999-01-01')).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(prisma.conversation.count).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('snapshotRecentDays', () => {
    it('默认重算最近 3 个完整 UTC 日', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-03T03:00:00.000Z'));
      const spy = jest
        .spyOn(service, 'snapshotDay')
        .mockResolvedValue({ day: 'x', rows: 0 });

      try {
        await service.snapshotRecentDays();
        expect(spy.mock.calls.map((call) => call[0])).toEqual([
          '2026-12-02',
          '2026-12-01',
          '2026-11-30',
        ]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('单日失败只记录，不阻断后续日期', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-03T03:00:00.000Z'));
      const spy = jest
        .spyOn(service, 'snapshotDay')
        .mockRejectedValueOnce(new Error('db down'))
        .mockResolvedValue({ day: 'x', rows: 1 });

      try {
        const results = await service.snapshotRecentDays(3);
        expect(spy).toHaveBeenCalledTimes(3);
        expect(results).toHaveLength(3);
        expect(results[0]).toMatchObject({ ok: false });
        expect(results[1]).toMatchObject({ ok: true });
        expect(results[2]).toMatchObject({ ok: true });
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
