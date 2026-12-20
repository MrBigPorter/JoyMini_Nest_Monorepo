import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { AiFeedbackService } from './ai-feedback.service';

function createService() {
  const prisma: any = {
    aiScore: { create: jest.fn().mockResolvedValue({ id: 'score-1' }) },
    aiAnswerFeedback: {
      create: jest.fn().mockResolvedValue({ id: 'fb-1' }),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue({
        id: 'fb-1',
        conversationId: 'c1',
        messageId: 'ai-1',
        traceId: null,
        verdict: null,
        failureKind: null,
        resolution: null,
        reviewStatus: 'PENDING',
        ownerAdminId: null,
        claimedBy: null,
        claimedAt: null,
        note: null,
        version: 0,
      }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn().mockResolvedValue({
        id: 'fb-1',
        conversationId: 'c1',
        messageId: 'ai-1',
        traceId: null,
        verdict: null,
        failureKind: null,
        resolution: null,
        note: null,
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    aiTrace: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    aiEvalDataset: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'ds-1', name: '售后退款回归集' }),
    },
    aiEvalCase: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'case-1', datasetId: 'ds-1' }),
    },
    conversation: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    chatMessage: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(),
  };
  // 交互式事务：测试里 tx 就是同一个 mock，断言仍落在 prisma 上。
  prisma.$transaction.mockImplementation(async (arg: any) =>
    typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
  );
  const auditLog = { record: jest.fn().mockResolvedValue(undefined) };
  return {
    prisma,
    auditLog,
    service: new AiFeedbackService(prisma as any, auditLog as any),
  };
}

/** 统计所有 Prisma mock 方法被调用的总次数（含 $transaction/$queryRaw）。 */
function prismaCallCount(prisma: any): number {
  let total = 0;
  for (const value of Object.values(prisma)) {
    if (typeof value === 'function') {
      total += (value as jest.Mock).mock?.calls.length ?? 0;
      continue;
    }
    if (value && typeof value === 'object') {
      for (const inner of Object.values(value as Record<string, unknown>)) {
        if (typeof inner === 'function') {
          total += (inner as jest.Mock).mock?.calls.length ?? 0;
        }
      }
    }
  }
  return total;
}

