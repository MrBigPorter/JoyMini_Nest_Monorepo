import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import { CONTEXT_BUDGET_PROFILES } from '@api/client/ai-customer/graph/constants';
import { runStandardAgent } from './agent-factory';

jest.mock('@api/client/ai-customer/graph/llm-factory', () => {
  const createModel = jest.fn(() => ({ bindTools: jest.fn(() => ({})) }));
  return { createLLM: createModel, createLlmFromConfig: createModel };
});

jest.mock('@api/client/ai-customer/graph/agents/agent-runner', () => ({
  runAgentLoop: jest.fn(async () => ({
    content: 'ok',
    currentMessages: [],
    agentSteps: [],
    totalToolCalls: 0,
    iterations: 1,
    lastToolCallInfo: null,
    pendingToolCall: null,
  })),
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  runAgentLoop,
} = require('@api/client/ai-customer/graph/agents/agent-runner');

const promptConfig = {
  role: 'You are wallet assistant.',
  domainName: 'wallet',
  workflow: 'Collect info.',
  examples: 'User: balance',
  scopeRestriction: { domain: 'wallet', handles: ['balance'], outside: [] },
  flowContext: true,
};

function makeRegistry() {
  return {
    getToolsByTag: jest.fn((tag: string) =>
      tag === 'flow'
        ? [{ name: 'updateFlowData' }, { name: 'updateFlowStatus' }]
        : [{ name: 'getWalletBalance' }],
    ),
    getWriteToolNames: jest.fn(() => []),
    getCapability: jest.fn(() => ({ kind: 'read' })),
  };
}

function makeLogger() {
  return { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function human(content: string) {
  return { type: 'human', content };
}

function ai(content: string) {
  return { type: 'ai', content };
}

function agentInput(overrides: Record<string, any> = {}) {
  return {
    userId: 'u1',
    messages: [] as any[],
    promptConfig: promptConfig as any,
    tag: 'wallet',
    agentName: 'wallet',
    llmConfig: {} as any,
    registry: makeRegistry() as any,
    logger: makeLogger() as any,
    ...overrides,
  };
}

function lastLoopInitialMessages(): any[] {
  return (runAgentLoop as jest.Mock).mock.calls[
    (runAgentLoop as jest.Mock).mock.calls.length - 1
  ][0].initialMessages;
}

describe('runStandardAgent · 分段预算', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetMetricsForTest();
  });

  it('长历史按预算裁剪，system/动作上下文/最近消息/工具对保留', async () => {
    const padding = 'a'.repeat(1000);
    const messages: any[] = [];
    for (let i = 0; i < 30; i += 1) {
      messages.push(human(`old-user-${i}-${padding}`));
      messages.push(ai(`old-ai-${i}-${padding}`));
    }
    // 中段放一组工具调用与结果，验证不会被拆开。
    messages.splice(
      10,
      0,
      {
        type: 'ai',
        content: '',
        tool_calls: [{ name: 'getWalletBalance', args: {}, id: 'call_1' }],
      },
      { type: 'tool', content: 'balance=100', tool_call_id: 'call_1' },
    );

    const logger = makeLogger();
    const result = await runStandardAgent(
      agentInput({
        messages,
        logger,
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

    const profile = CONTEXT_BUDGET_PROFILES.react;
    expect(result.contextBudgetReport.path).toBe('react');
    expect(result.contextBudgetReport.estimatedInputTokens).toBeLessThanOrEqual(
      profile.inputTokenBudget - profile.safetyMargin,
    );
    expect(result.contextBudgetReport.trimmedGroups).toBeGreaterThan(0);

    const initialMessages = lastLoopInitialMessages();
    expect(String(initialMessages[0].content)).toContain(
      'You are wallet assistant',
    );
    const injectedText = initialMessages
      .filter((message) => message.type !== 'human' && message.type !== 'ai' && message.type !== 'tool')
      .map((message) => String(message.content))
      .join('\n');
    expect(injectedText).toContain('lastAction: withdraw');

    // 最近 6 条原文必须保留。
    const historyText = initialMessages
      .map((message) => String(message.content))
      .join('\n');
    expect(historyText).toContain('old-user-29');
    expect(historyText).toContain('old-ai-29');

    // 工具结果不能变成孤立的首条消息。
    const firstToolIndex = initialMessages.findIndex(
      (message) => message.type === 'tool',
    );
    if (firstToolIndex >= 0) {
      expect(firstToolIndex).toBeGreaterThan(0);
      const before = initialMessages[firstToolIndex - 1];
      expect(
        Array.isArray(before.tool_calls) &&
          before.tool_calls.some(
            (call: any) => call.id === initialMessages[firstToolIndex].tool_call_id,
          ),
      ).toBe(true);
    }
    expect(result.contextMessagesCount).toBeGreaterThan(0);
  });

  it('估算器抛错时回退保守估算并继续', async () => {
    const circular: any = { name: 'loop' };
    circular.self = circular;
    const messages = [
      human('帮我查余额'),
      { type: 'ai', content: 'ok', additional_kwargs: circular },
    ];

    const result = await runStandardAgent(agentInput({ messages }));

    expect(result.contextBudgetReport.fallbackUsed).toBe(true);
    expect(Number.isFinite(result.contextBudgetReport.estimatedInputTokens)).toBe(
      true,
    );
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
    expect(renderMetrics()).toContain(
      'ai_context_estimate_fallback_total{path="react"} 1',
    );
  });

  it('保护项本身超预算时记录超限并继续', async () => {
    const result = await runStandardAgent(
      agentInput({
        messages: [human('hi')],
        promptConfig: { ...promptConfig, role: 'x'.repeat(200_000) } as any,
      }),
    );

    expect(result.contextBudgetReport.exceeded).toBe(true);
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
    expect(renderMetrics()).toContain(
      'ai_context_budget_exceeded_total{path="react"} 1',
    );
  });

  it('每轮上报分段指标与结构化日志，日志不含正文', async () => {
    const secret = '这是一段不应出现在日志里的用户原话';
    const logger = makeLogger();
    await runStandardAgent(
      agentInput({
        messages: [human(secret), ai('收到')],
        logger,
      }),
    );

    const text = renderMetrics();
    expect(text).toContain('ai_context_tokens_total{path="react",segment="history"}');
    expect(text).toContain('ai_context_tokens_total{path="react",segment="system"}');

    expect(logger.log).toHaveBeenCalledTimes(1);
    const line = logger.log.mock.calls[0][0] as string;
    const parsed = JSON.parse(line);
    expect(parsed.event).toBe('context.budget');
    expect(parsed.path).toBe('react');
    expect(typeof parsed.segments.history).toBe('number');
    expect(line).not.toContain(secret);
  });
});
