// 把上限调低，才能在单测里快速触顶（真实值 6 轮）。
jest.mock('@api/client/ai-customer/graph/constants', () => ({
  MAX_ITERATIONS: 2,
}));

import { runAgentLoop } from './agent-runner';

const logger = {
  log: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
} as any;

const toolCall = (name: string) => ({
  type: 'ai',
  content: '',
  tool_calls: [{ name, args: { query: 'x' }, id: 'call-1' }],
});

describe('runAgentLoop 迭代触顶', () => {
  it('达到上限仍有工具调用：停止循环并标记 maxIterationsReached', async () => {
    const llm = { invoke: jest.fn(async () => toolCall('lookup')) };
    const tool = { name: 'lookup', invoke: jest.fn(async () => 'ok') };

    const result = await runAgentLoop({
      llmWithTools: llm as any,
      initialMessages: [{ role: 'system', content: 'sys' }],
      tools: [tool] as any,
      agentName: 'test',
      logger,
    });

    expect(llm.invoke).toHaveBeenCalledTimes(2);
    expect(tool.invoke).toHaveBeenCalledTimes(2);
    expect(result.iterations).toBe(2);
    expect(result.maxIterationsReached).toBe(true);
    // 每一步也要带标记，多 agent 轮次才能定位是哪个 agent 触顶
    expect(result.agentSteps[0].maxIterationsReached).toBe(true);
    // 触顶时不能把工具 JSON 当回复
    expect(result.content).toBe('');
  });

  it('模型在限额内给出最终回答：不标记触顶', async () => {
    const llm = {
      invoke: jest
        .fn()
        .mockResolvedValueOnce(toolCall('lookup'))
        .mockResolvedValueOnce({ type: 'ai', content: 'done', tool_calls: [] }),
    };
    const tool = { name: 'lookup', invoke: jest.fn(async () => 'ok') };

    const result = await runAgentLoop({
      llmWithTools: llm as any,
      initialMessages: [],
      tools: [tool] as any,
      agentName: 'test',
      logger,
    });

    expect(result.maxIterationsReached).toBe(false);
    expect(result.agentSteps[0].maxIterationsReached).toBe(false);
    expect(result.content).toBe('done');
  });
});
