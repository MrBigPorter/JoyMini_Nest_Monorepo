// ============================================================
// 记忆在四条回答路径中的传播：标准 Agent / 闲聊 / RAG / 合成器
// 对应 spec: ai-customer/agent-memory
//   - 记忆注入必须覆盖所有回答路径
//   - 记忆不得写入会话消息通道
// ============================================================

const invokeMock = jest.fn(async () => ({ content: '好的' }));

jest.mock('@api/client/ai-customer/graph/llm-factory', () => {
  // 模型必须包成 Runnable，pipe 才会真正走 invoke。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { RunnableLambda } = require('@langchain/core/runnables');
  const createModel = jest.fn(() => RunnableLambda.from(invokeMock));
  return { createLLM: createModel, createLlmFromConfig: createModel };
});

import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { createLlmFromConfig } from '@api/client/ai-customer/graph/llm-factory';
import {
  buildAgentInjectedMessages,
  buildAgentInjectedSegments,
} from './agent-factory';
import {
  buildGeneralChatContext,
  handleRagQuery,
  prepareRagContext,
} from './orchestrator-utils/direct-handlers';
import {
  prepareSynthesizerInput,
  synthesizeAnswers,
} from './orchestrator-utils/result-utils';

const createLlmMock = createLlmFromConfig as jest.Mock;
const MEMORY = '## User Memory\n- [preference] language: zh';

function stateWith(memory: string, summary = '', messages: any[] = []) {
  return {
    messages,
    userMemory: memory,
    rollingSummary: summary,
    contextState: undefined,
    pendingConfirm: null,
    intent: 'general_chat',
  } as any;
}

/** 让 mock 模型返回固定回复，并返回可断言的 invoke。 */
function mockChainReply(reply = '好的') {
  invokeMock.mockResolvedValue({ content: reply });
  return invokeMock;
}

function capturedText(invoke: jest.Mock): string {
  const call = invoke.mock.calls[0]?.[0];
  return call == null ? '' : String(call);
}

beforeEach(() => {
  createLlmMock.mockClear();
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({ content: '好的' });
});

describe('标准 Agent 路径', () => {
  it('记忆作为独立 SystemMessage 注入，顺序为 task→action→memory→summary', () => {
    const segments = buildAgentInjectedSegments({
      contextState: {
        activeEntity: 'order#1',
        corrections: [],
        slots: { orderId: '1' },
        unresolved: [],
      } as any,
      actionContext: {
        action: 'withdraw',
        status: 'PENDING',
        expired: false,
        summary: {},
      } as any,
      userMemory: MEMORY,
      rollingSummary: '摘要内容',
    });

    expect(segments.map((segment) => segment.kind)).toEqual([
      'task',
      'action',
      'memory',
      'summary',
    ]);
    const memorySegment = segments.find(
      (segment) => segment.kind === 'memory',
    )!;
    expect(memorySegment.message.content).toBe(MEMORY);
  });

  it('空记忆不产生空注入段', () => {
    const segments = buildAgentInjectedSegments({
      userMemory: '',
      rollingSummary: '摘要内容',
    });
    expect(segments.map((segment) => segment.kind)).toEqual(['summary']);
  });

  it('注入段独立于 state.messages，不会被当成本轮对话', () => {
    const messages = [new HumanMessage('你好')];
    const injected = buildAgentInjectedMessages({ userMemory: MEMORY });
    expect(injected).toHaveLength(1);
    expect(messages).toHaveLength(1);
    expect(messages[0].content).toBe('你好');
  });
});

