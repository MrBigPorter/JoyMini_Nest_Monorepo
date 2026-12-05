/**
 * ai-runtime-fallback · 本地故障演练
 *
 * 这份 spec 是任务 6.1 的可执行记录，覆盖四项演练：
 *   1. 主 provider 5xx → 备用 provider 接管
 *   2. 主 provider 超时 → 备用 provider 接管
 *   3. 全部 provider 失败 → 错误上抛，由固定兜底话术接住（不静默返回空回复）
 *   4. checkpointer 初始化失败 → ERROR 告警 + memory-degraded 状态
 *   5. checkpointer 运行中写失败 → 该轮 statePersisted=false
 *   6. 工具循环触顶 → maxIterationsReached 标注
 *
 * 运行：yarn jest src/client/ai-customer/runtime-fallback.drill.spec.ts --runInBand
 */
jest.mock('@api/client/ai-customer/graph/constants', () => ({
  ...jest.requireActual('@api/client/ai-customer/graph/constants'),
  MAX_ITERATIONS: 2,
}));
jest.mock('uuid', () => ({ v4: jest.fn(() => 'test-token') }));
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

import { RunnableLambda } from '@langchain/core/runnables';
import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import { createLlmWithFallback } from '@api/client/ai-customer/graph/llm-factory';
import { runAgentLoop } from '@api/client/ai-customer/graph/agents/agent-runner';
import { handoffReply } from '@api/client/ai-customer/ai-failure-handler';
import {
  createCheckpointWriteTracker,
  runWithCheckpointWrites,
  wrapCheckpointerWithWriteTracking,
} from '@api/client/ai-customer/graph/checkpointer';

// 模块加载时会把 .env 写进 process.env；必须在删除 DATABASE_URL 之前完成，
// 否则 require 会把刚删掉的变量重新填回去。
const { AiCustomerService } = require('./ai-customer.service');

const unused = () => ({}) as any;

function makeService(config: Record<string, string | undefined>) {
  const configService = { get: (key: string) => config[key] } as any;
  return new AiCustomerService(
    configService,
    ...Array.from({ length: 20 }, unused),
  ) as any;
}

const failing = (error: Error) =>
  RunnableLambda.from(async () => {
    throw error;
  });
const serving = (label: string) => RunnableLambda.from(async () => label);

describe('故障演练 · 模型提供方', () => {
  beforeEach(() => resetMetricsForTest());

  it('主 provider 5xx → 备用接管并记录 server_error', async () => {
    const model = createLlmWithFallback(
      failing(Object.assign(new Error('upstream boom'), { status: 503 })),
      serving('served-by-backup'),
      { primaryLabel: 'online:primary', fallbackLabel: 'online:backup' },
    );

    await expect(model.invoke('hi')).resolves.toBe('served-by-backup');
    expect(renderMetrics()).toContain(
      'ai_llm_fallback_total{from="online:primary",reason="server_error",to="online:backup"} 1',
    );
  });

  it('主 provider 超时 → 备用接管并记录 timeout', async () => {
    const timeout = Object.assign(new Error('request timed out'), {
      name: 'APIConnectionTimeoutError',
    });
    const model = createLlmWithFallback(failing(timeout), serving('ok'), {
      primaryLabel: 'online:primary',
      fallbackLabel: 'local:qwen',
    });

    await expect(model.invoke('hi')).resolves.toBe('ok');
    expect(renderMetrics()).toContain(
      'ai_llm_fallback_total{from="online:primary",reason="timeout",to="local:qwen"} 1',
    );
  });

  it('全部 provider 失败 → 错误上抛，固定兜底话术接住本轮', async () => {
    const model = createLlmWithFallback(
      failing(Object.assign(new Error('primary down'), { status: 503 })),
      failing(Object.assign(new Error('backup down'), { status: 502 })),
      { primaryLabel: 'online:primary', fallbackLabel: 'online:backup' },
    );

    // 错误必须冒泡给服务层 → handleStreamError → 固定话术转人工，
    // 而不是在这里静默返回空字符串。
    await expect(model.invoke('hi')).rejects.toThrow('backup down');
    expect(handoffReply('ai_failure', '你好').length).toBeGreaterThan(0);
    expect(renderMetrics()).toContain(
      'ai_llm_fallback_total{from="online:primary",reason="server_error",to="online:backup"} 1',
    );
  });
});

describe('故障演练 · checkpointer', () => {
  beforeEach(() => resetMetricsForTest());

  it('初始化失败高声告警：ERROR + memory-degraded + gauge=1', async () => {
    const original = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;

    try {
      const service = makeService({});
      const error = jest.spyOn(service.logger, 'error').mockImplementation();

      const { mode } = await service.createCheckpointer();

      expect(mode).toBe('memory-degraded');
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('degraded to MemorySaver'),
      );
      expect(renderMetrics()).toContain('ai_checkpointer_degraded 1');
    } finally {
      if (original === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = original;
    }
  });

  it('运行中写入失败 → 该轮 statePersisted=false 且指标 +1', async () => {
    const logger = { error: jest.fn() };
    const saver = wrapCheckpointerWithWriteTracking(
      {
        put: async () => {
          throw new Error('write failed');
        },
        getTuple: async () => 'tuple',
      } as any,
      logger as any,
    );
    const tracker = createCheckpointWriteTracker();

    await expect(
      runWithCheckpointWrites(tracker, () => saver.put('t', {}, {})),
    ).rejects.toThrow('write failed');

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('state not persisted'),
    );
    expect(tracker.statePersisted).toBe(false);
    expect(renderMetrics()).toContain('ai_checkpointer_write_failures_total 1');
    // 非写入方法原样透传
    await expect((saver as any).getTuple()).resolves.toBe('tuple');
  });
});

describe('故障演练 · 推理迭代触顶', () => {
  it('工具循环用满上限 → 停止并标注 maxIterationsReached', async () => {
    const llm = {
      invoke: jest.fn(async () => ({
        type: 'ai',
        content: '',
        tool_calls: [{ name: 'lookup', args: { q: 'x' }, id: 'c1' }],
      })),
    };
    const tool = { name: 'lookup', invoke: jest.fn(async () => 'ok') };
    const logger = {
      log: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    };

    const result = await runAgentLoop({
      llmWithTools: llm as any,
      initialMessages: [],
      tools: [tool] as any,
      agentName: 'drill',
      logger: logger as any,
    });

    expect(result.iterations).toBe(2);
    expect(result.maxIterationsReached).toBe(true);
    expect(result.content).toBe('');
  });
});
