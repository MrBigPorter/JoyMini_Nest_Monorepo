/**
 * 判官输出定义驱动的分数解析。
 *
 * 支持两种定义形态：
 * - `{ fields: [{ name, type, min?, max? }] }`（内置判官沿用）
 * - `{ type: 'BOOLEAN' | 'NUMERIC' | 'CATEGORICAL', min?, max?, categories? }`
 *
 * 解析失败统一抛 `JudgeOutputError`，由调用方落 `judge_error`，绝不记 0 分。
 */

export type ScoreType = 'BOOLEAN' | 'NUMERIC' | 'CATEGORICAL';

export interface NormalizedScoreDefinition {
  type: ScoreType;
  fieldName?: string;
  min?: number;
  max?: number;
  categories?: string[];
}

export interface ParsedScore {
  scoreType: ScoreType;
  value: number | null;
  booleanValue: boolean | null;
  category: string | null;
  clamped: boolean;
}

export class JudgeOutputError extends Error {
  readonly kind = 'output_format';
  constructor(
    message: string,
    readonly rawOutput: string,
  ) {
    super(message);
    this.name = 'JudgeOutputError';
  }
}

export function normalizeScoreDefinition(
  definition: unknown,
): NormalizedScoreDefinition {
  if (!definition || typeof definition !== 'object') {
    throw new Error('outputDefinition 缺失');
  }
  const record = definition as Record<string, unknown>;
  const explicit = record.type ?? record.scoreType;
  if (typeof explicit === 'string') {
    const type = explicit.toUpperCase() as ScoreType;
    if (type === 'BOOLEAN') return { type };
    if (type === 'NUMERIC') {
      return {
        type,
        fieldName: stringOrUndefined(record.field ?? record.name),
        min: numberOrUndefined(record.min),
        max: numberOrUndefined(record.max),
      };
    }
    if (type === 'CATEGORICAL') {
      const categories = Array.isArray(record.categories)
        ? record.categories.filter(
            (item): item is string => typeof item === 'string',
          )
        : [];
      if (categories.length === 0) {
        throw new Error('CATEGORICAL 输出定义必须提供 categories');
      }
      return {
        type,
        fieldName: stringOrUndefined(record.field ?? record.name),
        categories,
      };
    }
    throw new Error(`未知 outputDefinition.type: ${explicit}`);
  }

  const fields = Array.isArray(record.fields) ? record.fields : [];
  const booleanField = fields.find(
    (field) => field && typeof field === 'object' && field.type === 'boolean',
  ) as { name?: string } | undefined;
  if (booleanField) {
    return { type: 'BOOLEAN', fieldName: booleanField.name };
  }
  const numericField = fields.find(
    (field) => field && typeof field === 'object' && field.type === 'number',
  ) as { name?: string; min?: number; max?: number } | undefined;
  if (numericField) {
    return {
      type: 'NUMERIC',
      fieldName: numericField.name,
      min: numericField.min,
      max: numericField.max,
    };
  }
  throw new Error('outputDefinition 未声明可识别的分数类型');
}

export function parseScoreByOutputDefinition(
  definition: unknown,
  raw: string,
): ParsedScore {
  const normalized = normalizeScoreDefinition(definition);
  const parsed = parseRawJson(raw);

  if (normalized.type === 'BOOLEAN') {
    const candidate = pick(parsed, [
      normalized.fieldName,
      'booleanValue',
      'pass',
      'faithful',
      'correct',
      'score',
    ]);
    const booleanValue = coerceBoolean(candidate);
    if (booleanValue === null) {
      throw new JudgeOutputError('判官输出缺少可解析的布尔结论', raw);
    }
    return {
      scoreType: 'BOOLEAN',
      value: null,
      booleanValue,
      category: null,
      clamped: false,
    };
  }

  if (normalized.type === 'NUMERIC') {
    const candidate = pick(parsed, [
      normalized.fieldName,
      'value',
      'score',
    ]);
    const numeric = coerceNumber(candidate);
    if (numeric === null) {
      throw new JudgeOutputError('判官输出缺少可解析的数值结论', raw);
    }
    if (
      (normalized.min !== undefined && numeric < normalized.min) ||
      (normalized.max !== undefined && numeric > normalized.max)
    ) {
      const clamped = Math.min(
        normalized.max ?? Number.POSITIVE_INFINITY,
        Math.max(normalized.min ?? Number.NEGATIVE_INFINITY, numeric),
      );
      return {
        scoreType: 'NUMERIC',
        value: clamped,
        booleanValue: null,
        category: null,
        clamped: true,
      };
    }
    return {
      scoreType: 'NUMERIC',
      value: numeric,
      booleanValue: null,
      category: null,
      clamped: false,
    };
  }

  const candidate = pick(parsed, [
    normalized.fieldName,
    'category',
    'value',
  ]);
  const category = typeof candidate === 'string' ? candidate.trim() : '';
  if (!category || !normalized.categories?.includes(category)) {
    throw new JudgeOutputError(
      `判官输出分类不在枚举内: ${String(candidate ?? '')}`,
      raw,
    );
  }
  return {
    scoreType: 'CATEGORICAL',
    value: null,
    booleanValue: null,
    category,
    clamped: false,
  };
}

function parseRawJson(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  try {
    return JSON.parse(fenced);
  } catch {
    // 纯文本输出：布尔/分类/数字由后续 coerce 处理。
    return fenced;
  }
}

function pick(source: unknown, keys: Array<string | undefined>): unknown {
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    const record = source as Record<string, unknown>;
    for (const key of keys) {
      if (key && record[key] !== undefined) return record[key];
    }
    return undefined;
  }
  return source;
}

function coerceBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', 'yes', 'pass', 'passed', '1'].includes(normalized)) return true;
    if (['false', 'no', 'fail', 'failed', '0'].includes(normalized)) return false;
  }
  return null;
}

function coerceNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }
  return null;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
