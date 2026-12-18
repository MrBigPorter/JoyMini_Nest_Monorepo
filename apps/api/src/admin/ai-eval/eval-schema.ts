/**
 * 数据集 schema（轻量声明式，不引入 JSON Schema 依赖）。
 *
 * 兼容旧格式：
 *   { fields: { question: { type: 'string', required: true, maxLength: 2000 } } }
 *
 * 支持新递归格式：
 *   { type: 'object', properties: { ... }, required: ['question'], additionalProperties: true }
 *
 * 字段类型覆盖 string / number / boolean / string[] / object / array，
 * 并支持中文展示元信息 title / description / placeholder / example。
 * 校验器是纯函数，返回字段级错误，服务层决定抛什么异常。
 */

import { createHash, randomUUID } from 'crypto';
import { validateRequiredFacts } from './required-facts';

export const EVAL_FIELD_TYPES = [
  'string',
  'number',
  'boolean',
  'string[]',
  'object',
  'array',
] as const;

export type EvalFieldType = (typeof EVAL_FIELD_TYPES)[number];

export interface EvalFieldSpec {
  type: EvalFieldType;
  required?: boolean;
  maxLength?: number;
  enum?: string[];
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, EvalFieldSpec>;
  additionalProperties?: boolean;
  items?: EvalFieldSpec;
  title?: string;
  description?: string;
  placeholder?: string;
  example?: unknown;
}

export interface EvalObjectSchema {
  fields: Record<string, EvalFieldSpec>;
  additionalProperties?: boolean;
}

export interface SchemaIssue {
  field: string;
  reason: string;
}

export interface EvalCaseIssue extends SchemaIssue {
  path: string;
  code: string;
}

const MAX_FIELDS = 50;
const MAX_NODES = 500;
const MAX_FIELD_NAME = 64;
const MAX_DEPTH = 16;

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

interface ParseContext {
  issues: SchemaIssue[];
  nodes: { count: number };
}

interface NormalizedInput {
  fields: Record<string, EvalFieldSpec>;
  additionalProperties?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeTextMeta(
  value: Record<string, unknown>,
  path: string,
  issues: SchemaIssue[],
): Pick<EvalFieldSpec, 'title' | 'description' | 'placeholder' | 'example'> {
  const meta: Pick<
    EvalFieldSpec,
    'title' | 'description' | 'placeholder' | 'example'
  > = {};
  for (const key of ['title', 'description', 'placeholder'] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'string') {
        issues.push({ field: path, reason: `${key} 必须是字符串` });
      } else {
        meta[key] = value[key] as string;
      }
    }
  }
  if (value.example !== undefined) {
    meta.example = value.example;
  }
  return meta;
}

function parseItemsBounds(
  value: Record<string, unknown>,
  path: string,
  issues: SchemaIssue[],
): Pick<EvalFieldSpec, 'minItems' | 'maxItems'> {
  const bounds: Pick<EvalFieldSpec, 'minItems' | 'maxItems'> = {};
  if (value.minItems !== undefined) {
    if (
      !Number.isInteger(value.minItems) ||
      (value.minItems as number) < 0 ||
      (value.minItems as number) > 10000
    ) {
      issues.push({ field: path, reason: 'minItems 必须是 0..10000 的整数' });
    } else {
      bounds.minItems = value.minItems as number;
    }
  }
  if (value.maxItems !== undefined) {
    if (
      !Number.isInteger(value.maxItems) ||
      (value.maxItems as number) < 0 ||
      (value.maxItems as number) > 10000
    ) {
      issues.push({ field: path, reason: 'maxItems 必须是 0..10000 的整数' });
    } else {
      bounds.maxItems = value.maxItems as number;
    }
  }
  if (
    bounds.minItems !== undefined &&
    bounds.maxItems !== undefined &&
    bounds.minItems > bounds.maxItems
  ) {
    issues.push({ field: path, reason: 'maxItems 不能小于 minItems' });
  }
  return bounds;
}

function parseRequiredNames(
  value: Record<string, unknown>,
  path: string,
  issues: SchemaIssue[],
): Set<string> {
  const raw = value.required;
  if (!Array.isArray(raw)) return new Set();
  const names = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || item.length === 0) {
      issues.push({ field: path, reason: 'required 必须是字段名字符串数组' });
      continue;
    }
    names.add(item);
  }
  return names;
}

