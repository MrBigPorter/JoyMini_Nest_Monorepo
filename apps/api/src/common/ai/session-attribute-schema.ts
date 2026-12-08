import { TOOL_FACT_SLOT_KEY_SET } from './tool-fact-keys';

/**
 * 会话属性 schema 的纯模型与校验（不依赖配置中心，避免循环引用）。
 *
 * 业务在管理端配置「哪些属性值得跨轮记住」；代码负责结构、边界与安全规则。
 * 配置中心只存通过本文件校验后的合法覆盖值。
 */

export const ATTRIBUTE_CATEGORIES = [
  'recommendation',
  'order',
  'wallet',
  'coupon',
  'other',
] as const;

export type AttributeCategory = (typeof ATTRIBUTE_CATEGORIES)[number];

export const ATTRIBUTE_VALUE_TYPES = ['text', 'number'] as const;

export type AttributeValueType = (typeof ATTRIBUTE_VALUE_TYPES)[number];

export type SessionAttributeDef = {
  /** 槽位键；同时用于抽取输出与注入。 */
  key: string;
  /** 管理端展示名，也写进抽取指令。 */
  label: string;
  category: AttributeCategory;
  valueType: AttributeValueType;
  /** 抽取语义说明，写进模型指令。 */
  description: string;
  /** 0–5 条示例，帮助模型理解口径。 */
  examples: string[];
  /** text 类型的最大字符数；number 忽略。 */
  maxChars: number;
};

export const MAX_SESSION_ATTRIBUTE_COUNT = 20;
export const MAX_ATTRIBUTE_KEY_LENGTH = 32;
export const MAX_ATTRIBUTE_LABEL_CHARS = 20;
export const MAX_ATTRIBUTE_DESCRIPTION_CHARS = 200;
export const MAX_ATTRIBUTE_EXAMPLES = 5;
export const MAX_ATTRIBUTE_EXAMPLE_CHARS = 40;
export const DEFAULT_ATTRIBUTE_MAX_CHARS = 40;

const ATTRIBUTE_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;

/** 这些键会污染对象原型，任何 schema 都不允许出现。 */
const FORBIDDEN_ATTRIBUTE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * 代码默认清单：业务起点，可在管理端调整，不需要发版。
 *
 * 只收录「用户说过、下一轮还要用」的约束/原因/选择/偏好；
 * 订单状态、余额、券等权威数据仍由工具实时查询。
 */
export const DEFAULT_SESSION_ATTRIBUTE_SCHEMA: readonly SessionAttributeDef[] =
  Object.freeze([
    {
      key: 'budget',
      label: '用户预算',
      category: 'recommendation',
      valueType: 'number',
      description: '用户愿意花在本次推荐商品上的预算金额。',
      examples: ['预算 800 左右', '三千五以内'],
      maxChars: 40,
    },
    {
      key: 'recipient',
      label: '收礼/使用人',
      category: 'recommendation',
      valueType: 'text',
      description: '商品要送给或给谁使用，例如家人、朋友、同事。',
      examples: ['送给妈妈', '给室友买'],
      maxChars: 20,
    },
    {
      key: 'deadline',
      label: '时间约束',
      category: 'recommendation',
      valueType: 'text',
      description: '用户对收货或使用时间的约束。',
      examples: ['下周三要用', '生日前到'],
      maxChars: 30,
    },
    {
      key: 'stylePreference',
      label: '款式偏好',
      category: 'recommendation',
      valueType: 'text',
      description: '用户对款式、材质、颜色的偏好或排除项。',
      examples: ['不要皮革', '喜欢简约款'],
      maxChars: 40,
    },
    {
      key: 'refundReason',
      label: '退款/售后原因',
      category: 'order',
      valueType: 'text',
      description: '用户申请退款或售后时陈述的原因。',
      examples: ['收到是破的', '尺码不对'],
      maxChars: 40,
    },
    {
      key: 'expectedResolution',
      label: '期望处理',
      category: 'order',
      valueType: 'text',
      description: '用户希望的处理方式，例如换货、补发、退款。',
      examples: ['想换货', '补发一个'],
      maxChars: 40,
    },
    {
      key: 'withdrawAmount',
      label: '提现金额',
      category: 'wallet',
      valueType: 'number',
      description: '用户计划从钱包提现的金额。',
      examples: ['提 500', '提现两千'],
      maxChars: 40,
    },
    {
      key: 'withdrawChannel',
      label: '提现渠道',
      category: 'wallet',
      valueType: 'text',
      description: '用户选择的提现渠道，例如微信、银行卡。',
      examples: ['提到微信', '提到银行卡'],
      maxChars: 20,
    },
    {
      key: 'couponChoice',
      label: '选中的券',
      category: 'coupon',
      valueType: 'text',
      description: '用户在优惠券中明确选择的券。',
      examples: ['用满 100 减 20 那张', '选第二张'],
      maxChars: 40,
    },
  ] satisfies readonly SessionAttributeDef[]);

export type SessionAttributeSchemaResult =
  | { ok: true; value: SessionAttributeDef[] }
  | { ok: false; message: string };

/** 深拷贝默认 schema，避免调用方修改到共享常量。 */
export function cloneDefaultSessionAttributeSchema(): SessionAttributeDef[] {
  return DEFAULT_SESSION_ATTRIBUTE_SCHEMA.map((def) => ({
    ...def,
    examples: [...def.examples],
  }));
}

/**
 * 校验并归一化任意输入（管理端写入值 / DB 历史值 / Redis 缓存值）。
 * 成功时返回全新数组与全新对象，未知字段被丢弃。
 */
