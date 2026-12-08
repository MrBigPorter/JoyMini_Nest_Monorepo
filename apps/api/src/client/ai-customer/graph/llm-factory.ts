import { Logger } from '@nestjs/common';
import { mergeConfigs, Runnable } from '@langchain/core/runnables';
import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons';
import { ChatOpenAI } from '@langchain/openai';
import { ChatOllama } from '@langchain/ollama';
import { incCounter } from '@api/common/metrics/metrics';
import {
  recordProviderFallback,
  recordProviderServed,
} from './provider-fallback-context';

// 配置定义
export interface LlmProviderConfig {
  type: 'online' | 'local'; // online=ChatOpenAI, local=ChatOllama
  model: string;
  baseURL?: string; // online 用 baseURL, local 用 baseUrl
  apiKey?: string; // online 需要, local 不需要
  /** 可选备用 provider：主 provider 可重试故障时本轮改用它 */
  fallback?: LlmProviderConfig;
}

/**
 * LLM Factory — 根据配置创建本地或云端模型
 *
 * ── 是什么？ ──
 * Factory Pattern（工厂模式）。传入配置，返回 LLM 实例。
 * type=online → ChatOpenAI（DeepSeek/OpenAI API，推理强响应快）
 * type=local → ChatOllama（本地，免费离线）
 *
 * ── 为什么需要 Factory Pattern？ ──
 * 1. 切换成本低：开发用 Ollama（免费、离线、快），生产用 ChatOpenAI（更聪明）
 * 2. 统一入口：所有 Agent 都通过这个函数创建 LLM，配置改一处就行
 * 3. 关注点分离：Agent 不需要关心"你用的是哪个提供商"，只需要一个 LLM 实例
 *
 * ── 生活类比 ──
 * 就像你家的插座转换器：你去不同国家（开发/生产），只需要换一个插头（改 config.type），
 * 电器（你的代码）不用动。ChatOpenAI 是美标插头，ChatOllama 是欧标插头，
 * createLLM 就是那个万能转换器。
 *
 * ── 怎么做？ ──
 * const model = createLLM(config, { temperature: 0 });
 * // config = { type: 'online', model: 'deepseek-chat', baseURL: '...', apiKey: '...' }
 * // 或 config = { type: 'local', model: 'qwen3.5:0.8b', baseURL: 'http://localhost:11434' }
 */
export interface LlmCreateOptions {
  temperature?: number;
  /** 单次输出 token 上限；属性抽取等短任务用它控制成本。不传则用 provider 默认。 */
  maxTokens?: number;
}

export function createLLM(
  config: LlmProviderConfig,
  options: LlmCreateOptions & Partial<LlmProviderConfig>,
) {
  if (config.type === 'online') {
    return new ChatOpenAI({
      model: config.model,
      temperature: options.temperature ?? 0,
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      // 流式模式下让 provider 在最后一条 chunk 带 usage，
      // 否则 usage_metadata 永远是 undefined，token 统计全为 0（#89 FR-4）
      streamUsage: true,
      // ── 为什么要 timeout？(#87 N-15) ──
      // 不设的话，provider 卡住时这个请求会一直挂着：
      // 用户既收不到回复、也收不到错误，只能等客户端自己超时。
      // 15s 是"单次模型调用"的量级，整轮（多 agent）由上层兜。
      timeout: 15000,
      // 网络抖动重试一次就够。重试本身有延迟，
      // 客服场景里"退给人工"比"无限重试、让用户干等"更合理。
      maxRetries: 1,
      configuration: {
        baseURL: config.baseURL,
      },
      apiKey: config.apiKey,
    });
  }
  // fallback: ollama（本地）
  return new ChatOllama({
    model: config.model,
    temperature: options.temperature ?? 0,
    ...(options.maxTokens !== undefined
      ? { numPredict: options.maxTokens }
      : {}),
    baseUrl: config.baseURL,
  });
}

// ============================================================
// 跨 provider 回退
// ============================================================

