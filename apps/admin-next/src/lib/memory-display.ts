/**
 * 客户记忆的展示文案。
 *
 * 只翻译确定含义的键值；未知键或未知值一律回退原文，避免误标。
 * 标签优先级：生效 schema 的 label → 代码内置标签 → 原始 key。
 */

import type { MemoryKeyDef, MemoryKeySchema } from '@/type/types';

const VALUE_LABELS: Record<string, Record<string, string>> = {
  // 实名状态落库为字符串布尔值。
  kyc_verified: { true: '已实名', false: '未实名' },
  // 语言偏好落库为语言码。
  language: { zh: '中文', en: '英文' },
};

/** 记忆值展示：已知键值翻译，其余原样返回；空值返回空串由调用方兜底。 */
export function formatMemoryValue(
  key: string,
  value: string | null | undefined,
): string {
  if (value === null || value === undefined || value === '') return '';
  const normalized = String(value).trim();
  const labels = VALUE_LABELS[key];
  if (!labels) return String(value);
  return (
    labels[normalized] ?? labels[normalized.toLowerCase()] ?? String(value)
  );
}

/**
 * 代码内置标签：仅在 schema 未覆盖时兜底。
 *
 * 与默认 schema 的标签保持一致，但默认 schema 一旦被管理端改写，
 * 页面必须以配置中心为准，所以这里只是静态兜底。
 */
export const MEMORY_KEY_LABELS: Record<string, string> = {
  language: '语言偏好',
  addressAs: '称呼',
  name: '姓名',
  nickname: '昵称',
  city: '所在城市',
  kyc_verified: '实名状态',
};

function defsForKey(
  schema: ReadonlyArray<MemoryKeyDef>,
  key: string,
): MemoryKeyDef[] {
  return schema.filter((def) => def.key === key);
}

/** 记忆键展示名：schema.label → 内置标签 → 原始 key。 */
export function memoryKeyLabel(
  key: string,
  schema: MemoryKeySchema = [],
  kind?: string,
): string {
  const defs = defsForKey(schema, key);
  const preferred = defs.find((def) => def.kind === kind) ?? defs[0];
  return preferred?.label ?? MEMORY_KEY_LABELS[key] ?? key;
}

export type MemoryKeyStatus = 'unregistered' | 'disabled';

/**
 * 记忆键治理徽标。
 *
 * 空 schema = 自由抽取，此时未登记是正常状态，不加徽标；
 * 已登记但停用的键给「已停用」，schema 中完全没有的键给「未登记」。
 */
export function memoryKeyStatus(
  key: string,
  kind: string,
  schema: MemoryKeySchema = [],
): MemoryKeyStatus | null {
  if (schema.length === 0) return null;
  const defs = defsForKey(schema, key);
  if (defs.length === 0) return 'unregistered';
  const preferred = defs.find((def) => def.kind === kind) ?? defs[0];
  return preferred.enabled ? null : 'disabled';
}
