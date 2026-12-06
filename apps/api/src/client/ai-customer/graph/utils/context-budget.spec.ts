import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import { z } from 'zod';
import {
  assembleAgentContext,
  estimateToolsTokens,
  fitTextSegments,
  reportContextBudget,
  truncateLongToolResults,
  truncateTextToTokenBudget,
  type ContextBudgetReport,
} from './context-budget';
import {
  formatContextSummary,
  safeEstimateMessages,
  safeEstimateText,
  safeEstimateTokens,
} from './context-manager';
import { CONTEXT_BUDGET_PROFILES } from '@api/client/ai-customer/graph/constants';

function human(content: string) {
  return { type: 'human', content };
}

function ai(content: string) {
  return { type: 'ai', content };
}

function makeLogger() {
  return { log: jest.fn(), warn: jest.fn() };
}

describe('safeEstimateTokens · 保守回退', () => {
  it('正常消息得到有限的估算值', () => {
    const estimate = safeEstimateTokens(human('hello'));
    expect(Number.isFinite(estimate.tokens)).toBe(true);
    expect(estimate.tokens).toBeGreaterThan(0);
    expect(estimate.fallback).toBe(false);
  });

  it('循环引用时回退到保守估算且不抛错', () => {
    const circular: any = { name: 'loop' };
    circular.self = circular;
    const estimate = safeEstimateTokens({
      type: 'ai',
      content: '',
      additional_kwargs: circular,
    });

    expect(estimate.fallback).toBe(true);
    expect(Number.isFinite(estimate.tokens)).toBe(true);
  });

  it('读取字段直接抛错时仍返回有限值', () => {
    const broken = {
      type: 'human',
      get content(): string {
        throw new Error('boom');
      },
    };
    const estimate = safeEstimateTokens(broken);

    expect(estimate.fallback).toBe(true);
    expect(Number.isFinite(estimate.tokens)).toBe(true);
  });

  it('safeEstimateMessages 汇总并标记回退', () => {
    const circular: any = {};
    circular.self = circular;
    const result = safeEstimateMessages([
      human('ok'),
      { type: 'ai', content: '', additional_kwargs: circular },
    ]);

    expect(result.fallback).toBe(true);
    expect(result.tokens).toBeGreaterThan(0);
  });
});

describe('assembleAgentContext · 裁剪顺序与保护项', () => {
  it('最旧组先裁，最近 6 条与工具对保留', () => {
    const padding = 'p'.repeat(1000);
    const messages: any[] = [];
    for (let i = 0; i < 30; i += 1) {
      messages.push(human(`old-user-${i}-${padding}`));
      messages.push(ai(`old-ai-${i}-${padding}`));
    }
    messages.push({
      type: 'ai',
      content: '',
      tool_calls: [{ name: 'getWalletBalance', args: {}, id: 'call_1' }],
    });
    messages.push({ type: 'tool', content: 'balance=1', tool_call_id: 'call_1' });

    const assembled = assembleAgentContext({
      path: 'react',
      systemPrompt: 'system prompt',
      history: messages,
    });

    const history = assembled.history as any[];
    const contents = history.map((message) => String(message.content));
    expect(contents.join('\n')).not.toContain('old-user-0-');

    // 最近 6 条原文（含工具对）保留，且工具结果不孤立。
    expect(contents.join('\n')).toContain('old-user-29-');
    expect(contents.join('\n')).toContain('balance=1');
    const toolIndex = history.findIndex((message) => message.type === 'tool');
    expect(toolIndex).toBeGreaterThan(0);
    expect(history[toolIndex - 1].tool_calls[0].id).toBe('call_1');

    expect(assembled.report.trimmedGroups).toBeGreaterThan(0);
    expect(assembled.report.estimatedInputTokens).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.react.inputTokenBudget -
        CONTEXT_BUDGET_PROFILES.react.safetyMargin,
    );
  });

  it('动作上下文属于保护项，超预算也不截断；记忆超预算才截断', () => {
    const action = 'a'.repeat(20_000);
    const memory = 'm'.repeat(20_000);
    const assembled = assembleAgentContext({
      path: 'react',
      systemPrompt: 'system',
      injections: [
        { kind: 'action', content: action },
        { kind: 'memory', content: memory },
      ],
      history: [],
    });

    const injected = assembled.injections.find((item) => item.kind === 'action');
    expect(injected?.content).toBe(action);
    expect(assembled.report.segments.memory).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.react.segmentBudgets.memory,
    );
    expect(assembled.report.trimmedSegments).toBeGreaterThan(0);
  });

  it('保护项本身超预算时标记 exceeded 而不是抛错', () => {
    const assembled = assembleAgentContext({
      path: 'react',
      systemPrompt: 's'.repeat(200_000),
      history: [human('hi')],
    });

    expect(assembled.report.exceeded).toBe(true);
    expect(assembled.history).toHaveLength(1);
  });

  it('system + 工具定义超过分段上限时也标记 exceeded', () => {
    const assembled = assembleAgentContext({
      path: 'react',
      systemPrompt: 's'.repeat(10_000),
      history: [],
    });
    const segments = assembled.report.segments.system + assembled.report.segments.tools;

    expect(segments).toBeGreaterThan(
      CONTEXT_BUDGET_PROFILES.react.segmentBudgets.systemAndTools,
    );
    // 总量还没到输入预算，超限信号只来自保护项分段上限。
    expect(assembled.report.estimatedInputTokens).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.react.inputTokenBudget -
        CONTEXT_BUDGET_PROFILES.react.safetyMargin,
    );
    expect(assembled.report.exceeded).toBe(true);
  });

  it('摘要超预算截断后仍保留 pendingConfirm', () => {
    const slots: Record<string, string> = {};
    for (let i = 0; i < 200; i += 1) {
      slots[`slot_${i}`] = 'x'.repeat(40);
    }
    const summary = formatContextSummary(
      { activeEntity: 'x', slots, corrections: [], unresolved: [] } as any,
      { action: 'withdraw' },
    );
    const assembled = assembleAgentContext({
      path: 'react',
      systemPrompt: 's',
      injections: [{ kind: 'summary', content: summary }],
      history: [],
    });

    expect(assembled.report.trimmedSegments).toBeGreaterThan(0);
    expect(assembled.injections[0].content).toContain(
      'pendingConfirm: withdraw',
    );
  });
});