function parseFieldSpec(
  name: string,
  raw: unknown,
  path: string,
  inheritedRequired: boolean,
  ctx: ParseContext,
  depth: number,
): EvalFieldSpec | null {
  if (!name || name.length > MAX_FIELD_NAME) {
    ctx.issues.push({
      field: path || '$',
      reason: `字段名不能为空且不超过 ${MAX_FIELD_NAME} 字符`,
    });
    return null;
  }
  if (depth > MAX_DEPTH) {
    ctx.issues.push({
      field: path,
      reason: `嵌套深度不能超过 ${MAX_DEPTH}`,
    });
    return null;
  }
  ctx.nodes.count += 1;
  if (ctx.nodes.count > MAX_NODES) {
    ctx.issues.push({
      field: path,
      reason: `schema 节点数不能超过 ${MAX_NODES}`,
    });
    return null;
  }
  if (!isPlainObject(raw)) {
    ctx.issues.push({ field: path, reason: '字段定义必须是对象' });
    return null;
  }

  if (!EVAL_FIELD_TYPES.includes(raw.type as EvalFieldType)) {
    ctx.issues.push({
      field: path,
      reason: `type 必须是 ${EVAL_FIELD_TYPES.join('|')}`,
    });
    return null;
  }
  const type = raw.type as EvalFieldType;

  if (
    raw.maxLength !== undefined &&
    (!Number.isInteger(raw.maxLength) ||
      (raw.maxLength as number) < 1 ||
      (raw.maxLength as number) > 20000)
  ) {
    ctx.issues.push({
      field: path,
      reason: 'maxLength 必须是 1..20000 的整数',
    });
    return null;
  }
  if (raw.enum !== undefined) {
    if (
      !Array.isArray(raw.enum) ||
      raw.enum.length === 0 ||
      !raw.enum.every((item) => typeof item === 'string')
    ) {
      ctx.issues.push({ field: path, reason: 'enum 必须是非空字符串数组' });
      return null;
    }
  }

  const required = inheritedRequired || raw.required === true ? true : false;
  const meta = normalizeTextMeta(raw, path, ctx.issues);

  const spec: EvalFieldSpec = {
    type,
    required,
    ...(raw.maxLength !== undefined
      ? { maxLength: raw.maxLength as number }
      : {}),
    ...(raw.enum !== undefined ? { enum: raw.enum as string[] } : {}),
    ...meta,
  };

  if (type === 'string[]' || type === 'array') {
    const bounds = parseItemsBounds(raw, path, ctx.issues);
    Object.assign(spec, bounds);
  }

  if (type === 'object') {
    if (!isPlainObject(raw.properties)) {
      ctx.issues.push({
        field: path,
        reason: 'object 类型必须声明 properties 字段对象',
      });
      return null;
    }
    if (
      raw.additionalProperties !== undefined &&
      typeof raw.additionalProperties !== 'boolean'
    ) {
      ctx.issues.push({
        field: path,
        reason: 'additionalProperties 必须是布尔值',
      });
      return null;
    }
    const childRequired = parseRequiredNames(raw, path, ctx.issues);
    const properties: Record<string, EvalFieldSpec> = {};
    for (const [childName, childRaw] of Object.entries(raw.properties)) {
      const childPath = `${path}.properties.${childName}`;
      const child = parseFieldSpec(
        childName,
        childRaw,
        childPath,
        childRequired.has(childName),
        ctx,
        depth + 1,
      );
      if (child) properties[childName] = child;
    }
    spec.properties = properties;
    if (raw.additionalProperties !== undefined) {
      spec.additionalProperties = raw.additionalProperties as boolean;
    }
  }

  if (type === 'array') {
    if (!isPlainObject(raw.items)) {
      ctx.issues.push({
        field: path,
        reason: 'array 类型必须声明 items 字段定义',
      });
      return null;
    }
    const items = parseFieldSpec(
      'items',
      raw.items,
      `${path}.items`,
      false,
      ctx,
      depth + 1,
    );
    if (!items) return null;
    spec.items = items;
  }

  return spec;
}

function parseRootObject(
  raw: Record<string, unknown>,
  ctx: ParseContext,
): NormalizedInput | null {
  if (
    raw.additionalProperties !== undefined &&
    typeof raw.additionalProperties !== 'boolean'
  ) {
    ctx.issues.push({
      field: '$',
      reason: 'additionalProperties 必须是布尔值',
    });
    return null;
  }
  if (!isPlainObject(raw.properties)) {
    ctx.issues.push({
      field: 'properties',
      reason: '必须是字段对象',
    });
    return null;
  }
  const entries = Object.entries(raw.properties);
  if (entries.length === 0) {
    ctx.issues.push({ field: 'properties', reason: '至少声明一个字段' });
    return null;
  }
  if (entries.length > MAX_FIELDS) {
    ctx.issues.push({
      field: 'properties',
      reason: `字段数不能超过 ${MAX_FIELDS}`,
    });
    return null;
  }
  const requiredNames = parseRequiredNames(raw, '$', ctx.issues);
  const fields: Record<string, EvalFieldSpec> = {};
  for (const [name, fieldRaw] of entries) {
    const spec = parseFieldSpec(
      name,
      fieldRaw,
      name,
      requiredNames.has(name),
      ctx,
      0,
    );
    if (spec) fields[name] = spec;
  }
  const result: NormalizedInput = { fields };
  if (raw.additionalProperties !== undefined) {
    result.additionalProperties = raw.additionalProperties as boolean;
  }
  return result;
}

