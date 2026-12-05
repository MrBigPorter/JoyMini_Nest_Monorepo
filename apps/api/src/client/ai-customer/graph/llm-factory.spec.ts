import { AsyncLocalStorage } from 'node:async_hooks';
import { RunnableLambda } from '@langchain/core/runnables';
import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons';
import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import {
  classifyProviderFailure,
  createLlmFromConfig,
  createLlmWithFallback,
  isRetryableProviderFailure,
  LlmWithFallback,
} from './llm-factory';
import { collectProviderFallbacks } from './provider-fallback-context';

const meta = {
  primaryLabel: 'online:primary',
  fallbackLabel: 'online:backup',
};

function ok(value: string) {
  return RunnableLambda.from(async (_input: any) => value);
}

function fail(error: unknown) {
  return RunnableLambda.from(async (_input: any) => {
    throw error;
  });
}

function httpError(status: number, message = 'provider error') {
  return Object.assign(new Error(message), { status });
}

function timeoutError() {
  return Object.assign(new Error('Request timed out'), {
    name: 'APIConnectionTimeoutError',
  });
}

function abortError() {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

function makeWrapper(primary: any, fallback: any) {
  return new LlmWithFallback(primary, fallback, meta, { warn: jest.fn() });
}

/** RunnableLambda 回调里拿到的可能已经是 CallbackManager，统一取 handler 列表。 */
function tokenHandlersFrom(options: any): any[] {
  const callbacks = options?.callbacks;
  if (!callbacks) return [];
  return Array.isArray(callbacks) ? callbacks : (callbacks.handlers ?? []);
}

beforeEach(() => {
  resetMetricsForTest();
});

// LangChain 的隐式 callbacks 存在它内部的 AsyncLocalStorage 里；只导入 runnables
// 子路径时该实例还是 mock（生产里由 @langchain/langgraph 初始化），这里手动对齐，
// 让「隐式 callbacks 不丢」这条用例测的是真实传播链路。
AsyncLocalStorageProviderSingleton.initializeGlobalInstance(
  new AsyncLocalStorage(),
);

describe('classifyProviderFailure', () => {
  it('5xx 归为 server_error，可重试', () => {
    const err = httpError(503);
    expect(classifyProviderFailure(err)).toBe('server_error');
    expect(isRetryableProviderFailure(err)).toBe(true);
  });

  it('429 归为 rate_limit，可重试', () => {
    const err = httpError(429);
    expect(classifyProviderFailure(err)).toBe('rate_limit');
    expect(isRetryableProviderFailure(err)).toBe(true);
  });

  it('超时归为 timeout，可重试', () => {
    expect(classifyProviderFailure(timeoutError())).toBe('timeout');
    expect(classifyProviderFailure(httpError(408))).toBe('timeout');
  });

  it('网络错误归为 network，可重试', () => {
    expect(classifyProviderFailure(new TypeError('fetch failed'))).toBe(
      'network',
    );
    expect(
      classifyProviderFailure(
        Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' }),
      ),
    ).toBe('network');
  });

  it('参数/鉴权类 4xx 不重试', () => {
    expect(classifyProviderFailure(httpError(400))).toBe('non_retryable');
    expect(classifyProviderFailure(httpError(401))).toBe('non_retryable');
    expect(isRetryableProviderFailure(httpError(401))).toBe(false);
  });

  it('主动取消不重试', () => {
    expect(classifyProviderFailure(abortError())).toBe('aborted');
    expect(isRetryableProviderFailure(abortError())).toBe(false);
  });
});

describe('LlmWithFallback', () => {
  it('主 provider 5xx 时切备用，并记录指标与回退事件', async () => {
    const wrapper = makeWrapper(fail(httpError(503)), ok('backup-reply'));

    const { result, events } = await collectProviderFallbacks(() =>
      wrapper.invoke('hi'),
    );

    expect(result).toBe('backup-reply');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      from: 'online:primary',
      to: 'online:backup',
      reason: 'server_error',
    });
    expect(renderMetrics()).toContain(
      'ai_llm_fallback_total{from="online:primary",reason="server_error",to="online:backup"} 1',
    );
  });

  it('主 provider 超时切备用', async () => {
    const wrapper = makeWrapper(fail(timeoutError()), ok('backup-reply'));

    await expect(wrapper.invoke('hi')).resolves.toBe('backup-reply');
    expect(renderMetrics()).toContain('reason="timeout"');
  });

  it('全部 provider 失败时抛出备用 provider 的错误', async () => {
    const primary = jest.fn(async () => {
      throw httpError(503);
    });
    const fallback = jest.fn(async () => {
      throw httpError(502, 'fallback down');
    });
    const wrapper = makeWrapper(
      RunnableLambda.from(primary),
      RunnableLambda.from(fallback),
    );

    await expect(wrapper.invoke('hi')).rejects.toThrow('fallback down');
    expect(primary).toHaveBeenCalledTimes(1);
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('主 provider 恢复后回到主，不粘滞', async () => {
    let calls = 0;
    const primary = RunnableLambda.from(async (_input: any) => {
      calls += 1;
      if (calls === 1) throw httpError(503);
      return 'primary-reply';
    });
    const fallback = jest.fn(async (_input: any) => 'backup-reply');
    const wrapper = makeWrapper(primary, RunnableLambda.from(fallback));

    await expect(wrapper.invoke('first')).resolves.toBe('backup-reply');
    await expect(wrapper.invoke('second')).resolves.toBe('primary-reply');
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('不可重试的 4xx 不切换备用', async () => {
    const fallback = jest.fn(async (_input: any) => 'backup-reply');
    const wrapper = makeWrapper(
      fail(httpError(401, 'invalid api key')),
      RunnableLambda.from(fallback),
    );

    await expect(wrapper.invoke('hi')).rejects.toThrow('invalid api key');
    expect(fallback).not.toHaveBeenCalled();
  });

  it('主动取消不切换备用', async () => {
    const fallback = jest.fn(async (_input: any) => 'backup-reply');
    const wrapper = makeWrapper(
      fail(abortError()),
      RunnableLambda.from(fallback),
    );

    await expect(wrapper.invoke('hi')).rejects.toThrow('aborted');
    expect(fallback).not.toHaveBeenCalled();
  });

  it('已吐出可见 token 后失败：不再回退，避免打字机重复文本', async () => {
    const fallback = jest.fn(async (_input: any) => 'backup-reply');
    const primary = RunnableLambda.from(
      async (_input: any, options?: any) => {
        tokenHandlersFrom(options).forEach((handler) =>
          handler.handleLLMNewToken?.('半截回答'),
        );
        throw httpError(503);
      },
    );
    const warn = jest.fn();
    const wrapper = new LlmWithFallback(
      primary,
      RunnableLambda.from(fallback),
      meta,
      { warn },
    );

    await expect(wrapper.invoke('hi')).rejects.toThrow('provider error');
    expect(fallback).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('skip fallback'));
    // 没发生回退，就不该有回退计数序列（renderMetrics 仍会打印 HELP/TYPE 行）
    expect(renderMetrics()).not.toContain('ai_llm_fallback_total{');
  });

  it('只吐过空文本 chunk（工具调用）后失败：仍可回退', async () => {
    const fallback = jest.fn(async (_input: any) => 'backup-reply');
    const primary = RunnableLambda.from(
      async (_input: any, options?: any) => {
        tokenHandlersFrom(options).forEach((handler) =>
          handler.handleLLMNewToken?.(''),
        );
        throw httpError(503);
      },
    );
    const wrapper = makeWrapper(primary, RunnableLambda.from(fallback));

    await expect(wrapper.invoke('hi')).resolves.toBe('backup-reply');
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('保留隐式 streamEvents callbacks，不影响打字机与追踪', async () => {
    const ambientHandler = {
      // 带 name 的 handler 会被 ensureHandler 原样保留，便于断言身份不变。
      name: 'ambient_test_handler',
      handleLLMNewToken: jest.fn(),
      lc_prefer_streaming: true,
    };
    const seen: any[] = [];
    const primary = RunnableLambda.from(
      async (_input: any, options?: any) => {
        seen.push(...tokenHandlersFrom(options));
        return 'primary-reply';
      },
    );
    const wrapper = makeWrapper(primary, ok('backup-reply'));

    await AsyncLocalStorageProviderSingleton.runWithConfig(
      { callbacks: [ambientHandler] },
      () => wrapper.invoke('hi'),
    );

    expect(seen).toContain(ambientHandler);
  });

  it('bindTools 对两侧模型分别绑定并保持回退行为', async () => {
    const boundPrimary = ok('bound-primary');
    const boundFallback = ok('bound-backup');
    const primary = { bindTools: jest.fn(() => boundPrimary) } as any;
    const fallback = { bindTools: jest.fn(() => boundFallback) } as any;
    const wrapper = createLlmWithFallback(
      primary,
      fallback,
      meta,
      { warn: jest.fn() },
    ) as LlmWithFallback;

    const bound = wrapper.bindTools([{ name: 'tool' }]);
    expect(primary.bindTools).toHaveBeenCalledTimes(1);
    expect(fallback.bindTools).toHaveBeenCalledTimes(1);

    await expect(bound.invoke('hi')).resolves.toBe('bound-primary');
  });
});

describe('createLlmFromConfig', () => {
  it('未配置备用 provider 时返回原始模型，行为不变', () => {
    const model = createLlmFromConfig({
      type: 'online',
      model: 'deepseek-chat',
      baseURL: 'https://api.deepseek.com',
      apiKey: 'sk-test',
    });
    expect(model).not.toBeInstanceOf(LlmWithFallback);
  });

  it('配置备用 provider 时返回回退包装', () => {
    const model = createLlmFromConfig({
      type: 'online',
      model: 'deepseek-chat',
      baseURL: 'https://api.deepseek.com',
      apiKey: 'sk-test',
      fallback: {
        type: 'local',
        model: 'qwen3.5:0.8b',
        baseURL: 'http://localhost:11434',
      },
    });
    expect(model).toBeInstanceOf(LlmWithFallback);
  });
});