/**
 * provider 故障分类。
 *
 * ── 为什么只对这些错误切换？ ──
 * 换 provider 能解决的只有「这家现在不行」（超时、限流、5xx、网络不通）。
 * 参数错误、鉴权失败、模型名不存在属于请求本身的问题，换一家也一样失败，
 * 还会把一次明确错误拖成两次等待。
 */
export type ProviderFailureKind =
  | 'timeout'
  | 'rate_limit'
  | 'server_error'
  | 'network'
  | 'aborted'
  | 'non_retryable';

export function classifyProviderFailure(
  error: unknown,
): ProviderFailureKind {
  if (!error || typeof error !== 'object') return 'non_retryable';
  const err = error as any;
  const cause = err.cause ?? {};
  const name = String(err.name ?? cause.name ?? '');
  const code = String(err.code ?? cause.code ?? '');
  const status = Number(err.status ?? err.statusCode ?? cause.status ?? NaN);
  const message = String(err.message ?? '');

  // 调用方主动取消（用户断线/超时中止）不是 provider 故障，不能换家重试。
  if (
    name === 'AbortError' ||
    name === 'APIUserAbortError' ||
    code === 'ABORT_ERR'
  ) {
    return 'aborted';
  }
  if (
    name === 'APIConnectionTimeoutError' ||
    code === 'ETIMEDOUT' ||
    status === 408 ||
    /timed?\s*out/i.test(message)
  ) {
    return 'timeout';
  }
  if (status === 429 || code === 'rate_limit_exceeded') {
    return 'rate_limit';
  }
  if (Number.isFinite(status) && status >= 500) {
    return 'server_error';
  }
  if (
    name === 'APIConnectionError' ||
    name === 'FetchError' ||
    ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE'].includes(
      code,
    ) ||
    /fetch failed|socket hang up|network error/i.test(message)
  ) {
    return 'network';
  }
  return 'non_retryable';
}

export function isRetryableProviderFailure(
  error: unknown,
): error is Error {
  const kind = classifyProviderFailure(error);
  return kind !== 'aborted' && kind !== 'non_retryable';
}

/** 结构化标签，用于日志、指标与 trace：`online:deepseek-chat` */
export function describeProvider(config: LlmProviderConfig): string {
  return `${config.type}:${config.model}`;
}

export interface LlmFallbackMeta {
  primaryLabel: string;
  fallbackLabel: string;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * 记录本次调用是否已经把可见 token 推给上层。
 *
 * 为什么需要它：回退会复用同一组 callbacks，让备用 provider 从头再流一遍；
 * 如果主 provider 已经吐过文本，打字机里就会出现「半截 A + 全文 B」。
 * 探针只观察、不声明 `lc_prefer_streaming`，因此不会改变是否走流式的判断。
 */
function createTokenEmissionProbe() {
  const probe = {
    emitted: false,
    handler: {
      handleLLMNewToken(token?: string) {
        // 工具调用的空文本 chunk 不算用户可见输出，仍允许回退。
        if (token) probe.emitted = true;
      },
    },
  };
  return probe;
}

/**
 * 把探针并入本次调用真正生效的 callbacks。
 *
 * LangGraph 的 streamEvents 桥是通过 AsyncLocalStorage 的隐式 config 传下来的，
 * 节点里调用 `invoke(messages)` 时 options 往往是 undefined。若只传
 * `{ callbacks: [probe] }`，LangChain 的 ensureConfig 会用传入值覆盖隐式
 * callbacks，打字机与追踪会一起消失；所以先把隐式 callbacks 合并进来。
 */
function withTokenProbe(
  options: any,
  probe: ReturnType<typeof createTokenEmissionProbe>,
) {
  const ambientCallbacks =
    AsyncLocalStorageProviderSingleton.getRunnableConfig()?.callbacks;
  const merged = mergeConfigs(
    ambientCallbacks ? { callbacks: ambientCallbacks } : undefined,
    options?.callbacks ? { callbacks: options.callbacks } : undefined,
    { callbacks: [probe.handler] },
  );
  return { ...(options ?? {}), callbacks: merged.callbacks };
}

/**
 * LlmWithFallback — 主备 provider 包装
 *
 * ── 行为 ──
 * 每次调用都先试主 provider；遇到可重试故障才在同一次调用内换备用 provider。
 * 主 provider 恢复后下一次调用直接用主，不做粘滞（不会卡在备用上）。
 *
 * ── 为什么继承 Runnable，而不是基类 BaseChatModel？ ──
 * - `.pipe()` 链路需要 Runnable 接口（intent router / multi-intent / synthesizer）；
 * - 不重写 `_generate`/`_streamResponseChunks`，底层模型的 token 流由
 *   LangChain 的 AsyncLocalStorage 配置传播继续冒泡到 `streamEvents`，
 *   打字机效果不受影响；
 * - `bindTools()` 对两侧模型分别绑定，agent 循环拿到的仍是同形状包装。
 */
export class LlmWithFallback extends Runnable<any, any> {
  lc_namespace = ['joymini', 'llm-fallback'];

