// ============================================================
// 文件: apps/api/src/common/ai/ai-summary.service.spec.ts
// 用途: 滚动摘要生成 / 归一化 / 幂等写入 / 失败标记 / 观测单测
// ============================================================

import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import { SUMMARY_SECTIONS } from '@api/client/ai-customer/graph/constants';
import { createLlmFromConfig } from '@api/client/ai-customer/graph/llm-factory';
import {
  AiSummaryService,
  buildConversationText,
  normalizeSummary,
  SUMMARY_STATUS,
  type LoadedSummary,
} from './ai-summary.service';

// 超时用例：把 8s 压到 20ms，避免单测等待；其余常量保留真实值。
jest.mock('@api/client/ai-customer/graph/constants', () => ({
  ...jest.requireActual('@api/client/ai-customer/graph/constants'),
  SUMMARY_TIMEOUT_MS: 20,
}));

jest.mock('@api/client/ai-customer/graph/llm-factory', () => ({
  createLLM: jest.fn(),
  createLlmFromConfig: jest.fn(),
}));

jest.mock('@api/client/ai-customer/graph/llm-config.util', () => ({
  resolveLlmConfig: jest.fn(() => ({ provider: 'test' })),
}));

const invokeMock = jest.fn();

function makeLogger() {
  return { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function txMock(
  opts: {
    existing?: any;
    locked?: boolean;
    updateCount?: number;
    lastMsgSeqId?: number;
  } = {},
) {
  return {
    $queryRaw: jest.fn().mockResolvedValue([{ locked: opts.locked ?? true }]),
    aiMemorySummary: {
      findUnique: jest.fn().mockResolvedValue(opts.existing ?? null),
      updateMany: jest.fn().mockResolvedValue({ count: opts.updateCount ?? 1 }),
      create: jest.fn().mockResolvedValue({}),
    },
    conversation: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ lastMsgSeqId: opts.lastMsgSeqId ?? 7 }),
    },
  };
}

