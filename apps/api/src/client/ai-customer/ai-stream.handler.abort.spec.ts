import { handleEventStream } from './ai-stream.handler';

/**
 * 断连取消：handler 每一轮消费事件前检查 signal.aborted。
 *
 * 覆盖三条契约：
 *   1. 生成中断连 → 停止消费，已推送的 token 保留；
 *   2. 断连后不再累计 token 用量（停在断连点）；
 *   3. 工具执行中断连 → 不写入 on_tool_end 结果。
 */

interface GraphEvent {
  event: string;
  data?: any;
  name?: string;
  metadata?: Record<string, any>;
  run_id?: string;
}

function tokenEvent(content: string, runId = 'model-1'): GraphEvent {
  return {
    event: 'on_chat_model_stream',
    data: { chunk: { content } },
    name: 'model',
    metadata: { langgraph_node: 'agent' },
    run_id: runId,
  };
}

function modelEndEvent(totalTokens: number, runId = 'model-1'): GraphEvent {
  return {
    event: 'on_chat_model_end',
    data: {
      output: {
        usage_metadata: {
          input_tokens: 4,
          output_tokens: totalTokens - 4,
          total_tokens: totalTokens,
        },
      },
    },
    name: 'model',
    metadata: { langgraph_node: 'agent' },
    run_id: runId,
  };
}

function toolStartEvent(tool: string, runId = 'tool-1'): GraphEvent {
  return {
    event: 'on_tool_start',
    data: { input: { orderId: 'o-1' } },
    name: tool,
    metadata: { langgraph_node: 'agent' },
    run_id: runId,
  };
}

function toolEndEvent(tool: string, runId = 'tool-1'): GraphEvent {
  return {
    event: 'on_tool_end',
    data: { output: 'tool-result-should-not-be-written' },
    name: tool,
    metadata: { langgraph_node: 'agent' },
    run_id: runId,
  };
}

function makeGraph(events: GraphEvent[]) {
  return {
    streamEvents: jest.fn(async () =>
      (async function* () {
        for (const event of events) yield event;
      })(),
    ),
  };
}

function makeGraphWithAbortBefore(
  events: GraphEvent[],
  abortAfterYields: number,
  abort: () => void,
) {
  return {
    streamEvents: jest.fn(async () =>
      (async function* () {
        let yielded = 0;
        for (const event of events) {
          if (yielded === abortAfterYields) abort();
          yielded += 1;
          yield event;
        }
      })(),
    ),
  };
}

function makeDeps() {
  const registry = { getDisplayName: jest.fn(() => 'Order Tool') };
  const gateway = { dispatchToConversation: jest.fn() };
  const onToken = jest.fn();
  const onStep = jest.fn();
  return { registry, gateway, onToken, onStep };
}

async function run(
  graph: unknown,
  callbacks: { onToken: (t: string) => void; onStep: (s: string) => void },
  signal: AbortSignal,
) {
  const deps = makeDeps();
  const result = await handleEventStream(
    graph as any,
    'thread-abort',
    'hello',
    'u-1',
    'conv-1',
    'socket',
    {},
    deps.registry as any,
    deps.gateway as any,
    callbacks,
    [],
    signal,
  );
  return { result, ...deps };
}

describe('handleEventStream · 断连取消', () => {
  it('生成中断连：停止消费，已推送 token 保留，后续 token 不再推送', async () => {
    const controller = new AbortController();
    const graph = makeGraph([
      tokenEvent('token-1'),
      tokenEvent('token-2'),
      tokenEvent('token-3'),
    ]);
    const onToken = jest.fn();
    const callbacks = {
      onToken: (token: string) => {
        onToken(token);
        if (token === 'token-2') controller.abort();
      },
      onStep: jest.fn(),
    };

    const { result, gateway } = await run(graph, callbacks, controller.signal);

    expect(onToken.mock.calls.map((call) => call[0])).toEqual([
      'token-1',
      'token-2',
    ]);
    expect(gateway.dispatchToConversation).toHaveBeenCalledTimes(2);
    expect(result.totalTokens).toBe(0);
  });

  it('断连后不再累计用量：token 计数停在断连点', async () => {
    const controller = new AbortController();
    const graph = makeGraph([
      modelEndEvent(10),
      tokenEvent('token-1'),
      modelEndEvent(99, 'model-2'),
    ]);
    const callbacks = {
      onToken: jest.fn(() => controller.abort()),
      onStep: jest.fn(),
    };

    const { result } = await run(graph, callbacks, controller.signal);

    // 断连前完成的模型调用已计数；断连后的事件不再消费
    expect(result.totalTokens).toBe(10);
    expect(result.promptTokens).toBe(4);
    expect(result.completionTokens).toBe(6);
  });

  it('工具执行中断连：不写入 on_tool_end 结果', async () => {
    const controller = new AbortController();
    const graph = makeGraphWithAbortBefore(
      [toolStartEvent('lookup_order'), toolEndEvent('lookup_order')],
      1,
      () => controller.abort(),
    );
    const callbacks = { onToken: jest.fn(), onStep: jest.fn() };

    const { result, gateway } = await run(graph, callbacks, controller.signal);

    expect(result.toolSpans).toEqual([]);
    expect(callbacks.onStep.mock.calls.map((call) => call[0])).toEqual([
      'tool_start',
    ]);
    expect(gateway.dispatchToConversation).toHaveBeenCalledTimes(1);
  });
});
