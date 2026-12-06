// ============================================================
// 文件: apps/api/src/client/ai-customer/ai-customer.rolling-summary.spec.ts
// 用途: 滚动摘要触发（开关 / 75% 后台 / 90% 同步 / 失败回退）
// ============================================================

import { AiCustomerService } from './ai-customer.service';
import { setAiConfigRuntime } from '@api/admin/ai-config/ai-config.runtime';
import { resetMetricsForTest } from '@api/common/metrics/metrics';

// 服务依赖链里有纯 ESM 包；本套用例不触达这些实现。
jest.mock('uuid', () => ({ v4: jest.fn(() => 'test-token') }));
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

function makeSummaryService(
  opts: {
    existing?: any;
    generate?: any;
  } = {},
) {
  return {
    loadForThread: jest.fn().mockResolvedValue(opts.existing ?? null),
    recordCoverageLag: jest.fn(),
    generateAndSave: jest.fn().mockResolvedValue(
      opts.generate ?? {
        ok: true,
        written: true,
        summary: '新摘要',
        coveredMessageCount: 0,
        tokenCount: 0,
        durationMs: 1,
      },
    ),
    recordInjected: jest.fn(),
  };
}

function makeService(summaryService: any) {
  const unused = () => ({}) as any;
  const service = new AiCustomerService(
    unused(), // ConfigService
    unused(), // ToolRegistryService
    unused(), // AiService
    unused(), // PrismaService
    unused(), // RagRetrievalService
    unused(), // PromptResolverService
    unused(), // MeilisearchService
    unused(), // AiMemoryService
    unused(), // EventsGateway
    unused(), // AiActionConfirmService
    unused(), // AiUsageService
    unused(), // ClientWalletService
    unused(), // ClientCouponService
    unused(), // LuckyDrawService
    unused(), // AddressService
    unused(), // OtpService
    unused(), // RedisService
    unused(), // EventEmitter2
    unused(), // AiFeedbackService
    unused(), // FlowStateVersioningService
    unused(), // AiConversationDebugService
    unused(), // TraceService
    unused(), // AiActionLifecycleService
    unused(), // HandoffPresenceService
    unused(), // AiActionContextService
    summaryService as any, // AiSummaryService
  );
  (service as any).logger = {
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  return service;
}

function setSummarySwitch(value: boolean) {
  setAiConfigRuntime({
    getEntrySync: (key: string) => ({
      key,
      value,
      version: 1,
      source: 'db' as const,
      stale: false,
      highRisk: true,
      appliesAt: 'runtime' as const,
      fetchedAt: Date.now(),
    }),
  });
}

/** 用一条超长 human 消息精确顶到预算比例区间。 */
function messageAtRatio(ratio: number) {
  const budget = 17_800; // CONTEXT_BUDGET_PROFILES.react.inputTokenBudget
  const chars = Math.round((budget * ratio - 8) * 2.5);
  return { type: 'human', content: 'a'.repeat(chars) };
}

function rollingInput(overrides: Record<string, any> = {}) {
  return {
    userId: 'u1',
    threadId: 't1',
    conversationId: 'c1',
    lastMsgSeqId: 10,
    snapshot: {
      messages: overrides.messages ?? [{ type: 'human', content: '你好' }],
      contextState: overrides.contextState,
      pendingConfirm: overrides.pendingConfirm,
    },
    actionContext: overrides.actionContext ?? null,
  };
}

const contextState = {
  activeEntity: 'order',
  slots: { orderId: '10086' },
  corrections: [],
  unresolved: [],
};

afterEach(() => setAiConfigRuntime(null));
beforeEach(() => resetMetricsForTest());

describe('resolveRollingSummary · 触发阈值（2.1 / 2.2）', () => {
  it('开关关闭：不读摘要、不生成、不注入', async () => {
    setSummarySwitch(false);
    const summary = makeSummaryService();
    const service = makeService(summary);

    const result = await (service as any).resolveRollingSummary(
      rollingInput({ messages: [messageAtRatio(0.95)] }),
    );

    expect(result).toBe('');
    expect(summary.loadForThread).not.toHaveBeenCalled();
    expect(summary.generateAndSave).not.toHaveBeenCalled();
    expect(summary.recordInjected).not.toHaveBeenCalled();
  });

  it('低于 75%：只读已有摘要并记录滞后，不生成', async () => {
    setSummarySwitch(true);
    const existing = {
      summary: '旧摘要',
      coveredMessageCount: 2,
      coveredToSeqId: 4,
    };
    const summary = makeSummaryService({ existing });
    const service = makeService(summary);

    const result = await (service as any).resolveRollingSummary(
      rollingInput({ messages: [{ type: 'human', content: '你好' }] }),
    );

    expect(result).toBe('旧摘要');
    expect(summary.generateAndSave).not.toHaveBeenCalled();
    expect(summary.recordCoverageLag).toHaveBeenCalledWith(10, existing);
    expect(summary.recordInjected).toHaveBeenCalledWith('chat');
  });

  it('达到 75%：后台预生成，本轮继续用已有摘要', async () => {
    setSummarySwitch(true);
    const existing = {
      summary: '旧摘要',
      coveredMessageCount: 2,
      coveredToSeqId: 4,
    };
    const summary = makeSummaryService({ existing });
    const service = makeService(summary);

    const result = await (service as any).resolveRollingSummary(
      rollingInput({
        messages: [messageAtRatio(0.78)],
        contextState,
        pendingConfirm: { action: 'withdraw' },
        actionContext: {
          requestId: 'a1',
          action: 'withdraw',
          status: 'CONFIRM_CREATED',
          summary: { amount: 100 },
          expiresAt: null,
          expired: false,
        },
      }),
    );

    expect(result).toBe('旧摘要');
    expect(summary.generateAndSave).toHaveBeenCalledTimes(1);
    const call = summary.generateAndSave.mock.calls[0][0];
    expect(call).toEqual(
      expect.objectContaining({
        userId: 'u1',
        threadId: 't1',
        conversationId: 'c1',
        previous: existing,
        path: 'chat',
      }),
    );
    // 结构化状态始终作为回退数据随生成输入传入。
    expect(call.structuredContext).toContain('activeEntity: order');
    expect(call.structuredContext).toContain('pendingConfirm: withdraw');
    expect(call.structuredContext).toContain('lastAction: withdraw');
  });

  it('达到 90%：同步生成成功，本轮直接注入新摘要', async () => {
    setSummarySwitch(true);
    const summary = makeSummaryService({
      generate: {
        ok: true,
        written: true,
        summary: '新摘要',
        coveredMessageCount: 20,
        tokenCount: 12,
        durationMs: 5,
      },
    });
    const service = makeService(summary);

    const result = await (service as any).resolveRollingSummary(
      rollingInput({ messages: [messageAtRatio(0.92)] }),
    );

    expect(result).toBe('新摘要');
    expect(summary.generateAndSave).toHaveBeenCalledTimes(1);
    expect(summary.recordInjected).toHaveBeenCalledWith('chat');
  });
});

describe('resolveRollingSummary · 失败回退（2.4）', () => {
  it('90% 同步生成超时：回退已有摘要，模型只调用一次', async () => {
    setSummarySwitch(true);
    const existing = {
      summary: '旧摘要',
      coveredMessageCount: 2,
      coveredToSeqId: 4,
    };
    const summary = makeSummaryService({
      existing,
      generate: { ok: false, reason: 'timeout', durationMs: 8_000 },
    });
    const service = makeService(summary);

    const result = await (service as any).resolveRollingSummary(
      rollingInput({ messages: [messageAtRatio(0.92)] }),
    );

    expect(result).toBe('旧摘要');
    expect(summary.generateAndSave).toHaveBeenCalledTimes(1);
    expect(summary.recordInjected).toHaveBeenCalledWith('chat');
  });

  it('90% 同步生成解析失败且无旧摘要：本轮不注入，回退结构化任务段', async () => {
    setSummarySwitch(true);
    const summary = makeSummaryService({
      generate: { ok: false, reason: 'parse_failed', durationMs: 5 },
    });
    const service = makeService(summary);

    const result = await (service as any).resolveRollingSummary(
      rollingInput({
        messages: [messageAtRatio(0.92)],
        contextState,
        pendingConfirm: { action: 'withdraw' },
      }),
    );

    expect(result).toBe('');
    expect(summary.generateAndSave).toHaveBeenCalledTimes(1);
    expect(summary.recordInjected).not.toHaveBeenCalled();
    // 失败轮次的结构化状态仍随生成输入传入，task 分段继续注入回答上下文。
    const call = summary.generateAndSave.mock.calls[0][0];
    expect(call.structuredContext).toContain('activeEntity: order');
    expect(call.structuredContext).toContain('pendingConfirm: withdraw');
  });

  it('生成服务抛错：不阻塞本轮，回退已有摘要', async () => {
    setSummarySwitch(true);
    const existing = {
      summary: '旧摘要',
      coveredMessageCount: 2,
      coveredToSeqId: 4,
    };
    const summary = makeSummaryService({ existing });
    summary.generateAndSave.mockRejectedValue(new Error('boom'));
    const service = makeService(summary);

    const result = await (service as any).resolveRollingSummary(
      rollingInput({ messages: [messageAtRatio(0.92)] }),
    );

    expect(result).toBe('旧摘要');
    expect(summary.generateAndSave).toHaveBeenCalledTimes(1);
  });
});
