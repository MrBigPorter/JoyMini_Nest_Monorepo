// ============================================================
// 文件: apps/api/src/common/ai/ai-rolling-summary.integration.spec.ts
// 用途: 摘要链路集成（同 thread 并发、90% 超时回退、回滚越界截断）
// ============================================================

jest.mock('uuid', () => ({ v4: jest.fn(() => 'test-token') }));
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

jest.mock('@api/client/ai-customer/graph/llm-config.util', () => ({
  resolveLlmConfig: jest.fn(() => ({ provider: 'test' })),
}));

jest.mock('@api/client/ai-customer/graph/llm-factory', () => ({
  createLLM: jest.fn(),
  createLlmFromConfig: jest.fn(),
}));

import { createLlmFromConfig } from '@api/client/ai-customer/graph/llm-factory';
import { setAiConfigRuntime } from '@api/admin/ai-config/ai-config.runtime';
import { resetMetricsForTest } from '@api/common/metrics/metrics';
import { AiCustomerService } from '@api/client/ai-customer/ai-customer.service';
import { AiSummaryService } from './ai-summary.service';

const keyOf = (userId: string, threadId: string) => `${userId}:${threadId}`;

/**
 * 内存版摘要表：$transaction 串行执行，模拟 advisory lock 对同一 thread 的
 * 串行化；updateMany 按 `coveredMessageCount < / >` 条件决定是否生效。
 */
function makeStore() {
  const rows = new Map<string, any>();
  let chain: Promise<unknown> = Promise.resolve();

  const findByThread = (where: any) => {
    const id = where.userId_threadId;
    return id ? (rows.get(keyOf(id.userId, id.threadId)) ?? null) : null;
  };
  const findById = (id: string) => {
    for (const row of rows.values()) if (row.id === id) return row;
    return null;
  };

  const tx = {
    $queryRaw: jest.fn(async () => [{ locked: true }]),
    aiMemorySummary: {
      findUnique: jest.fn(async ({ where }: any) => findByThread(where)),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = findById(where.id);
        if (!row) return { count: 0 };
        const cond = where.coveredMessageCount;
        if (cond?.lt !== undefined && !(row.coveredMessageCount < cond.lt)) {
          return { count: 0 };
        }
        if (cond?.gt !== undefined && !(row.coveredMessageCount > cond.gt)) {
          return { count: 0 };
        }
        Object.assign(row, data);
        return { count: 1 };
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `s-${rows.size + 1}`, ...data };
        rows.set(keyOf(data.userId, data.threadId), row);
        return row;
      }),
    },
    conversation: {
      findUnique: jest.fn(async () => ({ lastMsgSeqId: 12 })),
    },
  };

  const prisma: any = {
    // 串行化事务：先进入的 persist 先执行，后进入的能看到已推进的游标。
    $transaction: jest.fn((fn: any) => {
      const run = chain.then(() => fn(tx));
      chain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    }),
    aiMemorySummary: {
      findUnique: jest.fn(async ({ where }: any) => findByThread(where)),
      update: jest.fn(async ({ where, data }: any) => {
        const row = findById(where.id);
        if (row) Object.assign(row, data);
        return row;
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `s-${rows.size + 1}`, ...data };
        rows.set(keyOf(data.userId, data.threadId), row);
        return row;
      }),
    },
  };

  return { rows, prisma };
}

function seedActive(rows: Map<string, any>, overrides: Record<string, any> = {}) {
  const row = {
    id: 's-existing',
    userId: 'u1',
    threadId: 't1',
    conversationId: 'c1',
    summary: '旧摘要',
    coveredMessageCount: 4,
    coveredToSeqId: 4,
    tokenCount: 8,
    status: 'ACTIVE',
    lastErrorCode: null,
    expiresAt: new Date(Date.now() + 60_000),
    updatedAt: new Date(),
    ...overrides,
  };
  rows.set(keyOf(row.userId, row.threadId), row);
  return row;
}

function makeChatService(summaryService: AiSummaryService) {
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
  (service as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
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

function messageAtRatio(ratio: number) {
  const chars = Math.round((17_800 * ratio - 8) * 2.5);
  return { type: 'human', content: 'a'.repeat(chars) };
}

beforeEach(() => {
  jest.clearAllMocks();
  resetMetricsForTest();
});

afterEach(() => setAiConfigRuntime(null));

describe('并发写入 · 同一 thread 只有前进者生效', () => {
  it('大游标先到、小游标后到：最终游标取大值，后到者丢弃', async () => {
    const { rows, prisma } = makeStore();
    const service = new AiSummaryService(prisma, {} as any);

    const base = {
      userId: 'u1',
      threadId: 't1',
      conversationId: 'c1',
      summary: '摘要',
      messagesLength: 30,
      tokenCount: 8,
    };
    const [advanced, stale] = await Promise.all([
      service.persist({ ...base, coveredMessageCount: 12 }),
      service.persist({ ...base, coveredMessageCount: 10 }),
    ]);

    expect(advanced.written).toBe(true);
    expect(advanced.coveredMessageCount).toBe(12);
    expect(stale).toEqual({
      written: false,
      reason: 'not_advanced',
      coveredMessageCount: 12,
    });
    expect(rows.get('u1:t1').coveredMessageCount).toBe(12);
  });
});

describe('90% 同步兜底 · 超时回退', () => {
  it('摘要模型超时：本轮用已有摘要，行写 lastErrorCode 且不覆盖正文', async () => {
    const { rows, prisma } = makeStore();
    seedActive(rows);
    const invoke = jest.fn(() =>
      Promise.reject(Object.assign(new Error('timeout'), { code: 'SUMMARY_TIMEOUT' })),
    );
    (createLlmFromConfig as jest.Mock).mockReturnValue({ invoke });

    const summaryService = new AiSummaryService(prisma, {} as any);
    const chat = makeChatService(summaryService);
    setSummarySwitch(true);

    const result = await (chat as any).resolveRollingSummary({
      userId: 'u1',
      threadId: 't1',
      conversationId: 'c1',
      lastMsgSeqId: 16,
      snapshot: { messages: [messageAtRatio(0.92)] },
      actionContext: null,
    });

    expect(result).toBe('旧摘要');
    expect(invoke).toHaveBeenCalledTimes(1);
    const row = rows.get('u1:t1');
    expect(row.summary).toBe('旧摘要');
    expect(row.lastErrorCode).toBe('timeout');
  });
});

describe('回滚 · 游标越界截断', () => {
  it('已覆盖 20 条但当前只剩 12 条：截断到 12 并标记 clamped', async () => {
    const { rows, prisma } = makeStore();
    seedActive(rows, { coveredMessageCount: 20, coveredToSeqId: 20 });
    const service = new AiSummaryService(prisma, {} as any);

    const result = await service.persist({
      userId: 'u1',
      threadId: 't1',
      conversationId: 'c1',
      summary: '回滚后的摘要',
      coveredMessageCount: 20,
      messagesLength: 12,
      tokenCount: 8,
    });

    expect(result).toEqual({
      written: true,
      clamped: true,
      coveredMessageCount: 12,
    });
    expect(rows.get('u1:t1').coveredMessageCount).toBe(12);
  });
});
