/**
 * provider-fallback-context — 单轮内的模型回退记录
 *
 * ── 是什么？ ──
 * 用 AsyncLocalStorage 给「一轮聊天」开一个收集器。LLM 包装层每次
 * 从主 provider 切到备用 provider 时，往当前上下文的收集器里记一条。
 *
 * ── 为什么要用 AsyncLocalStorage，而不是把状态挂在模型实例上？ ──
 * 模型实例是每次调用新建的（工厂模式），没有地方存"这一轮发生过什么"；
 * 而一轮聊天里可能创建多个模型（intent router / agent / synthesizer），
 * 需要一个"跟着这一次请求走"的容器。AsyncLocalStorage 天然按异步调用链
 * 隔离，不同用户并发时不会串。
 *
 * ── 生活类比 ──
 * 就像快递员送一个包裹时手里拿的签收单：包裹（请求）走到哪，单子跟到哪；
 * 换了一辆车（备用 provider）就在单子上记一笔。不同快递员各拿各的单子。
 */

import { AsyncLocalStorage } from 'node:async_hooks';

export interface ProviderFallbackEvent {
  /** 原本应该服务的 provider 标签，如 `online:deepseek-chat` */
  from: string;
  /** 实际接手本轮调用的 provider 标签 */
  to: string;
  /** 切换原因：timeout / rate_limit / server_error / network */
  reason: string;
  /** 发生时间（ISO），用于多轮事件的先后判断 */
  at: string;
}

interface FallbackCollector {
  events: ProviderFallbackEvent[];
  /** 最近一次真正返回结果的 provider；用于区分「降级过」和「最终由谁服务」 */
  lastServed?: string;
}

const storage = new AsyncLocalStorage<FallbackCollector>();

export interface ProviderFallbackCollector {
  /** 该轮已记录的回退事件（按发生顺序）；函数抛错后仍可读取 */
  readonly events: ProviderFallbackEvent[];
  /** 最近一次真正返回结果的 provider；没有模型成功调用时为 undefined */
  readonly lastServed: string | undefined;
  /** 在收集上下文里执行本轮请求 */
  run<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * 创建一轮请求的收集器。
 *
 * 用句柄而不是只返回 `{result, events}`，是因为本轮可能在流式过程中抛错：
 * 失败轮次同样要把「已经降级过」写进 ERROR trace，句柄在 catch 里仍可读。
 */
export function createProviderFallbackCollector(): ProviderFallbackCollector {
  const collector: FallbackCollector = { events: [] };
  return {
    events: collector.events,
    get lastServed() {
      return collector.lastServed;
    },
    run: <T>(fn: () => Promise<T>) => storage.run(collector, fn),
  };
}

/**
 * 在一轮请求内收集 provider 回退事件。
 *
 * 返回 `result` 为原函数的返回值，`events` 为该轮发生的全部回退（按时间顺序）。
 */
export async function collectProviderFallbacks<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; events: ProviderFallbackEvent[] }> {
  const collector = createProviderFallbackCollector();
  const result = await collector.run(fn);
  return { result, events: collector.events };
}

/**
 * 汇总本轮实际服务的 provider，写入 trace metadata。
 *
 * `servedBy` 优先用「最近一次真正返回结果的 provider」：一轮里可能多次调用
 * 模型，主 provider 中途恢复后最后一次调用由主服务，此时不应再显示备用。
 * 没有成功调用（整轮失败）时退回最后一次切换目标，再退回主 provider。
 */
export interface ProviderRuntimeSummary {
  primary: string;
  servedBy: string;
  fallbackReason?: string;
}

export function summarizeProviderRuntime(
  primary: string,
  events: ProviderFallbackEvent[],
  lastServed?: string,
): ProviderRuntimeSummary {
  const last = events[events.length - 1];
  return {
    primary,
    servedBy: lastServed ?? last?.to ?? primary,
    ...(last ? { fallbackReason: last.reason } : {}),
  };
}

/**
 * 记录一次回退。没有处于收集上下文时静默丢弃（例如后台评测任务），
 * 指标与日志由调用方另行记录，不依赖这里。
 */
export function recordProviderFallback(
  event: Omit<ProviderFallbackEvent, 'at'>,
): void {
  storage.getStore()?.events.push({ ...event, at: new Date().toISOString() });
}

/** 记录一次成功返回结果的 provider（主备都记），供本轮汇总 `servedBy`。 */
export function recordProviderServed(providerLabel: string): void {
  const store = storage.getStore();
  if (store) store.lastServed = providerLabel;
}