describe('AiFeedbackService（ai-quality-loop 4.x）', () => {
  it('显式反馈：verdict=correct 时不写 errorType', async () => {
    const { service, prisma } = createService();

    await service.recordExplicit({
      conversationId: 'c1',
      verdict: 'correct',
      errorType: 'irrelevant',
      adminId: 'admin-1',
    });

    expect(prisma.aiAnswerFeedback.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          conversationId: 'c1',
          source: 'explicit',
          verdict: 'correct',
          errorType: null,
          adminId: 'admin-1',
        }),
      }),
    );
  });

  it('显式反馈：incorrect 保留错误类型', async () => {
    const { service, prisma } = createService();

    await service.recordExplicit({
      conversationId: 'c1',
      verdict: 'incorrect',
      errorType: 'outdated',
    });

    expect(prisma.aiAnswerFeedback.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ errorType: 'outdated' }),
      }),
    );
  });

  it('隐式反馈：10 分钟窗口内同 signal 去重', async () => {
    const { service, prisma } = createService();
    prisma.aiAnswerFeedback.findFirst.mockResolvedValue({ id: 'existing' });

    await service.recordImplicit({
      conversationId: 'c1',
      signal: 'transferred',
    });

    expect(prisma.aiAnswerFeedback.create).not.toHaveBeenCalled();
  });

  it('隐式反馈：无重复时写入 source=implicit', async () => {
    const { service, prisma } = createService();

    await service.recordImplicit({
      conversationId: 'c1',
      signal: 'transferred',
      metadata: { reason: 'explicit_request' },
    });

    expect(prisma.aiAnswerFeedback.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          source: 'implicit',
          signal: 'transferred',
        }),
      }),
    );
  });

  it('重复追问：相似度高时写入 repeated_question', async () => {
    const { service, prisma } = createService();
    prisma.chatMessage.findMany.mockResolvedValue([
      { id: 'm-prev', content: '我的订单到哪了' },
    ]);

    await service.recordRepeatedQuestionIfAny(
      'c1',
      'u1',
      'm-current',
      '我的订单到哪里了',
    );

    expect(prisma.aiAnswerFeedback.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ signal: 'repeated_question' }),
      }),
    );
  });

  it('重复追问：正常换话题不写信号', async () => {
    const { service, prisma } = createService();
    prisma.chatMessage.findMany.mockResolvedValue([
      { id: 'm-prev', content: '我的订单到哪了' },
    ]);

    await service.recordRepeatedQuestionIfAny(
      'c1',
      'u1',
      'm-current',
      '帮我查一下优惠券',
    );

    expect(prisma.aiAnswerFeedback.create).not.toHaveBeenCalled();
  });

  it('列表：显式反馈回查用户问题与被评价的 AI 回答', async () => {
    const { service, prisma } = createService();
    prisma.aiAnswerFeedback.findMany.mockResolvedValue([
      {
        id: 'fb-1',
        conversationId: 'c1',
        messageId: 'ai-1',
        input: '我的钱包余额是多少？',
        source: 'explicit',
        createdAt: new Date('2026-11-20T12:00:00Z'),
      },
    ]);
    prisma.$queryRawUnsafe.mockResolvedValue([
      {
        feedbackId: 'fb-1',
        linkedContent: '你的余额是 ₱0.00',
        linkedSource: 'ai',
        linkedSeqId: 2,
        explicitUserContent: null,
        implicitUserContent: null,
        implicitAiContent: null,
      },
    ]);

    const result = await service.list({ page: 1, pageSize: 20 });

    expect(result.list[0]).toEqual(
      expect.objectContaining({
        input: '我的钱包余额是多少？',
        answer: '你的余额是 ₱0.00',
      }),
    );
  });

  it('列表：隐式反馈补最近一条用户问题和 AI 回答', async () => {
    const { service, prisma } = createService();
    prisma.aiAnswerFeedback.findMany.mockResolvedValue([
      {
        id: 'fb-2',
        conversationId: 'c1',
        messageId: null,
        input: null,
        source: 'implicit',
        createdAt: new Date('2026-11-20T12:00:00Z'),
      },
    ]);
    prisma.$queryRawUnsafe.mockResolvedValue([
      {
        feedbackId: 'fb-2',
        linkedContent: null,
        linkedSource: null,
        linkedSeqId: null,
        explicitUserContent: null,
        implicitUserContent: '帮我查订单',
        implicitAiContent: '你还没有订单',
      },
    ]);

    const result = await service.list({ page: 1, pageSize: 20 });

    expect(result.list[0]).toEqual(
      expect.objectContaining({
        input: '帮我查订单',
        answer: '你还没有订单',
      }),
    );
  });

  it('列表：会话没有 transferReason 时用反馈 metadata.reason 兜底', async () => {
    const { service, prisma } = createService();
    prisma.aiAnswerFeedback.findMany.mockResolvedValue([
      {
        id: 'fb-3',
        conversationId: 'c1',
        messageId: null,
        input: null,
        source: 'implicit',
        signal: 'transferred',
        metadata: { reason: 'ai_error', mode: 'offline' },
        createdAt: new Date('2026-11-20T12:00:00Z'),
      },
    ]);
    prisma.conversation.findMany.mockResolvedValue([
      { id: 'c1', transferReason: null, handlerId: null },
    ]);

    const result = await service.list({ page: 1, pageSize: 20 });

    // 离线转人工只写反馈，不写会话字段；质检页仍需看到原因。
    expect(result.list[0].transferReason).toBe('ai_error');
  });

  it('列表：会话 transferReason 优先于反馈 metadata.reason', async () => {
    const { service, prisma } = createService();
    prisma.aiAnswerFeedback.findMany.mockResolvedValue([
      {
        id: 'fb-4',
        conversationId: 'c1',
        messageId: null,
        input: null,
        source: 'implicit',
        signal: 'transferred',
        metadata: { reason: 'ai_error', mode: 'online' },
        createdAt: new Date('2026-11-20T12:00:00Z'),
      },
    ]);
    prisma.conversation.findMany.mockResolvedValue([
      { id: 'c1', transferReason: 'explicit_request', handlerId: null },
    ]);

    const result = await service.list({ page: 1, pageSize: 20 });

    expect(result.list[0].transferReason).toBe('explicit_request');
  });

  it('列表上下文：Prisma 调用次数与页大小无关且 ≤6（含流量口径 1 次）', async () => {
    const { service, prisma } = createService();
    const rowsFor = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `fb-${index}`,
        conversationId: `c-${index}`,
        messageId: null,
        input: null,
        source: 'implicit',
        createdAt: new Date('2026-11-20T12:00:00Z'),
      }));

    prisma.aiAnswerFeedback.findMany.mockResolvedValueOnce(rowsFor(10));
    let before = prismaCallCount(prisma);
    await service.list({ page: 1, pageSize: 10 });
    const tenRowsCalls = prismaCallCount(prisma) - before;

    prisma.aiAnswerFeedback.findMany.mockResolvedValueOnce(rowsFor(100));
    before = prismaCallCount(prisma);
    await service.list({ page: 1, pageSize: 100 });
    const hundredRowsCalls = prismaCallCount(prisma) - before;

    expect(tenRowsCalls).toBeLessThanOrEqual(6);
    expect(hundredRowsCalls).toBe(tenRowsCalls);
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledTimes(2);
  });

  it('默认流量口径 business：排除 acceptance 会话的反馈', async () => {
    const { service, prisma } = createService();
    prisma.conversation.findMany.mockResolvedValueOnce([
      { id: 'conv-accept-1' },
    ]);

    await service.list({ page: 1, pageSize: 20 });

    expect(prisma.conversation.findMany).toHaveBeenCalledWith({
      where: {
        aiMetadata: {
          path: ['trafficSource'],
          equals: 'e2e_acceptance_v1',
        },
      },
      select: { id: true },
    });
    const where = prisma.aiAnswerFeedback.findMany.mock.calls[0][0].where;
    expect(where.conversationId).toEqual({
      notIn: ['conv-accept-1'],
    });
  });

  it('traffic=all 不做会话过滤，traffic=acceptance/sim/real 各自过滤正确', async () => {
    {
      const { service, prisma } = createService();
      await service.list({ traffic: 'all' });
      expect(prisma.conversation.findMany).not.toHaveBeenCalled();
      expect(
        prisma.aiAnswerFeedback.findMany.mock.calls[0][0].where.conversationId,
      ).toBeUndefined();
    }
    {
      const { service, prisma } = createService();
      prisma.conversation.findMany.mockResolvedValueOnce([
        { id: 'conv-accept-1' },
      ]);
      await service.list({ traffic: 'acceptance' });
      expect(
        prisma.aiAnswerFeedback.findMany.mock.calls[0][0].where.conversationId,
      ).toEqual({ in: ['conv-accept-1'] });
    }
    {
      const { service, prisma } = createService();
      prisma.conversation.findMany.mockResolvedValueOnce([
        { id: 'conv-sim-1' },
      ]);
      await service.list({ traffic: 'sim' });
      expect(prisma.conversation.findMany).toHaveBeenCalledWith({
        where: {
          aiMetadata: {
            path: ['trafficSource'],
            equals: 'simulation_support_v1',
          },
        },
        select: { id: true },
      });
      expect(
        prisma.aiAnswerFeedback.findMany.mock.calls[0][0].where.conversationId,
      ).toEqual({ in: ['conv-sim-1'] });
    }
    {
      const { service, prisma } = createService();
      prisma.conversation.findMany.mockResolvedValueOnce([
        { id: 'conv-sim-1' },
        { id: 'conv-accept-1' },
      ]);
      await service.list({ traffic: 'real' });
      const trafficCall = prisma.conversation.findMany.mock.calls[0][0];
      expect(trafficCall.where.OR).toHaveLength(2);
      expect(
        prisma.aiAnswerFeedback.findMany.mock.calls[0][0].where.conversationId,
      ).toEqual({ notIn: ['conv-sim-1', 'conv-accept-1'] });
    }
  });

  it('list 返回每行 trafficKind，summary 应用同一 traffic 口径', async () => {
    const { service, prisma } = createService();
    const row = {
      id: 'fb-1',
      conversationId: 'conv-1',
      messageId: null,
      input: null,
      source: 'implicit',
      createdAt: new Date('2026-12-01T00:00:00Z'),
    };
    prisma.aiAnswerFeedback.findMany.mockResolvedValueOnce([row]);
    prisma.conversation.findMany
      // 第 1 次：流量口径查询（默认 business 查 acceptance）
      .mockResolvedValueOnce([])
      // 第 2 次：富化页面行的会话上下文
      .mockResolvedValueOnce([
        {
          id: 'conv-1',
          transferReason: null,
          handlerId: null,
          aiMetadata: { trafficSource: 'simulation_support_v1' },
        },
      ]);

    const result = await service.list({});

    expect(result.traffic).toBe('business');
    expect(result.list[0]).toMatchObject({ trafficKind: 'sim' });

    const summary = await service.summary({ traffic: 'sim' });
    expect(summary.traffic).toBe('sim');
    // summary 的 6 个查询都带 conversationId in [sim ids]（这里 mock 返回空数组）；
    // pending/signals 走 AND 组合，其余计数/分组直接带在顶层。
    // 第 1 次 count 是 list 内的分页总数，summary 的计数从第 2 次开始
    const countCalls = prisma.aiAnswerFeedback.count.mock.calls.slice(1);
    expect(countCalls[0][0].where.conversationId).toEqual({ in: [] });
    expect(countCalls[1][0].where.AND).toEqual(
      expect.arrayContaining([{ conversationId: { in: [] } }]),
    );
    expect(countCalls[2][0].where.AND).toEqual(
      expect.arrayContaining([{ conversationId: { in: [] } }]),
    );
    for (const call of prisma.aiAnswerFeedback.groupBy.mock.calls) {
      expect(call[0].where.conversationId).toEqual({ in: [] });
    }
  });

  it('summary 返回待处理与归因分布', async () => {
    const { service, prisma } = createService();
    prisma.aiAnswerFeedback.count
      .mockResolvedValueOnce(10)
      .mockResolvedValueOnce(4);
    prisma.aiAnswerFeedback.groupBy
      .mockResolvedValueOnce([
        { failureKind: 'MODEL_ERROR', _count: { id: 2 } },
      ])
      .mockResolvedValueOnce([{ resolution: 'OPEN', _count: { id: 4 } }])
      .mockResolvedValueOnce([{ reviewStatus: 'PENDING', _count: { id: 4 } }]);

    const result = await service.summary();

    expect(result.total).toBe(10);
    expect(result.pending).toBe(4);
    expect(result.byFailureKind[0]).toEqual({
      failureKind: 'MODEL_ERROR',
      count: 2,
    });
    expect(result.byReviewStatus[0]).toEqual({
      status: 'PENDING',
      count: 4,
    });
  });

  it('反馈写入时回链最近一条 trace', async () => {
    const { service, prisma } = createService();
    prisma.aiTrace.findFirst.mockResolvedValueOnce({ id: 'trace-1' });

    await service.recordExplicit({
      conversationId: 'c1',
      verdict: 'incorrect',
    });

    expect(prisma.aiAnswerFeedback.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ traceId: 'trace-1' }),
      }),
    );
  });

  it('显式反馈 correct：自动 NO_ISSUE + REVIEWED', async () => {
    const { service, prisma } = createService();

    await service.recordExplicit({ conversationId: 'c1', verdict: 'correct' });

    expect(prisma.aiAnswerFeedback.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failureKind: null,
          resolution: 'NO_ISSUE',
          reviewStatus: 'REVIEWED',
        }),
      }),
    );
  });

  it('显式反馈 incorrect：自动 MODEL_ERROR + OPEN', async () => {
    const { service, prisma } = createService();

    await service.recordExplicit({
      conversationId: 'c1',
      verdict: 'incorrect',
    });

    expect(prisma.aiAnswerFeedback.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failureKind: 'MODEL_ERROR',
          resolution: 'OPEN',
          reviewStatus: 'PENDING',
        }),
      }),
    );
  });

  it('隐式反馈 ai_error：自动 SERVICE_ERROR', async () => {
    const { service, prisma } = createService();

    await service.recordImplicit({
      conversationId: 'c1',
      signal: 'transferred',
      metadata: { reason: 'ai_error' },
    });

    expect(prisma.aiAnswerFeedback.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failureKind: 'SERVICE_ERROR',
          resolution: 'OPEN',
        }),
      }),
    );
  });

  it('隐式反馈 explicit_request：自动排除，不打扰运营', async () => {
    const { service, prisma } = createService();

    await service.recordImplicit({
      conversationId: 'c1',
      signal: 'transferred',
      metadata: { reason: 'explicit_request' },
    });

    expect(prisma.aiAnswerFeedback.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failureKind: 'EXPECTED_TRANSFER',
          resolution: 'EXCLUDED',
          reviewStatus: 'IGNORED',
        }),
      }),
    );
  });

  it('summary 支持 UTC 日期窗与 actionable pending', async () => {
    const { service, prisma } = createService();
    prisma.aiAnswerFeedback.count.mockResolvedValue(1);
    prisma.aiAnswerFeedback.groupBy.mockResolvedValue([]);

    await service.summary({ from: '2026-11-21', to: '2026-11-21' });

    const firstWhere = prisma.aiAnswerFeedback.count.mock.calls[0][0].where;
    expect(firstWhere.createdAt.gte).toEqual(
      new Date('2026-11-21T00:00:00.000Z'),
    );
    expect(firstWhere.createdAt.lte).toEqual(
      new Date('2026-11-21T23:59:59.999Z'),
    );

    const pendingWhere = prisma.aiAnswerFeedback.count.mock.calls[1][0].where;
    expect(pendingWhere.AND).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ resolution: 'OPEN' }),
        { createdAt: firstWhere.createdAt },
      ]),
    );

    const signalWhere = prisma.aiAnswerFeedback.count.mock.calls[2][0].where;
    expect(signalWhere.AND).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'implicit' }),
        { createdAt: firstWhere.createdAt },
      ]),
    );
  });

  it('updateTriage correct：写 NO_ISSUE 并清空 failureKind', async () => {
    const { service, prisma } = createService();
    prisma.aiAnswerFeedback.findUnique.mockResolvedValueOnce({
      verdict: null,
      failureKind: 'MODEL_ERROR',
      resolution: 'OPEN',
      reviewStatus: 'PENDING',
      version: 0,
    });

    await service.updateTriage('fb-1', { verdict: 'correct' }, 'admin-1');

    expect(prisma.aiAnswerFeedback.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'fb-1', version: 0 },
        data: expect.objectContaining({
          resolution: 'NO_ISSUE',
          reviewStatus: 'REVIEWED',
          failureKind: null,
          verdict: 'correct',
          reviewedBy: 'admin-1',
        }),
      }),
    );
    expect(prisma.aiScore.create).toHaveBeenCalledTimes(1);
    // 分诊分是 0/1 判定，量纲必须显式标 binary，不能与 0..1 连续分混读。
    expect(prisma.aiScore.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        source: 'HUMAN',
        valueKind: 'binary',
      }),
    });
  });

  it('updateTriage 只改备注：不重复写 score、不写 reviewedBy', async () => {
    const { service, prisma } = createService();

    await service.updateTriage('fb-1', { note: '补充说明' }, 'admin-1');

    const data = prisma.aiAnswerFeedback.updateMany.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('reviewedBy');
    expect(data).not.toHaveProperty('reviewStatus');
    expect(prisma.aiScore.create).not.toHaveBeenCalled();
  });

  it('updateTriage 只给 reviewStatus：同时派生 resolution', async () => {
    const { service, prisma } = createService();
    prisma.aiAnswerFeedback.findUnique.mockResolvedValueOnce({
      verdict: null,
      failureKind: null,
      resolution: null,
      reviewStatus: 'PENDING',
      version: 0,
    });

    await service.updateTriage('fb-1', { reviewStatus: 'IGNORED' }, 'admin-1');

    expect(prisma.aiAnswerFeedback.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'fb-1', version: 0 },
        data: expect.objectContaining({
          reviewStatus: 'IGNORED',
          resolution: 'EXCLUDED',
        }),
      }),
    );
  });

  it('updateTriage 用 resolution 双写 reviewStatus', async () => {
    const { service, prisma } = createService();

    await service.updateTriage(
      'fb-1',
      {
        resolution: 'CONFIRMED',
        failureKind: 'MODEL_ERROR',
        note: '答非所问',
      },
      'admin-1',
    );

    expect(prisma.aiAnswerFeedback.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'fb-1', version: 0 },
        data: expect.objectContaining({
          reviewStatus: 'REVIEWED',
          resolution: 'CONFIRMED',
          failureKind: 'MODEL_ERROR',
          reviewedBy: 'admin-1',
        }),
      }),
    );
  });

  describe('updateTriage 并发、回滚与认领', () => {
    it('expectedVersion 过期：返回 409 且不写库', async () => {
      const { service, prisma } = createService();
      prisma.aiAnswerFeedback.findUnique.mockResolvedValueOnce({
        id: 'fb-1',
        verdict: null,
        failureKind: null,
        resolution: 'OPEN',
        reviewStatus: 'PENDING',
        version: 3,
      });

      await expect(
        service.updateTriage(
          'fb-1',
          { verdict: 'correct', expectedVersion: 2 },
          'admin-1',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.aiAnswerFeedback.updateMany).not.toHaveBeenCalled();
    });

    it('并发提交：版本条件更新 count=0 时返回 409', async () => {
      const { service, prisma } = createService();
      prisma.aiAnswerFeedback.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.updateTriage('fb-1', { verdict: 'correct' }, 'admin-1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.aiScore.create).not.toHaveBeenCalled();
    });

    it('评分写入失败：整个分诊回滚并抛出，不吞错', async () => {
      // 用内存行 + 快照模拟交互式事务：throw 时恢复行。
      let row: Record<string, any> = {
        id: 'fb-1',
        conversationId: 'c1',
        messageId: 'ai-1',
        traceId: null,
        verdict: null,
        failureKind: 'MODEL_ERROR',
        resolution: 'OPEN',
        reviewStatus: 'PENDING',
        ownerAdminId: null,
        claimedBy: null,
        claimedAt: null,
        note: null,
        version: 0,
      };
      const tx = {
        aiAnswerFeedback: {
          findUnique: jest.fn(async () => ({ ...row })),
          updateMany: jest.fn(async ({ where, data }: any) => {
            if (where.version !== row.version) return { count: 0 };
            const next = { ...row, ...data };
            if (data.version?.increment) {
              next.version = row.version + data.version.increment;
            }
            row = next;
            return { count: 1 };
          }),
        },
        aiScore: {
          create: jest.fn(async () => {
            throw new Error('score store down');
          }),
        },
      };
      const prisma = {
        ...tx,
        $transaction: jest.fn(async (fn: any) => {
          const snapshot = { ...row };
          try {
            return await fn(tx);
          } catch (err) {
            row = snapshot;
            throw err;
          }
        }),
      };
      const service = new AiFeedbackService(
        prisma as any,
        { record: jest.fn().mockResolvedValue(undefined) } as any,
      );

      await expect(
        service.updateTriage('fb-1', { verdict: 'correct' }, 'admin-1'),
      ).rejects.toThrow('score store down');
      expect(row.verdict).toBeNull();
      expect(row.reviewStatus).toBe('PENDING');
      expect(row.version).toBe(0);
    });

    it('认领：写 claimedBy/claimedAt，不写 reviewedBy，也不改处理状态', async () => {
      const { service, prisma } = createService();

      await service.updateTriage(
        'fb-1',
        { ownerAdminId: 'admin-1' },
        'admin-1',
      );

      const call = prisma.aiAnswerFeedback.updateMany.mock.calls[0][0];
      expect(call.where).toEqual({ id: 'fb-1', version: 0 });
      expect(call.data).toMatchObject({
        ownerAdminId: 'admin-1',
        claimedBy: 'admin-1',
        version: { increment: 1 },
      });
      expect(call.data.claimedAt).toBeInstanceOf(Date);
      expect(call.data).not.toHaveProperty('reviewedBy');
      expect(call.data).not.toHaveProperty('reviewStatus');
      expect(prisma.aiScore.create).not.toHaveBeenCalled();
    });

    it('两人同时认领：只有一个成功，另一个 409', async () => {
      // 内存行 + CAS：模拟两个事务同时读同一版本，只有一个条件更新能命中。
      let row: Record<string, any> = {
        id: 'fb-1',
        conversationId: 'c1',
        messageId: 'ai-1',
        traceId: null,
        verdict: null,
        failureKind: null,
        resolution: 'OPEN',
        reviewStatus: 'PENDING',
        ownerAdminId: null,
        claimedBy: null,
        claimedAt: null,
        note: null,
        version: 0,
      };
      const tx = {
        aiAnswerFeedback: {
          findUnique: jest.fn(async () => ({ ...row })),
          updateMany: jest.fn(async ({ where, data }: any) => {
            if (where.version !== row.version) return { count: 0 };
            const next = { ...row, ...data };
            if (data.version?.increment) {
              next.version = row.version + data.version.increment;
            }
            row = next;
            return { count: 1 };
          }),
        },
        aiScore: { create: jest.fn() },
      };
      const prisma = {
        ...tx,
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };
      const service = new AiFeedbackService(
        prisma as any,
        { record: jest.fn().mockResolvedValue(undefined) } as any,
      );

      const results = await Promise.allSettled([
        service.updateTriage('fb-1', { ownerAdminId: 'admin-1' }, 'admin-1'),
        service.updateTriage('fb-1', { ownerAdminId: 'admin-2' }, 'admin-2'),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        ConflictException,
      );
      expect(row.version).toBe(1);
      expect(['admin-1', 'admin-2']).toContain(row.claimedBy);
    });

    it('已被他人认领：无 takeOver 返回 409，takeOver=true 才覆盖', async () => {
      const { service, prisma } = createService();
      prisma.aiAnswerFeedback.findUnique.mockResolvedValue({
        id: 'fb-1',
        verdict: null,
        failureKind: null,
        resolution: null,
        reviewStatus: 'PENDING',
        ownerAdminId: 'admin-1',
        claimedBy: 'admin-1',
        version: 1,
      });

      await expect(
        service.updateTriage('fb-1', { ownerAdminId: 'admin-2' }, 'admin-2'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.aiAnswerFeedback.updateMany).not.toHaveBeenCalled();

      await service.updateTriage(
        'fb-1',
        { ownerAdminId: 'admin-2', takeOver: true },
        'admin-2',
      );
      expect(prisma.aiAnswerFeedback.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ claimedBy: 'admin-2' }),
        }),
      );
    });
  });
});

