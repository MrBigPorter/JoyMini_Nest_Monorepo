import { handleEventStream } from './ai-stream.handler';
import {
  getRequestUserId,
  getTraceId,
  runWithTrace,
} from '@api/common/logger/trace-context';

/**
 * 锁住 Agent 运行时边界的上下文传递：
 * handleEventStream 必须在进入 LangGraph 之前绑定 userId，
 * 并且不能把外层已有的 traceId 冲掉。
 */
describe('ai-stream.handler 请求上下文', () => {
  const registry = {
    getDisplayName: jest.fn().mockReturnValue('Fake Tool'),
  } as any;
  const gateway = {
    dispatchToConversation: jest.fn(),
  } as any;
  const callbacks = { onToken: jest.fn(), onStep: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('工具执行时能读到 userId，且保留外层 traceId', async () => {
    const seen: Array<{ userId?: string; traceId?: string }> = [];

    const graph = {
      // 用 async generator 模拟 LangGraph streamEvents：
      // 生成器体在 next() 时才执行，正好覆盖"上下文是否跨迭代传递"。
      streamEvents: () =>
        (async function* () {
          seen.push({ userId: getRequestUserId(), traceId: getTraceId() });
          yield {
            event: 'on_tool_start',
            data: {},
            name: 'fakeTool',
            metadata: { langgraph_node: 'orchestrator' },
            run_id: 'run-1',
          };
          yield {
            event: 'on_tool_end',
            data: {},
            name: 'fakeTool',
            metadata: { langgraph_node: 'orchestrator' },
            run_id: 'run-1',
          };
        })(),
    };

    await runWithTrace('trace-1', () =>
      handleEventStream(
        graph as any,
        'thread-1',
        'hello',
        'user-42',
        undefined,
        undefined,
        undefined,
        registry,
        gateway,
        callbacks,
      ),
    );

    expect(seen).toEqual([{ userId: 'user-42', traceId: 'trace-1' }]);
  });

  it('把 AbortSignal 作为 RunnableConfig.signal 传给 LangGraph', async () => {
    const controller = new AbortController();
    let captured: any;

    const graph = {
      streamEvents: jest.fn(async (_input: any, config: any) => {
        captured = config;
        return (async function* () {
          yield {
            event: 'on_chat_model_end',
            data: {},
            name: 'fakeModel',
            metadata: { langgraph_node: 'orchestrator' },
            run_id: 'run-1',
          };
        })();
      }),
    };

    await handleEventStream(
      graph as any,
      'thread-1',
      'hello',
      'user-42',
      undefined,
      undefined,
      undefined,
      registry,
      gateway,
      callbacks,
      [],
      controller.signal,
    );

    expect(captured.version).toBe('v2');
    expect(captured.configurable).toEqual({ thread_id: 'thread-1' });
    // 关键断言：signal 必须原样出现在 streamEvents 的 config 上
    expect(captured.signal).toBe(controller.signal);
  });

  it('signal 已 abort 时不再消费事件（兜底停止）', async () => {
    const controller = new AbortController();
    controller.abort();

    const graph = {
      streamEvents: jest.fn(async () =>
        (async function* () {
          yield {
            event: 'on_chat_model_stream',
            data: { chunk: { content: 'should-not-arrive' } },
            name: 'fakeModel',
            metadata: { langgraph_node: 'orchestrator' },
            run_id: 'run-1',
          };
        })(),
      ),
    };

    await handleEventStream(
      graph as any,
      'thread-1',
      'hello',
      'user-42',
      undefined,
      undefined,
      undefined,
      registry,
      gateway,
      callbacks,
      [],
      controller.signal,
    );

    expect(callbacks.onToken).not.toHaveBeenCalled();
    expect(gateway.dispatchToConversation).not.toHaveBeenCalled();
  });

  it('收集工具 span：成功与失败各一条，参数脱敏', async () => {
    const graph = {
      streamEvents: () =>
        (async function* () {
          yield {
            event: 'on_tool_start',
            data: { input: { phone: '09991234567' } },
            name: 'sendOtp',
            metadata: { langgraph_node: 'wallet' },
            run_id: 'run-ok',
          };
          yield {
            event: 'on_tool_end',
            data: { output: '{"ok":true,"data":{}}' },
            name: 'sendOtp',
            metadata: { langgraph_node: 'wallet' },
            run_id: 'run-ok',
          };
          yield {
            event: 'on_tool_start',
            data: { input: { couponId: 'c1' } },
            name: 'claimCoupon',
            metadata: { langgraph_node: 'coupon' },
            run_id: 'run-fail',
          };
          yield {
            event: 'on_tool_end',
            data: { output: 'Error: sold out' },
            name: 'claimCoupon',
            metadata: { langgraph_node: 'coupon' },
            run_id: 'run-fail',
          };
        })(),
    };

    const summary = await handleEventStream(
      graph as any,
      'thread-1',
      'hello',
      'user-42',
      undefined,
      undefined,
      undefined,
      registry,
      gateway,
      callbacks,
    );

    expect(summary.toolSpans).toHaveLength(2);
    expect(summary.toolSpans![0]).toMatchObject({
      name: 'sendOtp',
      status: 'OK',
    });
    expect(summary.toolSpans![0].argsSummary).not.toContain('09991234567');
    expect(summary.toolSpans![1]).toMatchObject({
      name: 'claimCoupon',
      status: 'ERROR',
    });
  });

  it('工具 span 落返回 payload，工具抛错走 on_tool_error 记 ERROR span', async () => {
    const graph = {
      streamEvents: () =>
        (async function* () {
          yield {
            event: 'on_tool_start',
            data: { input: { orderNo: 'ORD-1' } },
            name: 'queryOrder',
            metadata: { langgraph_node: 'orderAgent' },
            run_id: 'run-ok',
          };
          yield {
            event: 'on_tool_end',
            data: { output: '{"ok":true,"data":{"orderNo":"ORD-1"}}' },
            name: 'queryOrder',
            metadata: { langgraph_node: 'orderAgent' },
            run_id: 'run-ok',
          };
          yield {
            event: 'on_tool_start',
            data: { input: { phone: '09991234567' } },
            name: 'sendOtp',
            metadata: { langgraph_node: 'wallet' },
            run_id: 'run-err',
          };
          yield {
            event: 'on_tool_error',
            data: { error: 'Error: sms provider down 09991234567' },
            name: 'sendOtp',
            metadata: { langgraph_node: 'wallet' },
            run_id: 'run-err',
          };
        })(),
    };

    const summary = await handleEventStream(
      graph as any,
      'thread-1',
      'hello',
      'user-42',
      undefined,
      undefined,
      undefined,
      registry,
      gateway,
      callbacks,
    );

    expect(summary.toolSpans).toHaveLength(2);
    expect(summary.toolSpans![0]).toMatchObject({
      name: 'queryOrder',
      status: 'OK',
      node: 'orderAgent',
    });
    expect(summary.toolSpans![0].outputSummary).toContain('ORD-1');
    expect(summary.toolSpans![1]).toMatchObject({
      name: 'sendOtp',
      status: 'ERROR',
      node: 'wallet',
    });
    expect(summary.toolSpans![1].error).not.toContain('09991234567');
  });

  it('LLM span 落输入 prompt/上下文与输出，含工具调用与 usage', async () => {
    const graph = {
      streamEvents: () =>
        (async function* () {
          yield {
            event: 'on_chat_model_start',
            data: {
              input: {
                model: 'deepseek-chat',
                messages: [
                  { _getType: () => 'system', content: '你是客服' },
                  { _getType: () => 'human', content: '查手机号 09991234567' },
                ],
              },
            },
            name: 'ChatOpenAI',
            metadata: { langgraph_node: 'orderAgent' },
            run_id: 'run-llm',
            tags: [],
          };
          yield {
            event: 'on_chat_model_end',
            data: {
              input: {
                messages: [
                  { _getType: () => 'system', content: '你是客服' },
                  { _getType: () => 'human', content: '查手机号 09991234567' },
                ],
              },
              output: {
                content: '',
                tool_calls: [{ name: 'queryOrder', args: { orderNo: 'ORD-1' } }],
                usage_metadata: {
                  input_tokens: 12,
                  output_tokens: 3,
                  total_tokens: 15,
                },
                response_metadata: { model_name: 'deepseek-chat' },
              },
            },
            name: 'ChatOpenAI',
            metadata: { langgraph_node: 'orderAgent' },
            run_id: 'run-llm',
            tags: [],
          };
        })(),
    };

    const summary = await handleEventStream(
      graph as any,
      'thread-1',
      'hello',
      'user-42',
      undefined,
      undefined,
      undefined,
      registry,
      gateway,
      callbacks,
    );

    expect(summary.llmSpans).toHaveLength(1);
    const span = summary.llmSpans![0];
    expect(span).toMatchObject({
      name: 'ChatOpenAI',
      status: 'OK',
      model: 'deepseek-chat',
      node: 'orderAgent',
      promptTokens: 12,
      completionTokens: 3,
      totalTokens: 15,
    });
    expect(span.messages).toHaveLength(2);
    expect(span.messages[0]).toMatchObject({ role: 'system', content: '你是客服' });
    expect(span.messages[1]).toMatchObject({ role: 'user' });
    expect(span.messages[1].content).not.toContain('09991234567');
    expect(span.toolCalls).toEqual([
      { name: 'queryOrder', argsSummary: '{"orderNo":"ORD-1"}' },
    ]);
  });

  it('属性抽取的 token 不进入用户可见流，usage 仍照常记账', async () => {
    const graph = {
      streamEvents: () =>
        (async function* () {
          yield {
            event: 'on_chat_model_stream',
            data: { chunk: { content: '{"attributes":' } },
            name: 'fakeModel',
            metadata: { langgraph_node: 'orchestrator' },
            run_id: 'run-extract',
            tags: ['attribute-extraction'],
          };
          yield {
            event: 'on_chat_model_end',
            data: {
              output: {
                usage_metadata: {
                  input_tokens: 10,
                  output_tokens: 5,
                  total_tokens: 15,
                },
              },
            },
            name: 'fakeModel',
            metadata: { langgraph_node: 'orchestrator' },
            run_id: 'run-extract',
            tags: ['attribute-extraction'],
          };
          yield {
            event: 'on_chat_model_stream',
            data: { chunk: { content: '您好，' } },
            name: 'fakeModel',
            metadata: { langgraph_node: 'orchestrator' },
            run_id: 'run-answer',
          };
        })(),
    };

    const summary = await handleEventStream(
      graph as any,
      'thread-1',
      'hello',
      'user-42',
      undefined,
      undefined,
      undefined,
      registry,
      gateway,
      callbacks,
    );

    // 抽取 token 被过滤，只有正常回答的 token 推给用户
    expect(callbacks.onToken).toHaveBeenCalledTimes(1);
    expect(callbacks.onToken).toHaveBeenCalledWith('您好，');
    // end 事件不过滤：usage 仍计入
    expect(summary.totalTokens).toBe(15);
  });
});