describe('estimateToolsTokens', () => {
  it('按真实 JSON Schema 展开 Zod 字段，避免系统性低估', () => {
    const bare = estimateToolsTokens([
      { name: 'getBalance', description: 'balance' },
    ]);
    const withSchema = estimateToolsTokens([
      {
        name: 'getBalance',
        description: 'balance',
        schema: z.object({
          userId: z.string().describe('用户 ID'),
          amount: z.number().describe('提现金额'),
        }),
      },
    ]);

    expect(withSchema.tokens).toBeGreaterThan(bare.tokens + 10);
  });
});

describe('fitTextSegments', () => {
  it('保护型分段不截断，可裁剪分段受预算约束', () => {
    const action = 'a'.repeat(20_000);
    const fitted = fitTextSegments({
      path: 'general_chat',
      segments: [
        { kind: 'action', content: action },
        { kind: 'history', content: 'h'.repeat(20_000) },
      ],
    });

    expect(fitted.segments.find((s) => s.kind === 'action')?.content).toBe(
      action,
    );
    expect(fitted.report.segments.history).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.general_chat.segmentBudgets.history,
    );
    expect(fitted.report.trimmedSegments).toBeGreaterThan(0);
  });
});

describe('truncateTextToTokenBudget', () => {
  it('找不到边界时按字符硬切并追加标记', () => {
    const result = truncateTextToTokenBudget('x'.repeat(10_000), 100);
    expect(result.truncated).toBe(true);
    expect(result.text.endsWith('…[truncated]')).toBe(true);
    expect(safeEstimateText(result.text).tokens).toBeLessThanOrEqual(100);
  });

  it('空字符串保持为空，不产生占位内容', () => {
    expect(truncateTextToTokenBudget('', 100)).toEqual({
      text: '',
      truncated: false,
    });
  });

  it('未超预算时原样返回', () => {
    expect(truncateTextToTokenBudget('short', 100)).toEqual({
      text: 'short',
      truncated: false,
    });
  });
});

describe('truncateLongToolResults', () => {
  it('只截断超长工具结果并保留 tool_call_id', () => {
    const result = truncateLongToolResults(
      [
        human('hi'),
        { type: 'tool', content: 'y'.repeat(10_000), tool_call_id: 'call_9' },
      ],
      100,
    );

    expect(result.truncatedCount).toBe(1);
    expect(result.freedTokens).toBeGreaterThan(0);
    expect(result.messages[0]).toEqual(
      expect.objectContaining({ content: 'hi' }),
    );
    expect(result.messages[1].tool_call_id).toBe('call_9');
    expect(String(result.messages[1].content)).toContain('…[truncated]');
  });
});

describe('reportContextBudget · 指标与日志', () => {
  const report: ContextBudgetReport = {
    path: 'react',
    inputTokenBudget: 100,
    outputReserve: 10,
    segments: {
      system: 10,
      tools: 5,
      task: 0,
      action: 1,
      memory: 2,
      summary: 0,
      history: 3,
      turn: 0,
    },
    estimatedInputTokens: 21,
    trimmedGroups: 2,
    trimmedSegments: 1,
    trimmedTokens: 20,
    fallbackUsed: true,
    exceeded: true,
  };

  beforeEach(() => resetMetricsForTest());

  it('六个上下文指标都出现在渲染结果中', () => {
    reportContextBudget(report, makeLogger() as any);
    const text = renderMetrics();

    expect(text).toContain('ai_context_tokens_total{path="react",segment="system"} 10');
    expect(text).toContain('ai_context_trim_total{path="react",reason="budget"} 1');
    expect(text).toContain('ai_context_trimmed_groups_total 2');
    expect(text).toContain('ai_context_trimmed_tokens_total 20');
    expect(text).toContain('ai_context_estimate_fallback_total{path="react"} 1');
    expect(text).toContain('ai_context_budget_exceeded_total{path="react"} 1');
  });

  it('日志只含计数与枚举，不含正文', () => {
    const logger = makeLogger();
    reportContextBudget(report, logger as any);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    const line = logger.warn.mock.calls[0][0] as string;
    const parsed = JSON.parse(line);

    expect(parsed).toEqual({
      event: 'context.budget',
      path: 'react',
      segments: report.segments,
      estimatedInputTokens: report.estimatedInputTokens,
      inputTokenBudget: report.inputTokenBudget,
      trimmedGroups: report.trimmedGroups,
      trimmedSegments: report.trimmedSegments,
      trimmedTokens: report.trimmedTokens,
      fallbackUsed: report.fallbackUsed,
      exceeded: report.exceeded,
    });
    expect(line).not.toContain('用户');
    expect(line).not.toContain('message');
  });

  it('未超限时走普通日志', () => {
    const logger = makeLogger();
    reportContextBudget(
      { ...report, exceeded: false, fallbackUsed: false },
      logger as any,
    );

    expect(logger.log).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