describe('AiFeedbackService · 加入回归（quality-console-trust 3.1）', () => {
  const regressionFeedback = {
    id: 'fb-1',
    conversationId: 'c1',
    messageId: 'ai-1',
    input: '我的券怎么还不发',
    source: 'implicit',
    failureKind: 'UNEXPECTED_TRANSFER',
    resolution: 'OPEN',
    reviewStatus: 'PENDING',
    linkedEvalCaseId: null,
    version: 3,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  function arrange() {
    const { service, prisma } = createService();
    prisma.aiAnswerFeedback.findUnique.mockResolvedValue({
      ...regressionFeedback,
    });
    prisma.chatMessage.findUnique.mockResolvedValue({
      content: '请稍等，正在为你查询',
      source: 'ai',
    });
    return { service, prisma };
  }

  it('先取咨询锁，再建用例并回链', async () => {
    const { service, prisma } = arrange();

    const result = await service.createRegressionCase(
      'fb-1',
      {
        datasetId: 'ds-1',
        expected: '退款券 24 小时内发出',
        expectedVersion: 3,
      },
      'admin-1',
    );

    // 同一反馈的并发请求必须串行化，锁在事务里、按 feedbackId 取。
    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(prisma.aiEvalCase.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        datasetId: 'ds-1',
        question: '我的券怎么还不发',
        answer: '请稍等，正在为你查询',
        expect: { mustMention: ['退款券 24 小时内发出'] },
        sourceFeedbackId: 'fb-1',
        source: 'feedback',
      }),
      select: { id: true, datasetId: true },
    });
    expect(prisma.aiAnswerFeedback.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'fb-1', version: 3 },
        data: expect.objectContaining({
          linkedEvalCaseId: 'case-1',
          resolution: 'ADDED_TO_EVAL',
          version: { increment: 1 },
        }),
      }),
    );
    expect(result).toMatchObject({
      created: true,
      linkedEvalCaseId: 'case-1',
    });
  });

  it('同反馈已有用例时幂等返回，不再创建', async () => {
    const { service, prisma } = arrange();
    prisma.aiEvalCase.findFirst.mockResolvedValue({
      id: 'case-1',
      datasetId: 'ds-1',
    });

    const result = await service.createRegressionCase(
      'fb-1',
      { datasetId: 'ds-1', expected: '随便写' },
      'admin-1',
    );

    expect(prisma.aiEvalCase.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      created: false,
      linkedEvalCaseId: 'case-1',
    });
  });

  it('回链失败时整个事务失败，不返回部分成功', async () => {
    const { service, prisma } = arrange();
    // 读取后别人先改了版本：条件更新命中 0 行。
    prisma.aiAnswerFeedback.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.createRegressionCase(
        'fb-1',
        {
          datasetId: 'ds-1',
          expected: '退款券 24 小时内发出',
          expectedVersion: 3,
        },
        'admin-1',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    // 用例在同事务内创建过；事务失败后数据库整体回滚，不留孤立用例。
    expect(prisma.aiEvalCase.create).toHaveBeenCalled();
  });

  it('拒绝往冻结数据集写回归用例', async () => {
    const { service, prisma } = arrange();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      name: 'holder',
      metadata: { frozen: true },
    });

    await expect(
      service.createRegressionCase(
        'fb-1',
        { datasetId: 'ds-1', expected: '退款券 24 小时内发出' },
        'admin-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiEvalCase.create).not.toHaveBeenCalled();
  });

  it('拒绝往 e2e: 只读数据集写用例', async () => {
    const { service, prisma } = arrange();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-e2e',
      name: 'e2e:feedback-20260101',
    });

    await expect(
      service.createRegressionCase(
        'fb-1',
        { datasetId: 'ds-e2e', expected: '退款券 24 小时内发出' },
        'admin-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiEvalCase.create).not.toHaveBeenCalled();
  });

  it('反馈没有用户问题时拒绝生成用例', async () => {
    const { service, prisma } = arrange();
    prisma.aiAnswerFeedback.findUnique.mockResolvedValue({
      ...regressionFeedback,
      input: '   ',
    });

    await expect(
      service.createRegressionCase(
        'fb-1',
        { datasetId: 'ds-1', expected: '退款券 24 小时内发出' },
        'admin-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('AiFeedbackService · 批量排除（quality-console-trust 3.2）', () => {
  function feedbackRow(id: string, failureKind = 'SERVICE_ERROR') {
    return {
      id,
      conversationId: 'c1',
      messageId: 'ai-1',
      traceId: null,
      verdict: null,
      failureKind,
      resolution: 'OPEN',
      reviewStatus: 'PENDING',
      note: null,
      ownerAdminId: null,
      claimedBy: null,
      claimedAt: null,
      version: 1,
    };
  }

  function arrange(rows: Array<ReturnType<typeof feedbackRow>>) {
    const { service, prisma } = createService();
    const byId = new Map(rows.map((row) => [row.id, row]));
    prisma.aiAnswerFeedback.findMany.mockResolvedValue(rows);
    prisma.aiAnswerFeedback.findUnique.mockImplementation(
      async ({ where }: any) => byId.get(where.id) ?? null,
    );
    return { service, prisma };
  }

  it('逐条处理：合法的排除，模型答错与不存在的跳过并给出原因', async () => {
    const rows = Array.from({ length: 18 }, (_, i) =>
      feedbackRow(`fb-${i + 1}`),
    );
    rows.push(feedbackRow('fb-19', 'MODEL_ERROR'));
    const { service, prisma } = arrange(rows);
    const ids = [...rows.map((row) => row.id), 'fb-999'];

    const result = await service.batchExclude(ids, 'admin-1');

    expect(result.succeeded).toHaveLength(18);
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        { id: 'fb-19', reason: 'MODEL_ERROR' },
        { id: 'fb-999', reason: 'NOT_FOUND' },
      ]),
    );
    expect(result.skipped).toHaveLength(2);
    expect(prisma.aiAnswerFeedback.updateMany).toHaveBeenCalledTimes(18);
    // 只排除，不改归因：模型答错永远不进入批量排除。
    expect(prisma.aiAnswerFeedback.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reviewStatus: 'IGNORED',
          resolution: 'EXCLUDED',
        }),
      }),
    );
  });

  it('超过 50 条直接拒绝，不逐条处理', async () => {
    const { service, prisma } = arrange([]);

    await expect(
      service.batchExclude(
        Array.from({ length: 51 }, (_, i) => `fb-${i}`),
        'admin-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiAnswerFeedback.findMany).not.toHaveBeenCalled();
  });

  it('已排除的条目跳过，不重复写库', async () => {
    const { service, prisma } = arrange([
      {
        ...feedbackRow('fb-1'),
        resolution: 'EXCLUDED',
        reviewStatus: 'IGNORED',
      },
    ]);

    const result = await service.batchExclude(['fb-1'], 'admin-1');

    expect(result.succeeded).toEqual([]);
    expect(result.skipped).toEqual([
      { id: 'fb-1', reason: 'ALREADY_EXCLUDED' },
    ]);
    expect(prisma.aiAnswerFeedback.updateMany).not.toHaveBeenCalled();
  });
});

