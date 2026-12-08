import { Logger } from '@nestjs/common';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import {
  cloneDefaultSessionAttributeSchema,
  normalizeSessionAttributeSchema,
  SessionAttributeDef,
} from './session-attribute-schema';

const logger = new Logger('SessionAttributeRuntime');

let cachedRaw: unknown;
let cachedSchema: SessionAttributeDef[] | null = null;

/**
 * 读取当前生效的会话属性 schema。
 *
 * 配置中心负责多实例收敛；这里只做「结构失败回落默认 + 按对象引用缓存」。
 * 热路径每轮都会调用，但配置值在缓存窗口内是同一个对象引用，
 * 因此校验成本只发生在 schema 真正变化时。
 */
export function getEffectiveSessionAttributeSchema(): SessionAttributeDef[] {
  const raw = getAiConfig('session.attributeSchema');
  if (cachedSchema && raw === cachedRaw) return cachedSchema;

  const parsed = normalizeSessionAttributeSchema(raw);
  if (!parsed.ok) {
    logger.warn(
      `[SessionAttribute] 生效 schema 不合法（${parsed.message}），回落代码默认值`,
    );
    cachedRaw = raw;
    cachedSchema = cloneDefaultSessionAttributeSchema();
    return cachedSchema;
  }

  cachedRaw = raw;
  cachedSchema = parsed.value;
  return cachedSchema;
}

/** 测试用：清空引用缓存，避免用例之间互相污染。 */
export function resetSessionAttributeRuntimeCache(): void {
  cachedRaw = undefined;
  cachedSchema = null;
}

/** 会话属性模型抽取总开关；默认开启，只有显式 false 才关闭。 */
export function isSessionAttributeLlmEnabled(): boolean {
  return getAiConfig('switches.sessionAttributeLlm') !== false;
}