describe('闲聊路径', () => {
  it('memory → summary → history 顺序拼接，记忆进入上下文', () => {
    const state = stateWith(MEMORY, '滚动摘要', [
      new HumanMessage('上一句'),
      new AIMessage('上一答'),
      new HumanMessage('这一句'),
    ]);

    const { conversationContext } = buildGeneralChatContext(state);

    const memoryIndex = conversationContext.indexOf(MEMORY);
    const summaryIndex = conversationContext.indexOf('滚动摘要');
    const historyIndex = conversationContext.indexOf('User: 上一句');
    expect(memoryIndex).toBeGreaterThanOrEqual(0);
    expect(summaryIndex).toBeGreaterThan(memoryIndex);
    expect(historyIndex).toBeGreaterThan(summaryIndex);
  });

  it('无记忆时上下文仍正常，不出现空段占位', () => {
    const state = stateWith('', '', [
      new HumanMessage('上一句'),
      new AIMessage('上一答'),
      new HumanMessage('这一句'),
    ]);

    const { conversationContext } = buildGeneralChatContext(state);

    expect(conversationContext.startsWith('\n')).toBe(false);
    expect(conversationContext).toContain('User: 上一句');
    expect(conversationContext).not.toContain('User Memory');
  });
});

describe('RAG 路径', () => {
  const chunks = [
    {
      title: '退款政策',
      domain: 'policy',
      priority: 1,
      content: '7 天内可退。',
    },
  ];

  it('文档块与记忆分段返回，记忆同时进入 summary 前部', () => {
    const { documents, memory, summary } = prepareRagContext(
      stateWith(MEMORY, '滚动摘要'),
      chunks as any,
    );

    expect(documents).toContain('退款政策');
    expect(documents).not.toContain('User Memory');
    expect(memory).toBe(MEMORY);
    expect(summary.indexOf(MEMORY)).toBeGreaterThanOrEqual(0);
    expect(summary.indexOf('滚动摘要')).toBeGreaterThan(
      summary.indexOf(MEMORY),
    );
  });

  it('空记忆不产生记忆段', () => {
    const { memory } = prepareRagContext(stateWith(''), chunks as any);
    expect(memory).toBe('');
  });

  it('RAG fallback（检索为空）仍把记忆交给模型', async () => {
    const invoke = mockChainReply('没有找到相关文档，但记得你偏好中文。');
    const rag = {
      retrieve: jest.fn().mockResolvedValue([]),
    } as any;

    const update = await handleRagQuery(
      stateWith(MEMORY, '', [new HumanMessage('有没有退款政策')]),
      { type: 'online', model: 'mock' } as any,
      rag,
    );

    expect(capturedText(invoke)).toContain('language: zh');
    expect(update.messages?.[update.messages.length - 1]?.content).toContain(
      '中文',
    );
  });
});

describe('合成器路径', () => {
  const outputs = [
    { label: 'order', content: '订单已发货。' },
    { label: 'coupon', content: '优惠券明天到期。' },
  ];

  it('记忆独立返回，不混入 Agent 输出正文', () => {
    const prepared = prepareSynthesizerInput(outputs, MEMORY, {
      rollingSummary: '滚动摘要',
    });

    expect(prepared.memory).toBe(MEMORY);
    expect(prepared.agentOutput).not.toContain('User Memory');
    expect(prepared.context.indexOf(MEMORY)).toBeGreaterThanOrEqual(0);
    expect(prepared.context.indexOf('滚动摘要')).toBeGreaterThan(
      prepared.context.indexOf(MEMORY),
    );
  });

  it('空记忆不产生记忆段', () => {
    const prepared = prepareSynthesizerInput(outputs, '', {});
    expect(prepared.memory).toBe('');
  });

  it('多路合成时记忆进入真实 LLM 输入', async () => {
    const invoke = mockChainReply('合成后的回答');
    const result = await synthesizeAnswers(
      { type: 'online', model: 'mock' } as any,
      outputs,
      '帮我查订单和优惠券',
      MEMORY,
    );

    expect(result).toBe('合成后的回答');
    expect(capturedText(invoke)).toContain('language: zh');
    expect(capturedText(invoke)).toContain('订单已发货');
  });

  it('单路输出直接返回正文，不调用 LLM、不拼接记忆', async () => {
    const invoke = mockChainReply();
    const result = await synthesizeAnswers(
      { type: 'online', model: 'mock' } as any,
      [{ label: 'order', content: '订单已发货。' }],
      '我的订单呢',
      MEMORY,
    );

    expect(result).toBe('订单已发货。');
    expect(invoke).not.toHaveBeenCalled();
    expect(result).not.toContain('User Memory');
  });
});
