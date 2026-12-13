import { isBusinessFactKey } from './memory-key-utils';

/**
 * 长期记忆键 schema 的纯模型与校验（不依赖配置中心，避免循环引用）。
 *
 * 业务在管理端登记「允许抽取哪些长期记忆键」；代码负责结构、边界与安全规则。
 * 空数组是合法值，表示自由抽取（与 `session.attributeSchema` 的空数组语义相反）。
 */

export const MEMORY_KEY_KINDS = ['preference', 'fact'] as const;

export type MemoryKeyKind = (typeof MEMORY_KEY_KINDS)[number];

export type MemoryKeyDef = {
  kind: MemoryKeyKind;
  /** 记忆键；与 kind 一起构成身份。 */
  key: string;
  /** 管理端展示名，也写进抽取指令。 */
  label: string;
  /** 抽取语义说明，写进模型指令。 */
  description: string;
  /** 0–5 条示例，帮助模型理解口径。 */
  examples: string[];
  /** 核心槽位：读取时无论相关度如何都常驻注入。 */
  core: boolean;
  /** 停用后不再抽取、不再注入，但历史数据保留。 */
  enabled: boolean;
};

export const MAX_MEMORY_KEY_COUNT = 50;
export const MAX_MEMORY_KEY_LENGTH = 64;
export const MAX_MEMORY_KEY_LABEL_CHARS = 20;
export const MAX_MEMORY_KEY_DESCRIPTION_CHARS = 200;
export const MAX_MEMORY_KEY_EXAMPLES = 5;
export const MAX_MEMORY_KEY_EXAMPLE_CHARS = 40;

const MEMORY_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** 这些键会污染对象原型，任何 schema 都不允许出现。 */
const FORBIDDEN_MEMORY_KEY_NAMES = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * 代码默认清单：与既有 5 个核心槽位一致。
 *
 * 配置从未被覆盖时，抽取与读取行为与改造前保持一致。
 */
export const DEFAULT_MEMORY_KEY_SCHEMA: readonly MemoryKeyDef[] = Object.freeze(
  [
    {
      kind: 'preference',
      key: 'language',
      label: '语言偏好',
      description: '用户偏好的交流语言。',
      examples: ['用中文吧', 'English please'],
      core: true,
      enabled: true,
    },
    {
      kind: 'preference',
      key: 'addressAs',
      label: '称呼',
      description: '用户希望被如何称呼，例如昵称或称谓。',
      examples: ['叫我小王', '叫我一声姐就行'],
      core: true,
      enabled: true,
    },
    {
      kind: 'fact',
      key: 'city',
      label: '城市',
      description: '用户所在或来自的城市。',
      examples: ['我在杭州', '住在上海'],
      core: true,
      enabled: true,
    },
    {
      kind: 'fact',
      key: 'kyc_verified',
      label: '实名状态',
      description: '用户是否已完成实名认证。',
      examples: ['已实名认证', '认证过了'],
      core: true,
      enabled: true,
    },
    {
      kind: 'fact',
      key: 'name',
      label: '姓名',
      description: '用户的真实姓名，区别于称呼。',
      examples: ['我的名字是李明'],
      core: true,
      enabled: true,
    },
  ] satisfies readonly MemoryKeyDef[],
);

export type MemoryKeySchemaResult =
  | { ok: true; value: MemoryKeyDef[] }
  | { ok: false; message: string };

/** 深拷贝默认 schema，避免调用方修改到共享常量。 */
export function cloneDefaultMemoryKeySchema(): MemoryKeyDef[] {
  return DEFAULT_MEMORY_KEY_SCHEMA.map((def) => ({
    ...def,
    examples: [...def.examples],
  }));
}

/**
 * 校验并归一化任意输入（管理端写入值 / DB 历史值 / Redis 缓存值）。
 * 成功时返回全新数组与全新对象，未知字段被丢弃；空数组合法。
 */
export function normalizeMemoryKeySchema(raw: unknown): MemoryKeySchemaResult {
  if (!Array.isArray(raw)) {
    return { ok: false, message: '长期记忆键 schema 必须是数组' };
  }
  if (raw.length > MAX_MEMORY_KEY_COUNT) {
    return {
      ok: false,
      message: `长期记忆键最多 ${MAX_MEMORY_KEY_COUNT} 条`,
    };
  }

  const seen = new Set<string>();
  const value: MemoryKeyDef[] = [];

  for (let index = 0; index < raw.length; index += 1) {
    const parsed = normalizeMemoryKeyDef(raw[index], index);
    if (!parsed.ok) return parsed;
    const identity = `${parsed.value.kind}:${parsed.value.key}`;
    if (seen.has(identity)) {
      return {
        ok: false,
        message: `记忆键重复：${parsed.value.kind}.${parsed.value.key}`,
      };
    }
    seen.add(identity);
    value.push(parsed.value);
  }

  return { ok: true, value };
}

