'use client';

import { useMemo, useState } from 'react';
import { Button } from '@repo/ui';
import { aiQualityApi } from '@/api';
import type {
  EvalDataset,
  EvalObjectSchema,
  EvalSchemaNode,
} from '@/type/types';
import {
  DATASET_TEMPLATES,
  errorMessage,
  normalizeDatasetSchema,
  type DatasetTemplate,
} from './dataset-governance-lib';

interface Props {
  onCancel: () => void;
  onCreated: (dataset: EvalDataset) => void;
  existingDatasets?: EvalDataset[];
}

type Step = 'basic' | 'source' | 'schema';
type SourceMode = 'template' | 'clone';

interface WizardField {
  key: string;
  node: EvalSchemaNode;
}

const PURPOSE_OPTIONS = [
  { value: '', label: '不指定' },
  { value: 'rag', label: 'rag' },
  { value: 'intent', label: 'intent' },
  { value: 'task', label: 'task' },
  { value: 'conversation', label: 'conversation' },
  { value: 'other', label: 'other' },
] as const;

const ALLOWED_TYPES = new Set([
  'string',
  'number',
  'boolean',
  'string[]',
  'object',
  'array',
]);

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function validateSchemaNode(
  raw: unknown,
  path: string,
  depth = 0,
): string | null {
  if (depth > 12) return `${path} 嵌套层级过深`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return `${path} 必须是对象`;
  }
  const node = raw as Record<string, unknown>;
  if (typeof node.type !== 'string' || !ALLOWED_TYPES.has(node.type)) {
    return `${path}.type 不支持：${String(node.type ?? '缺失')}`;
  }
  if (node.type === 'object') {
    const properties = (node.properties ?? node.fields) as
      | Record<string, unknown>
      | undefined;
    if (
      properties !== undefined &&
      (!properties ||
        typeof properties !== 'object' ||
        Array.isArray(properties))
    ) {
      return `${path}.properties 必须是对象`;
    }
    if (properties) {
      for (const [key, child] of Object.entries(properties)) {
        const issue = validateSchemaNode(
          child,
          `${path}.properties.${key}`,
          depth + 1,
        );
        if (issue) return issue;
      }
    }
  }
  if (node.type === 'array' && node.items !== undefined) {
    const issue = validateSchemaNode(node.items, `${path}.items`, depth + 1);
    if (issue) return issue;
  }
  if (node.type === 'string[]' && node.items !== undefined) {
    const issue = validateSchemaNode(node.items, `${path}.items`, depth + 1);
    if (issue) return issue;
  }
  return null;
}

function validateSchemaRoot(raw: unknown, path: string): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return `${path} 必须是对象`;
  }
  const root = raw as Record<string, unknown>;
  const properties = (root.properties ?? root.fields) as
    | Record<string, unknown>
    | undefined;
  if (
    !properties ||
    typeof properties !== 'object' ||
    Array.isArray(properties) ||
    Object.keys(properties).length === 0
  ) {
    return `${path} 缺少字段定义`;
  }
  for (const [key, child] of Object.entries(properties)) {
    const issue = validateSchemaNode(child, `${path}.properties.${key}`);
    if (issue) return issue;
  }
  return null;
}

function fieldsFromSchema(schema: EvalObjectSchema | null | undefined) {
  if (!schema) return [];
  const normalized = normalizeDatasetSchema(schema);
  return Object.entries(normalized.fields).map(([key, node]) => ({
    key,
    node: cloneJson(node),
  }));
}

function buildInputSchema(fields: WizardField[]): EvalObjectSchema {
  const properties: Record<string, EvalSchemaNode> = {};
  const required: string[] = [];
  for (const field of fields) {
    const { required: isRequired, ...rest } = field.node;
    properties[field.key] = rest;
    if (isRequired) required.push(field.key);
  }
  return {
    type: 'object',
    properties,
    required,
    additionalProperties: true,
  };
}

function buildSchemaJson(
  fields: WizardField[],
  expectedOutputSchema: EvalObjectSchema | null,
): string {
  return JSON.stringify(
    {
      inputSchema: buildInputSchema(fields),
      expectedOutputSchema: expectedOutputSchema ?? {
        type: 'object',
        properties: {},
      },
    },
    null,
    2,
  );
}