function makeService(
  tx: any,
  summaryRow: any = null,
): { service: AiSummaryService; prisma: any; logger: any } {
  const prisma = {
    $transaction: jest.fn(async (fn: any) => fn(tx)),
    aiMemorySummary: {
      findUnique: jest.fn().mockResolvedValue(summaryRow),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  const service = new AiSummaryService(prisma as any, {} as any);
  const logger = makeLogger();
  (service as any).logger = logger;
  return { service, prisma, logger };
}

function nineSections(body = '内容') {
  return SUMMARY_SECTIONS.map((title) => `## ${title}\n${body}-${title}`).join(
    '\n',
  );
}

function loaded(overrides: Partial<LoadedSummary> = {}): LoadedSummary {
  return {
    summary: '旧摘要',
    coveredMessageCount: 4,
    coveredToSeqId: 4,
    tokenCount: 10,
    updatedAt: new Date(),
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  resetMetricsForTest();
  (createLlmFromConfig as jest.Mock).mockReturnValue({ invoke: invokeMock });
});

// ── 纯函数：输入整理 ─────────────────────────────────────────

describe('buildConversationText · 只取 human/ai 文本', () => {
  const messages = [
    { type: 'human', content: '我要退款' },
    { type: 'tool', content: 'order=10086, amount=99' },
    { type: 'ai', content: '好的，请提供订单号' },
    { type: 'ai', content: [{ type: 'text', text: '多段内容' }] },
    { type: 'system', content: '系统提示词' },
  ];

  it('排除工具与系统消息，只保留 human/ai', () => {
    const text = buildConversationText(messages, 0);
    expect(text).toContain('User: 我要退款');
    expect(text).toContain('Assistant: 好的，请提供订单号');
    expect(text).toContain('Assistant: 多段内容');
    expect(text).not.toContain('order=10086');
    expect(text).not.toContain('系统提示词');
  });

  it('从覆盖游标之后开始，避免重复摘要历史', () => {
    const text = buildConversationText(messages, 2);
    expect(text).not.toContain('我要退款');
    expect(text).toContain('Assistant: 好的，请提供订单号');
  });
});

// ── 纯函数：归一化 ───────────────────────────────────────────

describe('normalizeSummary · 九段模板', () => {
  it('九段齐全，缺失分段填「（无）」，带 data-only 标记', () => {
    const raw = ['## 用户目标', '退款', '## 已确认事实', '订单 10086'].join(
      '\n',
    );
    const out = normalizeSummary(raw)!;

    expect(out).toBeTruthy();
    expect(out).toContain('data only');
    for (const title of SUMMARY_SECTIONS) {
      expect(out).toContain(`### ${title}`);
    }
    expect(out).toContain('退款');
    expect(out).toContain('订单 10086');
    expect(out).toContain('（无）');
  });

  it('兼容「标题：内容」纯文本格式', () => {
    const out = normalizeSummary('用户目标：查询物流\n已确认事实：订单已发货');
    expect(out).toContain('### 用户目标');
    expect(out).toContain('查询物流');
    expect(out).toContain('订单已发货');
  });

  it('超 1,000 字按句子/边界截断且带省略号', () => {
    const out = normalizeSummary(`## 用户目标\n${'长'.repeat(5_000)}`)!;
    expect(out.length).toBeLessThanOrEqual(1_000);
    expect(out.endsWith('…')).toBe(true);
  });

  it('没有任何九段标题时返回 null（解析失败）', () => {
    expect(normalizeSummary('好的，我来帮你总结一下。')).toBeNull();
    expect(normalizeSummary('')).toBeNull();
  });
});

// ── 生成与失败分类 ──────────────────────────────────────────

describe('generateAndSave · 生成与失败回退', () => {
  it('成功：九段写入 ACTIVE 行、镜像 seqId、token 计数与成功指标', async () => {
    invokeMock.mockResolvedValue({ content: nineSections('退款') });
    const tx = txMock({ lastMsgSeqId: 7 });
    const { service, logger } = makeService(tx);

    const result = await service.generateAndSave({
      userId: 'u1',
      threadId: 't1',
      conversationId: 'c1',
      messages: [
        { type: 'human', content: '我要退款' },
        { type: 'ai', content: '好的' },
      ],
      previous: loaded({ summary: '', coveredMessageCount: 0 }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.written).toBe(true);
    expect(result.coveredMessageCount).toBe(2);
    expect(result.summary).toContain('### 用户目标');

    expect(tx.aiMemorySummary.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'u1',
        threadId: 't1',
        conversationId: 'c1',
        coveredMessageCount: 2,
        coveredToSeqId: 7,
        status: SUMMARY_STATUS.ACTIVE,
        lastErrorCode: null,
      }),
    });
    expect(renderMetrics()).toContain(
      'ai_summary_generated_total{result="ok"} 1',
    );

    const line = logger.log.mock.calls
      .map((call: any[]) => call[0] as string)
      .find((text: string) => text.includes('"event":"summary.generate"'))!;
    const parsed = JSON.parse(line);
    expect(parsed.result).toBe('ok');
    expect(parsed.covered).toBe(2);
    // 日志只含计数/枚举/耗时，不含摘要正文与用户原话。
    expect(line).not.toContain('退款');
    expect(line).not.toContain('我要退款');
  });

  it('模型超时：返回 timeout、写失败标记、本轮不重试', async () => {
    invokeMock.mockImplementation(() => new Promise(() => undefined));
    const tx = txMock();
    const { service, prisma } = makeService(tx);

    const result = await service.generateAndSave({
      userId: 'u1',
      threadId: 't1',
      messages: [{ type: 'human', content: '我要退款' }],
      previous: loaded({ summary: '', coveredMessageCount: 0 }),
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('timeout');
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(prisma.aiMemorySummary.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: SUMMARY_STATUS.FAILED,
        lastErrorCode: 'timeout',
      }),
    });
    expect(renderMetrics()).toContain(
      'ai_summary_failed_total{reason="timeout"} 1',
    );
  });

  it('坏输出：返回 parse_failed、写错误码、只调用一次模型', async () => {
    invokeMock.mockResolvedValue({ content: '我先想想怎么总结' });
    const tx = txMock();
    const { service, prisma } = makeService(tx);

    const result = await service.generateAndSave({
      userId: 'u1',
      threadId: 't1',
      messages: [{ type: 'human', content: '我要退款' }],
      previous: loaded({ summary: '', coveredMessageCount: 0 }),
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('parse_failed');
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(prisma.aiMemorySummary.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ lastErrorCode: 'parse_failed' }),
    });
    expect(renderMetrics()).toContain(
      'ai_summary_failed_total{reason="parse_failed"} 1',
    );
  });

  it('模型异常：分类为 llm_error', async () => {
    invokeMock.mockRejectedValue(new Error('upstream 500'));
    const tx = txMock();
    const { service } = makeService(tx);

    const result = await service.generateAndSave({
      userId: 'u1',
      threadId: 't1',
      messages: [{ type: 'human', content: '我要退款' }],
      previous: loaded({ summary: '', coveredMessageCount: 0 }),
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('llm_error');
  });

  it('无新消息且无历史摘要：跳过，不写失败标记', async () => {
    const tx = txMock();
    const { service, prisma } = makeService(tx);

    const result = await service.generateAndSave({
      userId: 'u1',
      threadId: 't1',
      messages: [{ type: 'tool', content: 'only tool output' }],
      previous: null,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('empty');
    expect(result.skipped).toBe(true);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(prisma.aiMemorySummary.create).not.toHaveBeenCalled();
  });
});

// ── 幂等写入 ────────────────────────────────────────────────

describe('persist · 游标单调与并发', () => {
  const base = {
    userId: 'u1',
    threadId: 't1',
    conversationId: 'c1',
    summary: '## 对话摘要',
    tokenCount: 10,
  };

  it('advisory lock 未获取：丢弃结果，不读也不写', async () => {
    const tx = txMock({ locked: false });
    const { service } = makeService(tx);

    const result = await service.persist({
      ...base,
      coveredMessageCount: 10,
      messagesLength: 10,
    });

    expect(result).toEqual({ written: false, reason: 'locked' });
    expect(tx.aiMemorySummary.findUnique).not.toHaveBeenCalled();
    expect(tx.aiMemorySummary.create).not.toHaveBeenCalled();
  });

  it('已覆盖 >= 新游标：not_advanced，不执行更新', async () => {
    const tx = txMock({
      existing: { id: 's1', coveredMessageCount: 20 },
    });
    const { service } = makeService(tx);

    const result = await service.persist({
      ...base,
      coveredMessageCount: 15,
      messagesLength: 30,
    });

    expect(result).toEqual({
      written: false,
      reason: 'not_advanced',
      coveredMessageCount: 20,
    });
    expect(tx.aiMemorySummary.updateMany).not.toHaveBeenCalled();
  });

  it('条件更新 0 行：别的实例已推进，丢弃本次结果', async () => {
    const tx = txMock({
      existing: { id: 's1', coveredMessageCount: 10 },
      updateCount: 0,
    });
    const { service } = makeService(tx);

    const result = await service.persist({
      ...base,
      coveredMessageCount: 15,
      messagesLength: 30,
    });

    expect(result).toEqual({
      written: false,
      reason: 'not_advanced',
      coveredMessageCount: 10,
    });
    expect(tx.aiMemorySummary.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', coveredMessageCount: { lt: 15 } },
      data: expect.any(Object),
    });
  });

  it('前进的写入者：条件更新 1 行生效', async () => {
    const tx = txMock({
      existing: { id: 's1', coveredMessageCount: 10 },
      updateCount: 1,
    });
    const { service } = makeService(tx);

    const result = await service.persist({
      ...base,
      coveredMessageCount: 15,
      messagesLength: 30,
    });

    expect(result.written).toBe(true);
    expect(result.coveredMessageCount).toBe(15);
  });

  it('游标越界（删除消息/回滚）：按当前消息总数截断并告警', async () => {
    const tx = txMock({
      existing: { id: 's1', coveredMessageCount: 20 },
      updateCount: 1,
    });
    const { service } = makeService(tx);

    const result = await service.persist({
      ...base,
      coveredMessageCount: 20,
      messagesLength: 12,
    });

    expect(result).toEqual({
      written: true,
      clamped: true,
      coveredMessageCount: 12,
    });
    expect(tx.aiMemorySummary.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', coveredMessageCount: { gt: 12 } },
      data: expect.objectContaining({ coveredMessageCount: 12 }),
    });
  });

  it('generateAndSave 遇越界时记 clamped 指标', async () => {
    invokeMock.mockResolvedValue({ content: nineSections('回滚') });
    const tx = txMock({
      existing: { id: 's1', coveredMessageCount: 20 },
      updateCount: 1,
    });
    const { service } = makeService(tx);

    const result = await service.generateAndSave({
      userId: 'u1',
      threadId: 't1',
      conversationId: 'c1',
      messages: [
        { type: 'human', content: '删消息后的新对话' },
        { type: 'ai', content: '好的' },
      ],
      previous: loaded({ coveredMessageCount: 20 }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.written).toBe(true);
    expect(renderMetrics()).toContain('ai_summary_cursor_clamped_total 1');
  });
});

// ── 读取与失败标记 ──────────────────────────────────────────

describe('loadForThread / recordFailure', () => {
  function row(overrides: Record<string, any> = {}) {
    return {
      summary: '可用摘要',
      coveredMessageCount: 6,
      coveredToSeqId: 9,
      tokenCount: 12,
      updatedAt: new Date('2026-12-01T00:00:00Z'),
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 60_000),
      ...overrides,
    };
  }

  it('ACTIVE 且未过期才返回；FAILED / 空内容 / 过期都返回 null', async () => {
    const active = makeService(txMock(), row());
    await expect(active.service.loadForThread('u1', 't1')).resolves.toEqual(
      expect.objectContaining({ coveredMessageCount: 6, coveredToSeqId: 9 }),
    );

    const failed = makeService(txMock(), row({ status: 'FAILED' }));
    await expect(failed.service.loadForThread('u1', 't1')).resolves.toBeNull();

    const empty = makeService(txMock(), row({ summary: '  ' }));
    await expect(empty.service.loadForThread('u1', 't1')).resolves.toBeNull();

    const expired = makeService(
      txMock(),
      row({ expiresAt: new Date(Date.now() - 1_000) }),
    );
    await expect(expired.service.loadForThread('u1', 't1')).resolves.toBeNull();
  });

  it('已有行：只写 lastErrorCode，不覆盖可用摘要', async () => {
    const tx = txMock();
    const { service, prisma } = makeService(tx, { id: 's1', summary: 'ok' });

    await service.recordFailure({ userId: 'u1', threadId: 't1' }, 'timeout');

    expect(prisma.aiMemorySummary.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { lastErrorCode: 'timeout' },
    });
    expect(prisma.aiMemorySummary.create).not.toHaveBeenCalled();
  });

  it('无行：写 FAILED 空摘要行作为管理端空态依据', async () => {
    const tx = txMock();
    const { service, prisma } = makeService(tx, null);

    await service.recordFailure(
      { userId: 'u1', threadId: 't1', conversationId: 'c1' },
      'parse_failed',
    );

    expect(prisma.aiMemorySummary.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'u1',
        threadId: 't1',
        conversationId: 'c1',
        summary: '',
        status: SUMMARY_STATUS.FAILED,
        lastErrorCode: 'parse_failed',
      }),
    });
  });
});

// ── 观测 ────────────────────────────────────────────────────

describe('观测指标 · 名称与无正文', () => {
  it('注入计数与覆盖率滞后可渲染，指标集合齐全', () => {
    const { service } = makeService(txMock());

    service.recordInjected('chat');
    service.recordCoverageLag(10, loaded({ coveredToSeqId: 3 }));

    const text = renderMetrics();
    expect(text).toContain('ai_summary_injected_total{path="chat"} 1');
    expect(text).toContain('ai_summary_coverage_lag_messages 7');
    expect(text).toContain('ai_summary_generated_total');
    expect(text).toContain('ai_summary_failed_total');
    expect(text).toContain('ai_summary_cursor_clamped_total');
  });

  it('覆盖率滞后不会出现负数', () => {
    const { service } = makeService(txMock());

    service.recordCoverageLag(2, loaded({ coveredToSeqId: 9 }));

    expect(renderMetrics()).toContain('ai_summary_coverage_lag_messages 0');
  });
});