function parseLegacyFields(
  raw: Record<string, unknown>,
  ctx: ParseContext,
): NormalizedInput | null {
  const fields = raw.fields;
  if (!isPlainObject(fields)) {
    ctx.issues.push({ field: 'fields', reason: '必须是字段对象' });
    return null;
  }
  const entries = Object.entries(fields);
  if (entries.length === 0) {
    ctx.issues.push({ field: 'fields', reason: '至少声明一个字段' });
    return null;
  }
  if (entries.length > MAX_FIELDS) {
    ctx.issues.push({
      field: 'fields',
      reason: `字段数不能超过 ${MAX_FIELDS}`,
    });
    return null;
  }
  const normalized: Record<string, EvalFieldSpec> = {};
  for (const [name, specRaw] of entries) {
    if (!name || name.length > MAX_FIELD_NAME) {
      ctx.issues.push({
        field: name || '$',
        reason: `字段名不能为空且不超过 ${MAX_FIELD_NAME} 字符`,
      });
      continue;
    }
    if (!isPlainObject(specRaw)) {
      ctx.issues.push({ field: name, reason: '字段定义必须是对象' });
      continue;
    }
    const spec = parseFieldSpec(
      name,
      specRaw,
      name,
      specRaw.required === true,
      ctx,
      0,
    );
    if (spec) normalized[name] = spec;
  }
  return { fields: normalized };
}

/** 校验 schema 结构；非法时返回字段级原因，不抛异常。 */
export function validateEvalSchema(raw: unknown): {
  schema?: EvalObjectSchema;
  issues: SchemaIssue[];
} {
  if (!isPlainObject(raw)) {
    return { issues: [{ field: '$', reason: 'schema 必须是对象' }] };
  }
  const ctx: ParseContext = { issues: [], nodes: { count: 0 } };
  const hasLegacyFields = Object.prototype.hasOwnProperty.call(raw, 'fields');
  const parsed = hasLegacyFields
    ? parseLegacyFields(raw, ctx)
    : parseRootObject(raw, ctx);

  if (ctx.issues.length > 0 || !parsed) {
    return {
      issues:
        ctx.issues.length > 0
          ? ctx.issues
          : [{ field: '$', reason: 'schema 非法' }],
    };
  }
  if (Object.keys(parsed.fields).length === 0) {
    return {
      issues: [
        {
          field: hasLegacyFields ? 'fields' : 'properties',
          reason: '至少声明一个字段',
        },
      ],
    };
  }
  const schema: EvalObjectSchema = { fields: parsed.fields };
  if (parsed.additionalProperties !== undefined) {
    schema.additionalProperties = parsed.additionalProperties;
  }
  return { schema, issues: [] };
}

export interface EvalCaseInput {
  externalKey?: string;
  question?: string;
  answer?: string;
  expectedAnswer?: string | null;
  requiredFacts?: unknown;
  expect?: unknown;
  expected?: unknown;
  metadata?: unknown;
  tags?: unknown;
  [key: string]: unknown;
}

function isEmptyInput(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '')
  );
}

function pushIssue(
  issues: EvalCaseIssue[],
  path: string,
  code: string,
  reason: string,
): void {
  issues.push({ field: path, reason, path, code });
}