export function DatasetCreateWizard({
  onCancel,
  onCreated,
  existingDatasets = [],
}: Props) {
  const [step, setStep] = useState<Step>('basic');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [purpose, setPurpose] = useState('');
  const [owner, setOwner] = useState('');
  const [sourceMode, setSourceMode] = useState<SourceMode>('template');
  const [templateId, setTemplateId] = useState<DatasetTemplate['id']>('rag');
  const [cloneSourceId, setCloneSourceId] = useState('');
  const [fields, setFields] = useState<WizardField[]>([]);
  const [expectedOutputSchema, setExpectedOutputSchema] =
    useState<EvalObjectSchema | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [schemaJson, setSchemaJson] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const selectedTemplate = useMemo(
    () => DATASET_TEMPLATES.find((item) => item.id === templateId),
    [templateId],
  );

  const goToSource = () => {
    if (!name.trim()) {
      setError('请填写数据集名称');
      return;
    }
    if (name.trim().toLowerCase().startsWith('e2e:')) {
      setError('数据集名称不能以 e2e: 开头（保留给 harness 快照）');
      return;
    }
    setError('');
    setStep('source');
  };

  const goToSchema = () => {
    if (sourceMode === 'clone') return;
    const template = selectedTemplate ?? DATASET_TEMPLATES[0];
    const nextFields = fieldsFromSchema(template.inputSchema);
    const nextExpected = cloneJson(
      template.expectedOutputSchema ?? { type: 'object', properties: {} },
    );
    setFields(nextFields);
    setExpectedOutputSchema(nextExpected);
    setSchemaJson(buildSchemaJson(nextFields, nextExpected));
    setAdvanced(false);
    setError('');
    setStep('schema');
  };

  const toggleAdvanced = () => {
    if (!advanced) {
      setSchemaJson(buildSchemaJson(fields, expectedOutputSchema));
      setError('');
      setAdvanced(true);
      return;
    }
    try {
      const parsed = JSON.parse(schemaJson) as {
        inputSchema?: unknown;
        expectedOutputSchema?: unknown;
      };
      const issue = validateSchemaRoot(parsed?.inputSchema, 'inputSchema');
      if (issue) {
        setError(`Schema 校验失败：${issue}`);
        return;
      }
      const nextFields = fieldsFromSchema(
        parsed.inputSchema as EvalObjectSchema,
      );
      setFields(nextFields);
      setExpectedOutputSchema(
        (parsed.expectedOutputSchema as EvalObjectSchema) ?? null,
      );
      setAdvanced(false);
      setError('');
    } catch {
      setError('Schema 不是合法 JSON，请检查后再切换回来');
    }
  };

  const updateField = (key: string, patch: Partial<EvalSchemaNode>) => {
    setFields((prev) =>
      prev.map((field) =>
        field.key === key
          ? { ...field, node: { ...field.node, ...patch } }
          : field,
      ),
    );
  };

  const addField = () => {
    setFields((prev) => {
      let index = 1;
      while (prev.some((field) => field.key === `custom_field_${index}`)) {
        index += 1;
      }
      return [
        ...prev,
        {
          key: `custom_field_${index}`,
          node: { type: 'string', title: '自定义字段', required: false },
        },
      ];
    });
  };

  const metadata = () => {
    const result: Record<string, string> = {};
    if (purpose.trim()) result.purpose = purpose.trim();
    if (owner.trim()) result.owner = owner.trim();
    return result;
  };

  const submitClone = async () => {
    setError('');
    if (!cloneSourceId) {
      setError('请选择要复制的数据集');
      return;
    }
    setSubmitting(true);
    try {
      const meta = metadata();
      const created = await aiQualityApi.cloneDataset(cloneSourceId, {
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
        ...(owner.trim() ? { owner: owner.trim() } : {}),
        ...(Object.keys(meta).length > 0 ? { metadata: meta } : {}),
      });
      onCreated(created);
    } catch (err) {
      setError(errorMessage(err, '克隆失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const resolveSchemaPayload = (): {
    inputSchema: EvalObjectSchema;
    expectedOutputSchema: EvalObjectSchema;
  } | null => {
    if (advanced) {
      let parsed: {
        inputSchema?: unknown;
        expectedOutputSchema?: unknown;
      };
      try {
        parsed = JSON.parse(schemaJson);
      } catch {
        setError('Schema 不是合法 JSON，请检查格式');
        return null;
      }
      const inputIssue = validateSchemaRoot(parsed?.inputSchema, 'inputSchema');
      if (inputIssue) {
        setError(`Schema 校验失败：${inputIssue}`);
        return null;
      }
      if (parsed?.expectedOutputSchema !== undefined) {
        const expectedIssue = validateSchemaRoot(
          parsed.expectedOutputSchema,
          'expectedOutputSchema',
        );
        // 允许空对象占位（尚未配置期望输出 schema）。
        const isEmptyPlaceholder =
          parsed.expectedOutputSchema &&
          typeof parsed.expectedOutputSchema === 'object' &&
          Object.keys(parsed.expectedOutputSchema as object).length === 0;
        if (expectedIssue && !isEmptyPlaceholder) {
          setError(`Schema 校验失败：${expectedIssue}`);
          return null;
        }
      }
      return {
        inputSchema: parsed.inputSchema as EvalObjectSchema,
        expectedOutputSchema:
          (parsed.expectedOutputSchema as EvalObjectSchema) ?? {
            type: 'object',
            properties: {},
          },
      };
    }
    if (fields.length === 0) {
      setError('Schema 校验失败：至少需要一个字段');
      return null;
    }
    return {
      inputSchema: buildInputSchema(fields),
      expectedOutputSchema: expectedOutputSchema ?? {
        type: 'object',
        properties: {},
      },
    };
  };

  const submitCreate = async () => {
    if (submitting) return;
    setError('');
    const schemaPayload = resolveSchemaPayload();
    if (!schemaPayload) return;
    setSubmitting(true);
    try {
      const meta = metadata();
      const created = await aiQualityApi.createDataset({
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        inputSchema: schemaPayload.inputSchema as Record<string, unknown>,
        expectedOutputSchema: schemaPayload.expectedOutputSchema as Record<
          string,
          unknown
        >,
        ...(Object.keys(meta).length > 0 ? { metadata: meta } : {}),
      });
      onCreated(created);
    } catch (err) {
      setError(errorMessage(err, '创建失败'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-xl border border-blue-200 bg-white p-4 dark:border-blue-500/30 dark:bg-gray-900">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          创建数据集
          <span className="ml-2 text-xs font-normal text-gray-500">
            {step === 'basic'
              ? '第 1 步：基本信息'
              : step === 'source'
                ? '第 2 步：选择模板或复制来源'
                : '第 3 步：确认字段 Schema'}
          </span>
        </h3>
        <Button size="sm" variant="outline" onClick={onCancel}>
          取消
        </Button>
      </div>

      {error ? (
        <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {step === 'basic' ? (
        <div className="space-y-3">
          <label className="block text-xs text-gray-600 dark:text-gray-300">
            数据集名称 *
            <input
              aria-label="数据集名称"
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm dark:border-white/10 dark:bg-gray-800"
              placeholder="例如：refund-golden"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="block text-xs text-gray-600 dark:text-gray-300">
            数据集描述
            <input
              aria-label="数据集描述"
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm dark:border-white/10 dark:bg-gray-800"
              placeholder="这份题库用于什么回归"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-gray-600 dark:text-gray-300">
              数据集用途
              <select
                aria-label="数据集用途"
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm dark:border-white/10 dark:bg-gray-800"
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
              >
                {PURPOSE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs text-gray-600 dark:text-gray-300">
              数据集负责人
              <input
                aria-label="数据集负责人"
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm dark:border-white/10 dark:bg-gray-800"
                placeholder="例如：qa"
                value={owner}
                onChange={(e) => setOwner(e.target.value)}
              />
            </label>
          </div>
          <div className="flex justify-end">
            <Button size="sm" onClick={goToSource}>
              下一步
            </Button>
          </div>
        </div>
      ) : null}

      {step === 'source' ? (
        <div className="space-y-3">
          <h4 className="text-sm font-medium">选择创建方式</h4>
          <div className="grid gap-2 sm:grid-cols-2">
            {DATASET_TEMPLATES.map((template) => {
              const active =
                sourceMode === 'template' && templateId === template.id;
              return (
                <button
                  key={template.id}
                  type="button"
                  aria-pressed={active}
                  className={
                    active
                      ? 'rounded-lg border border-primary-500 p-3 text-left text-sm'
                      : 'rounded-lg border p-3 text-left text-sm hover:border-primary-400 dark:border-white/10'
                  }
                  onClick={() => {
                    setSourceMode('template');
                    setTemplateId(template.id);
                  }}
                >
                  <div className="font-medium">{template.name}</div>
                  <div className="mt-1 text-xs text-gray-500">
                    {template.description}
                  </div>
                </button>
              );
            })}
            <button
              type="button"
              aria-pressed={sourceMode === 'clone'}
              className={
                sourceMode === 'clone'
                  ? 'rounded-lg border border-primary-500 p-3 text-left text-sm'
                  : 'rounded-lg border p-3 text-left text-sm hover:border-primary-400 dark:border-white/10'
              }
              onClick={() => setSourceMode('clone')}
            >
              <div className="font-medium">复制已有数据集</div>
              <div className="mt-1 text-xs text-gray-500">
                复制源数据集的 schema 与已发布用例，安全派生新数据集
              </div>
            </button>
          </div>

          {sourceMode === 'clone' ? (
            <div className="space-y-2">
              <label className="block text-xs text-gray-600 dark:text-gray-300">
                选择要复制的数据集
                <select
                  aria-label="选择要复制的数据集"
                  className="mt-1 w-full rounded-lg border px-3 py-2 text-sm dark:border-white/10 dark:bg-gray-800"
                  value={cloneSourceId}
                  onChange={(e) => setCloneSourceId(e.target.value)}
                >
                  <option value="">请选择源数据集</option>
                  {existingDatasets.map((dataset) => (
                    <option key={dataset.id} value={dataset.id}>
                      {dataset.name}
                    </option>
                  ))}
                </select>
              </label>
              {existingDatasets.length === 0 ? (
                <div className="text-xs text-gray-500">暂无可复制的数据集</div>
              ) : null}
            </div>
          ) : selectedTemplate ? (
            <div className="rounded-lg border bg-gray-50 p-3 text-xs text-gray-600 dark:border-white/10 dark:bg-gray-800 dark:text-gray-300">
              <div className="font-medium">
                预设用途：{selectedTemplate.purpose}
              </div>
              <div className="mt-1">
                默认字段：
                {fieldsFromSchema(selectedTemplate.inputSchema)
                  .map((field) => field.node.title ?? field.key)
                  .join('、')}
              </div>
            </div>
          ) : null}

          <div className="flex justify-between">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setError('');
                setStep('basic');
              }}
            >
              上一步
            </Button>
            {sourceMode === 'clone' ? (
              <Button
                size="sm"
                disabled={submitting}
                onClick={() => void submitClone()}
              >
                {submitting ? '克隆中…' : '确认克隆'}
              </Button>
            ) : (
              <Button size="sm" onClick={goToSchema}>
                下一步
              </Button>
            )}
          </div>
        </div>
      ) : null}

      {step === 'schema' ? (
        <div className="space-y-3">
          <div className="text-xs text-gray-500">数据集名称：{name}</div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-medium">字段预览</h4>
            <Button size="sm" variant="outline" onClick={toggleAdvanced}>
              {advanced ? '返回字段编辑' : '高级 JSON 模式'}
            </Button>
          </div>

          {advanced ? (
            <div>
              <textarea
                aria-label="数据集 Schema JSON"
                className="h-64 w-full rounded-lg border p-2 font-mono text-xs dark:border-white/10 dark:bg-gray-800"
                value={schemaJson}
                onChange={(e) => setSchemaJson(e.target.value)}
              />
              <p className="mt-1 text-xs text-gray-500">
                结构化 JSON：{'{ inputSchema, expectedOutputSchema }'}；支持
                string / number / boolean / string[] / object / array 递归嵌套。
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {fields.map((field) => (
                <div
                  key={field.key}
                  className="grid gap-2 rounded-lg border p-2 text-xs dark:border-white/10 sm:grid-cols-[1fr_120px_auto]"
                >
                  <div>
                    <div className="mb-1 font-mono text-[11px] text-gray-500">
                      {field.key}
                    </div>
                    <input
                      aria-label={`字段 ${field.key} 标题`}
                      className="w-full rounded border px-2 py-1 text-sm dark:border-white/10 dark:bg-gray-800"
                      placeholder="中文字段名"
                      value={field.node.title ?? ''}
                      onChange={(e) =>
                        updateField(field.key, { title: e.target.value })
                      }
                    />
                  </div>
                  <select
                    aria-label={`字段 ${field.key} 类型`}
                    className="rounded border px-2 py-1 text-sm dark:border-white/10 dark:bg-gray-800"
                    value={field.node.type}
                    onChange={(e) =>
                      updateField(field.key, {
                        type: e.target.value as EvalSchemaNode['type'],
                      })
                    }
                  >
                    <option value="string">文本</option>
                    <option value="number">数字</option>
                    <option value="boolean">布尔</option>
                    <option value="string[]">标签/字符串数组</option>
                    <option value="object">对象</option>
                    <option value="array">数组</option>
                  </select>
                  <label className="flex items-center gap-1 text-gray-600 dark:text-gray-300">
                    <input
                      type="checkbox"
                      aria-label={`字段 ${field.key} 必填`}
                      checked={field.node.required === true}
                      onChange={(e) =>
                        updateField(field.key, { required: e.target.checked })
                      }
                    />
                    必填
                  </label>
                </div>
              ))}
              <Button size="sm" variant="outline" onClick={addField}>
                添加字段
              </Button>
            </div>
          )}

          <div className="flex justify-between">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setError('');
                setStep('source');
              }}
            >
              上一步
            </Button>
            <Button
              size="sm"
              disabled={submitting}
              onClick={() => void submitCreate()}
            >
              {submitting ? '创建中…' : '确认创建'}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
