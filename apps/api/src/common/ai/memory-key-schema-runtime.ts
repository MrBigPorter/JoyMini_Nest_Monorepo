import { Logger } from '@nestjs/common';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import {
  cloneDefaultMemoryKeySchema,
  findMemoryKeyDef,
  normalizeMemoryKeySchema,
  MemoryKeyDef,
} from './memory-key-schema';

const logger = new Logger('MemoryKeySchemaRuntime');

export type UnknownKeyPolicy = 'allow' | 'drop';

let cachedRaw: unknown;
let cachedSchema: MemoryKeyDef[] | null = null;

/**
 * 读取当前生效的长期记忆键 schema。
 *
 * 配置中心负责多实例收敛；这里只做「结构失败回落默认 + 按对象引用缓存」。
 * 热路径每轮都会调用，但配置值在缓存窗口内是同一个对象引用，
 * 因此校验成本只发生在 schema 真正变化时。
 */
export function getEffectiveMemoryKeySchema(): MemoryKeyDef[] {
  const raw = getAiConfig('memory.keySchema');
  if (cachedSchema && raw === cachedRaw) return cachedSchema;

  const parsed = normalizeMemoryKeySchema(raw);
  if (!parsed.ok) {
    logger.warn(
      `[MemoryKeySchema] 生效 schema 不合法（${parsed.message}），回落代码默认值`,
    );
    cachedRaw = raw;
    cachedSchema = cloneDefaultMemoryKeySchema();
    return cachedSchema;
  }

  cachedRaw = raw;
  cachedSchema = parsed.value;
  return cachedSchema;
}

/** 字典外 key 的落库策略；非法或缺失时按 allow 处理。 */
export function getUnknownKeyPolicy(): UnknownKeyPolicy {
  return getAiConfig('memory.unknownKeyPolicy') === 'drop' ? 'drop' : 'allow';
}

/** 核心常驻键：只有 `core=true` 且未停用的键才常驻。 */
export function getCoreMemoryKeyPairs(): { kind: string; key: string }[] {
  return getEffectiveMemoryKeySchema()
    .filter((def) => def.core && def.enabled)
    .map((def) => ({ kind: def.kind, key: def.key }));
}

export function getMemoryKeyDef(
  kind: string,
  key: string,
): MemoryKeyDef | undefined {
  return findMemoryKeyDef(getEffectiveMemoryKeySchema(), kind, key);
}

/**
 * 键是否可写入/注入。
 *
 * 空 schema 表示自由抽取，不存在「停用」概念；未登记的键也视为可用，
 * 由未知键策略单独处理。
 */
export function isMemoryKeyEnabled(kind: string, key: string): boolean {
  const def = getMemoryKeyDef(kind, key);
  return def ? def.enabled : true;
}

/** 测试用：清空引用缓存，避免用例之间互相污染。 */
export function resetMemoryKeyRuntimeCache(): void {
  cachedRaw = undefined;
  cachedSchema = null;
}
