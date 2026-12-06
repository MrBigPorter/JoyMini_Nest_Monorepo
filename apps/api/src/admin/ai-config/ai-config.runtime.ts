import { Logger } from '@nestjs/common';
import {
  AiConfigAppliesAt,
  AiConfigValue,
  findAiConfigDefinition,
  resolveFallbackValue,
} from './ai-config.registry';

/**
 * 配置解析结果：页面据此展示「当前值 / 来源 / 版本 / 是否陈旧」。
 */
export interface AiConfigEntry {
  key: string;
  value: AiConfigValue;
  /** DB 版本号；无覆盖时为 0。 */
  version: number;
  /** db=运营覆盖；env=环境变量兜底；default=注册表默认。 */
  source: 'db' | 'env' | 'default';
  /** 最近一次刷新失败、当前展示的是最后已知值。 */
  stale: boolean;
  highRisk: boolean;
  appliesAt: AiConfigAppliesAt;
  /** 解析时间戳（ms）；env/default 为 0。 */
  fetchedAt: number;
}

export interface AiConfigRuntimeReader {
  getEntrySync(key: string): AiConfigEntry | undefined;
}

let runtime: AiConfigRuntimeReader | null = null;

const logger = new Logger('AiConfigRuntime');

/**
 * 由 `AiConfigCacheService.onModuleInit` 注入。
 *
 * 纯函数模块（injection-detector、intent-thresholds、rag-retrieval）没有 DI
 * 容器，只能通过这个单例读取配置；单测与进程启动早期尚未注入时，
 * 回退 env/default，行为与改造前一致。
 */
export function setAiConfigRuntime(reader: AiConfigRuntimeReader | null): void {
  runtime = reader;
}

export function getAiConfigRuntime(): AiConfigRuntimeReader | null {
  return runtime;
}

function fallbackEntry(key: string): AiConfigEntry | undefined {
  const def = findAiConfigDefinition(key);
  if (!def) {
    logger.error(`[AiConfig] 消费方读取了未注册的配置项：${key}`);
    return undefined;
  }
  const { value, source } = resolveFallbackValue(def);
  return {
    key,
    value,
    version: 0,
    source,
    stale: false,
    highRisk: def.highRisk,
    appliesAt: def.appliesAt,
    fetchedAt: 0,
  };
}

/** 读取完整解析结果；未初始化或未注册时回退 env/default。 */
export function getAiConfigEntry(key: string): AiConfigEntry | undefined {
  if (!runtime) return fallbackEntry(key);
  return runtime.getEntrySync(key) ?? fallbackEntry(key);
}

/**
 * 热路径只取值。未注册 key 返回 undefined 并记一次错误，不抛错——
 * 单条消息不能因为配置笔误打断整轮对话；消费方应保留自己的兜底。
 */
export function getAiConfig(key: string): AiConfigValue | undefined {
  return getAiConfigEntry(key)?.value;
}