  constructor(
    private readonly primary: Runnable,
    private readonly fallback: Runnable,
    private readonly meta: LlmFallbackMeta,
    private readonly logger: Pick<Logger, 'warn'> = new Logger(
      'LlmFallback',
    ),
  ) {
    super();
  }

  async invoke(input: any, options?: any): Promise<any> {
    const probe = createTokenEmissionProbe();
    try {
      const output = await this.primary.invoke(
        input,
        withTokenProbe(options, probe),
      );
      recordProviderServed(this.meta.primaryLabel);
      return output;
    } catch (error) {
      const kind = classifyProviderFailure(error);
      if (!isRetryableProviderFailure(error)) throw error;

      // 主 provider 已经吐过可见 token：再让备用从头流一遍，用户会看到
      // 重复/矛盾的文本。宁可本轮走错误路径转人工，也不回退。
      if (probe.emitted) {
        this.logger.warn(
          `[llm-fallback] primary ${this.meta.primaryLabel} failed mid-stream (${kind}) ` +
            `after emitting tokens; skip fallback to avoid duplicated output: ${describeError(error)}`,
        );
        throw error;
      }

      this.logger.warn(
        `[llm-fallback] primary ${this.meta.primaryLabel} failed (${kind}), ` +
          `retrying with ${this.meta.fallbackLabel}: ${describeError(error)}`,
      );
      incCounter('ai_llm_fallback_total', {
        from: this.meta.primaryLabel,
        to: this.meta.fallbackLabel,
        reason: kind,
      });
      recordProviderFallback({
        from: this.meta.primaryLabel,
        to: this.meta.fallbackLabel,
        reason: kind,
      });
      const output = await this.fallback.invoke(input, options);
      recordProviderServed(this.meta.fallbackLabel);
      return output;
    }
  }

  bindTools(tools: any[], kwargs?: Record<string, any>): LlmWithFallback {
    return new LlmWithFallback(
      (this.primary as any).bindTools(tools, kwargs),
      (this.fallback as any).bindTools(tools, kwargs),
      this.meta,
      this.logger,
    );
  }
}

/**
 * 用两个 Runnable 组装回退包装（调用点已自行完成模型创建/绑定工具）。
 */
export function createLlmWithFallback(
  primary: Runnable,
  fallback: Runnable,
  meta: LlmFallbackMeta,
  logger?: Pick<Logger, 'warn'>,
): Runnable {
  return new LlmWithFallback(primary, fallback, meta, logger);
}

/**
 * 从 provider 配置创建模型；配置了 `fallback` 时返回回退包装。
 *
 * 这是聊天链路统一的创建入口：所有 `createLLM(...)` 调用点改用它，
 * 保证「漏改某个点 = 静默缺口」不会发生。
 */
export function createLlmFromConfig(
  config: LlmProviderConfig,
  options: LlmCreateOptions = {},
): Runnable {
  const primary = createLLM(config, options);
  const fallbackConfig = config.fallback;
  if (!fallbackConfig) return primary;

  return createLlmWithFallback(
    primary,
    createLLM(fallbackConfig, options),
    {
      primaryLabel: describeProvider(config),
      fallbackLabel: describeProvider(fallbackConfig),
    },
  );
}
