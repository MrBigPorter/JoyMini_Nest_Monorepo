/**
 * 会话槽位的唯一契约：来源分类与注入上限。
 *
 * 背景：`contextState.slots` 同时承载两类事实——
 *   - 用户陈述的会话属性（键由管理端可配 schema 决定）
 *   - 工具调用落盘的业务事实（优惠券 / 渠道 / 余额）
 * 抽取、注入、管理端调试和评测都从这里取键清单与上限，避免四处各写一份后漂移。
 */
import {
  SessionAttributeDef,
  isSessionAttributeKey,
} from '@api/common/ai/session-attribute-schema';
import { getEffectiveSessionAttributeSchema } from '@api/common/ai/session-attribute-runtime';
import {
  TOOL_FACT_SLOT_KEYS,
  TOOL_FACT_SLOT_KEY_SET,
} from '@api/common/ai/tool-fact-keys';

export { TOOL_FACT_SLOT_KEYS };
export type { ToolFactSlotKey } from '@api/common/ai/tool-fact-keys';

export type SlotSource = 'user' | 'tool' | 'other';

/** 单个槽位值的最大字符数（schema 未覆盖时的兜底）。 */
export const MAX_SLOT_VALUE_CHARS = 40;
/** 注入任务段时最多保留的槽位键数。 */
export const MAX_INJECTED_SLOT_KEYS = 12;
/** 注入任务段时槽位行的最大字符数。 */
export const MAX_INJECTED_SLOT_CHARS = 1600;

/** 去掉控制字符与不可见格式字符，并把连续空白折叠成一个空格。 */
export function sanitizeSlotText(raw: string): string {
  let result = '';
  for (const char of raw ?? '') {
    const code = char.codePointAt(0) ?? 0;
    // 零宽连接符/方向标记直接删掉，否则会把「紫​色」拆成「紫 色」。
    if ((code >= 0x200b && code <= 0x200f) || code === 0xfeff) continue;
    const control =
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029;
    result += control ? ' ' : char;
  }
  return result.replace(/\s+/g, ' ').trim();
}

/** 递归清洗槽位值里的字符串；对象键同样清洗，数字与布尔值保持不变。 */
export function sanitizeSlotValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return sanitizeSlotText(value);
  if (depth >= 5) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeSlotValue(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[sanitizeSlotText(key)] = sanitizeSlotValue(item, depth + 1);
    }
    return result;
  }
  return value;
}

/** 当前生效 schema 里的会话属性键；调用方已持有 schema 时可直接传。 */
export function getUserFactSlotKeys(
  schema: readonly SessionAttributeDef[] = getEffectiveSessionAttributeSchema(),
): string[] {
  return schema.map((def) => def.key);
}

export function isUserFactSlotKey(
  key: string,
  schema: readonly SessionAttributeDef[] = getEffectiveSessionAttributeSchema(),
): boolean {
  return isSessionAttributeKey(schema, key);
}

export function isToolFactSlotKey(key: string): boolean {
  return TOOL_FACT_SLOT_KEY_SET.has(key);
}

/** 按当前生效 schema 与工具事实键给槽位键分类；未知键一律归 other。 */
export function slotSourceOf(
  key: string,
  schema: readonly SessionAttributeDef[] = getEffectiveSessionAttributeSchema(),
): SlotSource {
  if (isSessionAttributeKey(schema, key)) return 'user';
  if (TOOL_FACT_SLOT_KEY_SET.has(key)) return 'tool';
  return 'other';
}

/** 一次性算出快照里每个槽位键的来源，管理端只读分组直接用。 */
export function slotSourceMap(
  slots: Record<string, unknown> | null | undefined,
  schema: readonly SessionAttributeDef[] = getEffectiveSessionAttributeSchema(),
): Record<string, SlotSource> {
  const result: Record<string, SlotSource> = {};
  if (!slots || typeof slots !== 'object') return result;
  for (const key of Object.keys(slots)) {
    result[key] = slotSourceOf(key, schema);
  }
  return result;
}
