/**
 * 数据集 schema（轻量声明式，不引入 JSON Schema 依赖）。
 *
 * 形如：
 *   { fields: { question: { type: 'string', required: true, maxLength: 2000 } } }
 *
 * 只覆盖当前用例字段集合：类型、必填、长度上限、枚举。
 * 校验器是纯函数，返回字段级错误，服务层决定抛什么异常。
 */

export const EVAL_FIELD_TYPES = [
  'string',
  'number',
  'boolean',
  'string[]',
] as const;

export type EvalFieldType = (typeof EVAL_FIELD_TYPES)[number];

export interface EvalFieldSpec {
  type: EvalFieldType;
  required?: boolean;
  maxLength?: number;
  enum?: string[];
}

export interface EvalObjectSchema {
  fields: Record<string, EvalFieldSpec>;
}

export interface SchemaIssue {
  field: string;
  reason: string;
}

const MAX_FIELDS = 50;
const MAX_FIELD_NAME = 64;

/** 默认输入 schema：与现有 DTO 上限保持一致，旧数据按它解释。 */
export const DEFAULT_EVAL_INPUT_SCHEMA: EvalObjectSchema = {
  fields: {
    question: { type: 'string', required: true, maxLength: 2000 },
    answer: { type: 'string', required: true, maxLength: 8000 },
    expectedAnswer: { type: 'string', maxLength: 4000 },
  },
};

/**
 * 默认期望输出 schema：评测对象产出的答案形状。
 * 当前只声明 answer 与引用文档 ID，供 I2 变量映射与报告使用。
 */
export const DEFAULT_EVAL_EXPECTED_OUTPUT_SCHEMA: EvalObjectSchema = {
  fields: {
    answer: { type: 'string', maxLength: 8000 },
    citedDocIds: { type: 'string[]' },
  },
};

/** 校验 schema 结构；非法时返回字段级原因，不抛异常。 */
export function validateEvalSchema(raw: unknown): {
  schema?: EvalObjectSchema;
  issues: SchemaIssue[];
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { issues: [{ field: '$', reason: 'schema 必须是对象' }] };
  }
  const fields = (raw as { fields?: unknown }).fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return { issues: [{ field: 'fields', reason: '必须是字段对象' }] };
  }
  const entries = Object.entries(fields as Record<string, unknown>);
  if (entries.length === 0) {
    return { issues: [{ field: 'fields', reason: '至少声明一个字段' }] };
  }
  if (entries.length > MAX_FIELDS) {
    return {
      issues: [{ field: 'fields', reason: `字段数不能超过 ${MAX_FIELDS}` }],
    };
  }

  const issues: SchemaIssue[] = [];
  const normalized: Record<string, EvalFieldSpec> = {};
  for (const [name, spec] of entries) {
    if (!name || name.length > MAX_FIELD_NAME) {
      issues.push({
        field: name || '$',
        reason: `字段名不能为空且不超过 ${MAX_FIELD_NAME} 字符`,
      });
      continue;
    }
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      issues.push({ field: name, reason: '字段定义必须是对象' });
      continue;
    }
    const value = spec as Record<string, unknown>;
    if (!EVAL_FIELD_TYPES.includes(value.type as EvalFieldType)) {
      issues.push({
        field: name,
        reason: `type 必须是 ${EVAL_FIELD_TYPES.join('|')}`,
      });
      continue;
    }
    if (
      value.maxLength !== undefined &&
      (!Number.isInteger(value.maxLength) ||
        (value.maxLength as number) < 1 ||
        (value.maxLength as number) > 20000)
    ) {
      issues.push({
        field: name,
        reason: 'maxLength 必须是 1..20000 的整数',
      });
      continue;
    }
    if (value.enum !== undefined) {
      if (
        !Array.isArray(value.enum) ||
        value.enum.length === 0 ||
        !value.enum.every((item) => typeof item === 'string')
      ) {
        issues.push({ field: name, reason: 'enum 必须是非空字符串数组' });
        continue;
      }
    }
    normalized[name] = {
      type: value.type as EvalFieldType,
      required: value.required === true,
      ...(value.maxLength !== undefined
        ? { maxLength: value.maxLength as number }
        : {}),
      ...(value.enum !== undefined ? { enum: value.enum as string[] } : {}),
    };
  }

  if (issues.length > 0) return { issues };
  return { schema: { fields: normalized }, issues: [] };
}

export interface EvalCaseInput {
  question?: string;
  answer?: string;
  expectedAnswer?: string | null;
}

/** 按 schema 校验一条用例输入；返回字段级错误（空数组表示通过）。 */
export function validateEvalCaseInput(
  input: EvalCaseInput,
  schema: EvalObjectSchema = DEFAULT_EVAL_INPUT_SCHEMA,
): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  for (const [field, spec] of Object.entries(schema.fields)) {
    const value = input[field as keyof EvalCaseInput];
    const empty =
      value === undefined ||
      value === null ||
      (typeof value === 'string' && value.trim() === '');

    if (empty) {
      if (spec.required) {
        issues.push({ field, reason: '必填字段缺失' });
      }
      continue;
    }

    if (spec.type === 'string') {
      if (typeof value !== 'string') {
        issues.push({ field, reason: '必须是字符串' });
        continue;
      }
      if (spec.maxLength !== undefined && value.length > spec.maxLength) {
        issues.push({
          field,
          reason: `长度 ${value.length} 超过上限 ${spec.maxLength}`,
        });
      }
      if (spec.enum && !spec.enum.includes(value)) {
        issues.push({
          field,
          reason: `必须是 ${spec.enum.join('|')} 之一`,
        });
      }
      continue;
    }

    if (spec.type === 'string[]') {
      if (
        !Array.isArray(value) ||
        !value.every((item) => typeof item === 'string')
      ) {
        issues.push({ field, reason: '必须是字符串数组' });
      }
      continue;
    }

    if (spec.type === 'number' && typeof value !== 'number') {
      issues.push({ field, reason: '必须是数字' });
      continue;
    }
    if (spec.type === 'boolean' && typeof value !== 'boolean') {
      issues.push({ field, reason: '必须是布尔值' });
    }
  }
  return issues;
}