function validateValue(
  value: unknown,
  spec: EvalFieldSpec,
  path: string,
  issues: EvalCaseIssue[],
  rootRequiredCheck = true,
): void {
  if (isEmptyInput(value)) {
    if (rootRequiredCheck && spec.required) {
      pushIssue(issues, path, 'required', '必填字段缺失');
    }
    return;
  }

  if (spec.type === 'string') {
    if (typeof value !== 'string') {
      pushIssue(issues, path, 'type', '必须是字符串');
      return;
    }
    if (spec.maxLength !== undefined && value.length > spec.maxLength) {
      pushIssue(
        issues,
        path,
        'max_length',
        `长度 ${value.length} 超过上限 ${spec.maxLength}`,
      );
    }
    if (spec.enum && !spec.enum.includes(value)) {
      pushIssue(issues, path, 'enum', `必须是 ${spec.enum.join('|')} 之一`);
    }
    return;
  }

  if (spec.type === 'string[]') {
    if (
      !Array.isArray(value) ||
      !value.every((item) => typeof item === 'string')
    ) {
      pushIssue(issues, path, 'type', '必须是字符串数组');
      return;
    }
    validateArrayBounds(value.length, spec, path, issues);
    return;
  }

  if (spec.type === 'number') {
    if (typeof value !== 'number' || Number.isNaN(value)) {
      pushIssue(issues, path, 'type', '必须是数字');
    }
    return;
  }

  if (spec.type === 'boolean') {
    if (typeof value !== 'boolean') {
      pushIssue(issues, path, 'type', '必须是布尔值');
    }
    return;
  }

  if (spec.type === 'object') {
    if (!isPlainObject(value)) {
      pushIssue(issues, path, 'type', '必须是对象');
      return;
    }
    const properties = spec.properties ?? {};
    for (const [key, childSpec] of Object.entries(properties)) {
      validateValue(value[key], childSpec, `${path}.${key}`, issues, true);
    }
    if (spec.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) {
          pushIssue(issues, `${path}.${key}`, 'unknown_field', '不允许的字段');
        }
      }
    }
    return;
  }

  if (spec.type === 'array') {
    if (!Array.isArray(value)) {
      pushIssue(issues, path, 'type', '必须是数组');
      return;
    }
    validateArrayBounds(value.length, spec, path, issues);
    if (spec.items) {
      value.forEach((item, index) => {
        validateValue(
          item,
          spec.items as EvalFieldSpec,
          `${path}[${index}]`,
          issues,
          false,
        );
      });
    }
  }
}

function validateArrayBounds(
  length: number,
  spec: EvalFieldSpec,
  path: string,
  issues: EvalCaseIssue[],
): void {
  if (spec.minItems !== undefined && length < spec.minItems) {
    pushIssue(
      issues,
      path,
      'min_items',
      `数量 ${length} 低于下限 ${spec.minItems}`,
    );
  }
  if (spec.maxItems !== undefined && length > spec.maxItems) {
    pushIssue(
      issues,
      path,
      'max_items',
      `数量 ${length} 超过上限 ${spec.maxItems}`,
    );
  }
}

/** 按 schema 校验一条用例；返回含字段路径与稳定错误码的结构化错误。 */
export function validateEvalCase(
  input: EvalCaseInput,
  schema: EvalObjectSchema = DEFAULT_EVAL_INPUT_SCHEMA,
): EvalCaseIssue[] {
  const issues: EvalCaseIssue[] = [];
  for (const [field, spec] of Object.entries(schema.fields)) {
    validateValue(input?.[field], spec, field, issues, true);
  }
  // requiredFacts 使用固定结构化校验（唯一 factId / sourceRefs 非空等），
  // 不依赖自定义 schema 是否声明该字段，保证旧数据集也受同一口径约束。
  issues.push(...validateRequiredFacts(input?.requiredFacts));
  return issues;
}

/** 兼容旧调用方的 { field, reason } 投影。 */
export function validateEvalCaseInput(
  input: EvalCaseInput,
  schema: EvalObjectSchema = DEFAULT_EVAL_INPUT_SCHEMA,
): SchemaIssue[] {
  return validateEvalCase(input, schema).map((issue) => ({
    field: issue.field,
    reason: issue.reason,
  }));
}

/** 题干规范化查重键：NFKC、压缩空白、小写；只用于查重不改写入值。 */
export function normalizeEvalQuestionKey(question: string): string {
  return question.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** 手写用例缺省 externalKey。 */
export function generateManualExternalKey(): string {
  return `manual:${randomUUID()}`;
}

/** 导入用例缺省 externalKey：按规范化题干生成稳定键，重复导入保持幂等。 */
export function generateImportExternalKey(question: string): string {
  const hash = createHash('sha256')
    .update(normalizeEvalQuestionKey(question))
    .digest('hex')
    .slice(0, 16);
  return `auto:${hash}`;
}

export function resolveEvalExternalKey(
  externalKey: string | null | undefined,
  question: string,
  source: 'manual' | 'import',
): string {
  const trimmed = externalKey?.trim();
  if (trimmed) return trimmed;
  return source === 'import'
    ? generateImportExternalKey(question)
    : generateManualExternalKey();
}