export function normalizeSessionAttributeSchema(
  raw: unknown,
): SessionAttributeSchemaResult {
  if (!Array.isArray(raw)) {
    return { ok: false, message: '会话属性 schema 必须是数组' };
  }
  if (raw.length > MAX_SESSION_ATTRIBUTE_COUNT) {
    return {
      ok: false,
      message: `会话属性最多 ${MAX_SESSION_ATTRIBUTE_COUNT} 条`,
    };
  }

  const seen = new Set<string>();
  const value: SessionAttributeDef[] = [];

  for (let index = 0; index < raw.length; index += 1) {
    const parsed = normalizeAttributeDef(raw[index], index);
    if (!parsed.ok) return parsed;
    if (seen.has(parsed.value.key)) {
      return { ok: false, message: `属性键重复：${parsed.value.key}` };
    }
    seen.add(parsed.value.key);
    value.push(parsed.value);
  }

  return { ok: true, value };
}

function normalizeAttributeDef(
  raw: unknown,
  index: number,
): { ok: true; value: SessionAttributeDef } | { ok: false; message: string } {
  const position = `第 ${index + 1} 条属性`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: `${position}必须是对象` };
  }
  const item = raw as Record<string, unknown>;

  const key = typeof item.key === 'string' ? item.key.trim() : '';
  if (!ATTRIBUTE_KEY_PATTERN.test(key)) {
    return {
      ok: false,
      message: `${position}的 key 必须以字母开头，只含字母、数字、下划线，最长 ${MAX_ATTRIBUTE_KEY_LENGTH}`,
    };
  }
  if (FORBIDDEN_ATTRIBUTE_KEYS.has(key)) {
    return { ok: false, message: `${position}的 key「${key}」不允许使用` };
  }
  if (TOOL_FACT_SLOT_KEY_SET.has(key)) {
    return {
      ok: false,
      message: `${position}的 key「${key}」与工具事实键冲突`,
    };
  }

  const label = typeof item.label === 'string' ? item.label.trim() : '';
  if (!label || label.length > MAX_ATTRIBUTE_LABEL_CHARS) {
    return {
      ok: false,
      message: `${position}的 label 长度必须在 1–${MAX_ATTRIBUTE_LABEL_CHARS} 之间`,
    };
  }

  const category = item.category;
  if (
    typeof category !== 'string' ||
    !(ATTRIBUTE_CATEGORIES as readonly string[]).includes(category)
  ) {
    return {
      ok: false,
      message: `${position}的 category 必须是 ${ATTRIBUTE_CATEGORIES.join('/')} 之一`,
    };
  }

  const valueType = item.valueType;
  if (
    typeof valueType !== 'string' ||
    !(ATTRIBUTE_VALUE_TYPES as readonly string[]).includes(valueType)
  ) {
    return {
      ok: false,
      message: `${position}的 valueType 必须是 ${ATTRIBUTE_VALUE_TYPES.join('/')} 之一`,
    };
  }

  const description =
    typeof item.description === 'string' ? item.description.trim() : '';
  if (!description || description.length > MAX_ATTRIBUTE_DESCRIPTION_CHARS) {
    return {
      ok: false,
      message: `${position}的 description 长度必须在 1–${MAX_ATTRIBUTE_DESCRIPTION_CHARS} 之间`,
    };
  }

  const examplesRaw = item.examples ?? [];
  if (!Array.isArray(examplesRaw) || examplesRaw.length > MAX_ATTRIBUTE_EXAMPLES) {
    return {
      ok: false,
      message: `${position}的 examples 最多 ${MAX_ATTRIBUTE_EXAMPLES} 条`,
    };
  }
  const examples: string[] = [];
  for (const example of examplesRaw) {
    if (typeof example !== 'string') {
      return { ok: false, message: `${position}的 examples 必须是字符串` };
    }
    const trimmed = example.trim();
    if (!trimmed || trimmed.length > MAX_ATTRIBUTE_EXAMPLE_CHARS) {
      return {
        ok: false,
        message: `${position}的 example 长度必须在 1–${MAX_ATTRIBUTE_EXAMPLE_CHARS} 之间`,
      };
    }
    examples.push(trimmed);
  }

  const maxCharsRaw = item.maxChars ?? DEFAULT_ATTRIBUTE_MAX_CHARS;
  const maxChars =
    typeof maxCharsRaw === 'number' ? maxCharsRaw : Number(maxCharsRaw);
  if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > 40) {
    return { ok: false, message: `${position}的 maxChars 必须是 1–40 的整数` };
  }

  return {
    ok: true,
    value: {
      key,
      label,
      category: category as AttributeCategory,
      valueType: valueType as AttributeValueType,
      description,
      examples,
      maxChars,
    },
  };
}

export function getSessionAttributeDef(
  schema: readonly SessionAttributeDef[],
  key: string,
): SessionAttributeDef | undefined {
  return schema.find((def) => def.key === key);
}

export function isSessionAttributeKey(
  schema: readonly SessionAttributeDef[],
  key: string,
): boolean {
  return schema.some((def) => def.key === key);
}

/** 按类别稳定排序，供管理端与抽取指令展示。 */
export function sortSessionAttributeDefs(
  schema: readonly SessionAttributeDef[],
): SessionAttributeDef[] {
  const order = new Map<string, number>(
    ATTRIBUTE_CATEGORIES.map((category, index) => [category, index]),
  );
  return [...schema].sort(
    (a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99),
  );
}