function normalizeMemoryKeyDef(
  raw: unknown,
  index: number,
): { ok: true; value: MemoryKeyDef } | { ok: false; message: string } {
  const position = `第 ${index + 1} 条记忆键`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: `${position}必须是对象` };
  }
  const item = raw as Record<string, unknown>;

  const kind = item.kind;
  if (
    typeof kind !== 'string' ||
    !(MEMORY_KEY_KINDS as readonly string[]).includes(kind)
  ) {
    return {
      ok: false,
      message: `${position}的 kind 必须是 ${MEMORY_KEY_KINDS.join('/')} 之一`,
    };
  }

  const key = typeof item.key === 'string' ? item.key.trim() : '';
  if (!MEMORY_KEY_PATTERN.test(key)) {
    return {
      ok: false,
      message: `${position}的 key 必须以字母开头，只含字母、数字、下划线，最长 ${MAX_MEMORY_KEY_LENGTH}`,
    };
  }
  if (FORBIDDEN_MEMORY_KEY_NAMES.has(key)) {
    return { ok: false, message: `${position}的 key「${key}」不允许使用` };
  }
  if (isBusinessFactKey(key)) {
    return {
      ok: false,
      message: `${position}的 key「${key}」是业务事实，必须实时查询`,
    };
  }

  const label = typeof item.label === 'string' ? item.label.trim() : '';
  if (!label || label.length > MAX_MEMORY_KEY_LABEL_CHARS) {
    return {
      ok: false,
      message: `${position}的 label 长度必须在 1–${MAX_MEMORY_KEY_LABEL_CHARS} 之间`,
    };
  }

  const description =
    typeof item.description === 'string' ? item.description.trim() : '';
  if (!description || description.length > MAX_MEMORY_KEY_DESCRIPTION_CHARS) {
    return {
      ok: false,
      message: `${position}的 description 长度必须在 1–${MAX_MEMORY_KEY_DESCRIPTION_CHARS} 之间`,
    };
  }

  const examplesRaw = item.examples ?? [];
  if (
    !Array.isArray(examplesRaw) ||
    examplesRaw.length > MAX_MEMORY_KEY_EXAMPLES
  ) {
    return {
      ok: false,
      message: `${position}的 examples 最多 ${MAX_MEMORY_KEY_EXAMPLES} 条`,
    };
  }
  const examples: string[] = [];
  for (const example of examplesRaw) {
    if (typeof example !== 'string') {
      return { ok: false, message: `${position}的 examples 必须是字符串` };
    }
    const trimmed = example.trim();
    if (!trimmed || trimmed.length > MAX_MEMORY_KEY_EXAMPLE_CHARS) {
      return {
        ok: false,
        message: `${position}的 example 长度必须在 1–${MAX_MEMORY_KEY_EXAMPLE_CHARS} 之间`,
      };
    }
    examples.push(trimmed);
  }

  return {
    ok: true,
    value: {
      kind: kind as MemoryKeyKind,
      key,
      label,
      description,
      examples,
      core: item.core === true,
      enabled: item.enabled !== false,
    },
  };
}

export function findMemoryKeyDef(
  schema: readonly MemoryKeyDef[],
  kind: string,
  key: string,
): MemoryKeyDef | undefined {
  return schema.find((def) => def.kind === kind && def.key === key);
}

export type MemoryKeyGateResult =
  | 'allow_unknown'
  | 'dropped_unknown'
  | 'disabled'
  | 'kind_corrected'
  | 'business';

export type MemoryKeyGateDecision = {
  keep: boolean;
  /** 生效 kind；kind 纠正时与输入不同。 */
  kind: MemoryKeyKind;
  /** 仅命中了治理规则时返回，供调用方计数。 */
  result?: MemoryKeyGateResult;
};

/**
 * 抽取候选的键门禁（纯函数，便于单测）。
 *
 * - 空 schema = 自由抽取：全部放行；
 * - 已登记且启用：放行；
 * - 已登记但停用：拒绝；
 * - 未登记：按策略 allow 放行（标未登记）或 drop 丢弃；
 * - 同 key 仅登记在另一 kind：按 schema 纠正 kind；
 * - 同 key 在多个 kind 都启用：无法唯一纠正，按未知键策略处理。
 */
export function gateMemoryKey(
  kind: MemoryKeyKind,
  key: string,
  schema: readonly MemoryKeyDef[],
  policy: 'allow' | 'drop',
): MemoryKeyGateDecision {
  if (schema.length === 0) return { keep: true, kind };

  const direct = findMemoryKeyDef(schema, kind, key);
  if (direct) {
    return direct.enabled
      ? { keep: true, kind }
      : { keep: false, kind, result: 'disabled' };
  }

  const sameKey = schema.filter((def) => def.key === key);
  if (sameKey.length === 0) {
    return policy === 'drop'
      ? { keep: false, kind, result: 'dropped_unknown' }
      : { keep: true, kind, result: 'allow_unknown' };
  }

  const enabledKinds = [
    ...new Set(sameKey.filter((def) => def.enabled).map((def) => def.kind)),
  ];
  if (enabledKinds.length === 1) {
    return { keep: true, kind: enabledKinds[0], result: 'kind_corrected' };
  }
  return { keep: false, kind, result: 'disabled' };
}