describe('AiFeedbackService · 审计（ai-ops-audit-coverage 4.2/4.3）', () => {
  function feedbackRow(
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      id: 'fb-1',
      conversationId: 'c1',
      messageId: 'ai-1',
      traceId: null,
      verdict: null,
      failureKind: 'SERVICE_ERROR',
      resolution: 'OPEN',
      reviewStatus: 'PENDING',
      note: null,
      ownerAdminId: null,
      claimedBy: null,
      claimedAt: null,
      version: 1,
      ...overrides,
    };
  }

  it('分诊显式写一条审计，含 before/after 状态与原因', async () => {
    const { service, prisma, auditLog } = createService();
    prisma.aiAnswerFeedback.findUnique
      .mockResolvedValueOnce(feedbackRow())
      .mockResolvedValueOnce(
        feedbackRow({ reviewStatus: 'REVIEWED', resolution: 'NO_ISSUE' }),
      );

    await service.updateTriage(
      'fb-1',
      { resolution: 'NO_ISSUE', note: '已确认无问题' },
      'admin-1',
    );

    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith({
      module: AUDIT_MODULE.FEEDBACK,
      action: AUDIT_ACTION.FEEDBACK_TRIAGE,
      target: 'fb-1',
      from: 'PENDING/OPEN',
      to: 'REVIEWED/NO_ISSUE',
      reason: '已确认无问题',
    });
  });

  it('分诊失败时不写审计（失败零条）', async () => {
    const { service, prisma, auditLog } = createService();
    prisma.aiAnswerFeedback.findUnique.mockResolvedValue(null);

    await expect(
      service.updateTriage('fb-404', { verdict: 'correct' }, 'admin-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('批量排除只写一条聚合审计，逐条不单独写', async () => {
    const { service, prisma, auditLog } = createService();
    const rows = [feedbackRow({ id: 'fb-1' }), feedbackRow({ id: 'fb-2' })];
    prisma.aiAnswerFeedback.findMany.mockResolvedValue(rows);
    prisma.aiAnswerFeedback.findUnique.mockImplementation(
      async ({ where }: any) => rows.find((row) => row.id === where.id) ?? null,
    );

    const result = await service.batchExclude(
      ['fb-1', 'fb-2', 'fb-404'],
      'admin-1',
    );

    expect(result.succeeded).toEqual(['fb-1', 'fb-2']);
    expect(result.skipped).toEqual([{ id: 'fb-404', reason: 'NOT_FOUND' }]);
    // 逐条走 updateTriage({audit:false})，整批只留一条聚合记录。
    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith({
      module: AUDIT_MODULE.FEEDBACK,
      action: AUDIT_ACTION.FEEDBACK_BATCH_EXCLUDE,
      target: 'fb-1,fb-2,fb-404',
      from: 'requested=3',
      to: 'excluded=2,skipped=1',
    });
  });
});
