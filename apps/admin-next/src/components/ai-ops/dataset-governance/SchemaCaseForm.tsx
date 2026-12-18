'use client';

import { useMemo, useState } from 'react';
import { Button } from '@repo/ui';
import type { EvalObjectSchema, EvalSchemaNode } from '@/type/types';
import {
  type CaseValidationIssue,
  fieldLabel,
  formatPathLabel,
  normalizeDatasetSchema,
  REQUIRED_FACTS_SCHEMA_NODE,
  validateCaseAgainstSchema,
} from './dataset-governance-lib';

export interface SchemaCaseFormProps {
  schema: EvalObjectSchema | null | undefined;
  value: Record<string, any>;
  onChange: (next: Record<string, any>) => void;
  onSubmit?: (value: Record<string, any>) => void;
  submitLabel?: string;
  submitting?: boolean;
  onCancel?: () => void;
  cancelLabel?: string;
  externalErrors?: Array<{ path: string; message: string }>;
}

type PathSegment = string | number;

function pathToString(segments: PathSegment[]): string {
  let result = '';
  for (const segment of segments) {
    if (typeof segment === 'number') {
      result += `[${segment}]`;
    } else {
      result += result ? `.${segment}` : segment;
    }
  }
  return result;
}

function setIn(source: unknown, segments: PathSegment[], value: unknown): any {
  if (segments.length === 0) return value;
  const [head, ...rest] = segments;
  if (typeof head === 'number') {
    const next = Array.isArray(source) ? [...source] : [];
    next[head] = setIn(next[head], rest, value);
    return next;
  }
  const next =
    source && typeof source === 'object' && !Array.isArray(source)
      ? { ...(source as Record<string, unknown>) }
      : {};
  next[head] = setIn((next as Record<string, unknown>)[head], rest, value);
  return next;
}

function defaultArrayItem(node?: EvalSchemaNode): unknown {
  switch (node?.type) {
    case 'object':
      return {};
    case 'array':
      return [];
    case 'boolean':
      return false;
    case 'number':
      return 0;
    case 'string[]':
      return [];
    default:
      return '';
  }
}

interface FieldEditorProps {
  name: string;
  node: EvalSchemaNode;
  path: PathSegment[];
  root: Record<string, any>;
  onRootChange: (next: Record<string, any>) => void;
  issues: CaseValidationIssue[];
}

function FieldEditor({
  name,
  node,
  path,
  root,
  onRootChange,
  issues,
}: FieldEditorProps) {
  const label = fieldLabel(name, node);
  const pathString = pathToString(path);
  let current: any = root;
  for (const segment of path) {
    if (current == null || typeof current !== 'object') {
      current = undefined;
      break;
    }
    current = current[segment];
  }
  const update = (nextValue: unknown) => {
    onRootChange(setIn(root, path, nextValue));
  };
  const hasIssue = issues.some(
    (issue) =>
      issue.path === pathString ||
      issue.path.startsWith(`${pathString}.`) ||
      issue.path.startsWith(`${pathString}[`),
  );
  const ariaInvalid = hasIssue ? true : undefined;

  const header = (
    <div className="text-xs font-medium text-gray-600 dark:text-gray-300">
      {label}
      {node.required ? ' *' : ''}
    </div>
  );
  const help =
    node.description || node.placeholder || node.example !== undefined ? (
      <div className="text-[11px] text-gray-400">
        {node.description}
        {node.placeholder && !node.description
          ? `例如：${String(node.placeholder)}`
          : ''}
        {node.example !== undefined
          ? `（示例：${
              typeof node.example === 'string'
                ? node.example
                : JSON.stringify(node.example)
            }）`
          : ''}
      </div>
    ) : null;

  if (node.type === 'boolean') {
    return (
      <div className="space-y-1">
        {header}
        <label className="flex items-center gap-1 text-sm">
          <input
            type="checkbox"
            aria-label={label}
            aria-invalid={ariaInvalid}
            checked={current === true}
            onChange={(e) => update(e.target.checked)}
          />
          是
        </label>
        {help}
      </div>
    );
  }

  if (node.type === 'number') {
    return (
      <div className="space-y-1">
        {header}
        <input
          type="number"
          aria-label={label}
          aria-invalid={ariaInvalid}
          className="w-full rounded-lg border px-2 py-1 text-sm dark:border-white/10 dark:bg-gray-800"
          value={current === undefined || current === null ? '' : current}
          onChange={(e) => {
            const raw = e.target.value;
            update(raw === '' ? undefined : Number(raw));
          }}
        />
        {help}
      </div>
    );
  }

  if (node.type === 'string[]') {
    const list = Array.isArray(current)
      ? current.filter((item: unknown) => typeof item === 'string')
      : [];
    return (
      <div className="space-y-1">
        {header}
        <textarea
          aria-label={label}
          aria-invalid={ariaInvalid}
          className="h-16 w-full rounded-lg border p-2 text-sm dark:border-white/10 dark:bg-gray-800"
          placeholder="多个值用逗号或换行分隔"
          value={list.join(', ')}
          onChange={(e) =>
            update(
              e.target.value
                .split(/[,，\n]/)
                .map((item) => item.trim())
                .filter(Boolean),
            )
          }
        />
        {help}
      </div>
    );
  }

  if (node.type === 'string') {
    const text = typeof current === 'string' ? current : '';
    const longField =
      name === 'question' ||
      name === 'answer' ||
      name === 'expectedAnswer' ||
      (node.maxLength ?? 0) >= 500;
    return (
      <div className="space-y-1">
        {header}
        {longField ? (
          <textarea
            aria-label={label}
            aria-invalid={ariaInvalid}
            className="h-20 w-full rounded-lg border p-2 text-sm dark:border-white/10 dark:bg-gray-800"
            placeholder={node.placeholder}
            value={text}
            onChange={(e) => update(e.target.value)}
          />
        ) : (
          <input
            aria-label={label}
            aria-invalid={ariaInvalid}
            className="w-full rounded-lg border px-2 py-1 text-sm dark:border-white/10 dark:bg-gray-800"
            placeholder={node.placeholder}
            value={text}
            onChange={(e) => update(e.target.value)}
          />
        )}
        {help}
      </div>
    );
  }

  if (node.type === 'array') {
    const items = Array.isArray(current) ? current : [];
    const itemLabel = (index: number) => `${label} 第 ${index + 1} 项`;
    return (
      <div className="space-y-2">
        {header}
        {items.map((item, index) => {
          const itemPath = [...path, index];
          if (node.items?.type === 'object') {
            const properties = node.items.properties ?? {};
            return (
              <div
                key={index}
                role="group"
                aria-label={itemLabel(index)}
                className="rounded-lg border p-2 dark:border-white/10"
              >
                <div className="mb-1 flex items-center justify-between text-[11px] text-gray-500">
                  <span>{itemLabel(index)}</span>
                  <button
                    type="button"
                    className="text-red-600 hover:underline"
                    onClick={() => update(items.filter((_, i) => i !== index))}
                  >
                    删除{label} 第 {index + 1} 项
                  </button>
                </div>
                <div className="space-y-2">
                  {Object.entries(properties).map(([key, child]) => (
                    <FieldEditor
                      key={key}
                      name={key}
                      node={child}
                      path={[...itemPath, key]}
                      root={root}
                      onRootChange={onRootChange}
                      issues={issues}
                    />
                  ))}
                </div>
              </div>
            );
          }
          const primitiveLabel = itemLabel(index);
          const itemNode: EvalSchemaNode = node.items ?? { type: 'string' };
          return (
            <div key={index} className="flex items-start gap-2">
              <div className="flex-1">
                {itemNode.type === 'boolean' ? (
                  <label className="flex items-center gap-1 text-sm">
                    <input
                      type="checkbox"
                      aria-label={primitiveLabel}
                      checked={item === true}
                      onChange={(e) => {
                        const next = [...items];
                        next[index] = e.target.checked;
                        update(next);
                      }}
                    />
                    {primitiveLabel}
                  </label>
                ) : (
                  <input
                    aria-label={primitiveLabel}
                    type={itemNode.type === 'number' ? 'number' : 'text'}
                    className="w-full rounded-lg border px-2 py-1 text-sm dark:border-white/10 dark:bg-gray-800"
                    aria-invalid={
                      issues.some(
                        (issue) =>
                          issue.path === pathToString(itemPath) ||
                          issue.path.startsWith(`${pathToString(itemPath)}.`),
                      )
                        ? true
                        : undefined
                    }
                    value={
                      item === undefined || item === null ? '' : String(item)
                    }
                    onChange={(e) => {
                      const next = [...items];
                      next[index] =
                        itemNode.type === 'number'
                          ? e.target.value === ''
                            ? undefined
                            : Number(e.target.value)
                          : e.target.value;
                      update(next);
                    }}
                  />
                )}
              </div>
              <button
                type="button"
                className="text-xs text-red-600 hover:underline"
                onClick={() => update(items.filter((_, i) => i !== index))}
              >
                删除{label} 第 {index + 1} 项
              </button>
            </div>
          );
        })}
        <Button
          size="sm"
          variant="outline"
          onClick={() => update([...items, defaultArrayItem(node.items)])}
        >
          添加{label}
        </Button>
        {help}
      </div>
    );
  }

  // object
  const properties = node.properties ?? {};
  const keys = Object.keys(properties);
  return (
    <div className="space-y-2">
      {header}
      {keys.length === 0 ? (
        <RawObjectFallback label={label} value={current} onChange={update} />
      ) : (
        <div className="space-y-2 rounded-lg border p-2 dark:border-white/10">
          {Object.entries(properties).map(([key, child]) => (
            <FieldEditor
              key={key}
              name={key}
              node={child}
              path={[...path, key]}
              root={root}
              onRootChange={onRootChange}
              issues={issues}
            />
          ))}
        </div>
      )}
      {help}
    </div>
  );
}

function RawObjectFallback({
  label,
  value,
  onChange,
}: {
  label: string;
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  const [text, setText] = useState(() =>
    value === undefined ? '' : JSON.stringify(value, null, 2),
  );
  const [error, setError] = useState('');
  return (
    <div className="space-y-1">
      <textarea
        aria-label={`${label} JSON`}
        className="h-24 w-full rounded-lg border p-2 font-mono text-xs dark:border-white/10 dark:bg-gray-800"
        value={text}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          if (!raw.trim()) {
            setError('');
            onChange(undefined);
            return;
          }
          try {
            onChange(JSON.parse(raw));
            setError('');
          } catch (err) {
            setError(`JSON 解析失败：${(err as Error).message}`);
          }
        }}
      />
      {error ? <div className="text-xs text-red-600">{error}</div> : null}
    </div>
  );
}

export function SchemaCaseForm({
  schema,
  value,
  onChange,
  onSubmit,
  submitLabel = '保存用例',
  submitting = false,
  onCancel,
  cancelLabel = '取消',
  externalErrors = [],
}: SchemaCaseFormProps) {
  const normalized = useMemo(() => {
    const base = normalizeDatasetSchema(schema);
    // 老数据集 schema 尚未声明 requiredFacts 时也提供统一编辑入口。
    if (base.fields.requiredFacts) return base;
    return {
      fields: {
        ...base.fields,
        requiredFacts: REQUIRED_FACTS_SCHEMA_NODE,
      },
    };
  }, [schema]);
  const [rawMode, setRawMode] = useState(false);
  const [rawText, setRawText] = useState('');
  const [rawError, setRawError] = useState('');

  const schemaIssues = validateCaseAgainstSchema(value, normalized);
  const externalIssues: CaseValidationIssue[] = externalErrors.map((err) => ({
    path: err.path,
    fieldLabel: formatPathLabel(err.path, normalized),
    code: 'external',
    message: err.message,
  }));
  const issues = [...schemaIssues, ...externalIssues];

  const toggleRawMode = () => {
    if (!rawMode) {
      setRawText(JSON.stringify(value, null, 2));
      setRawError('');
      setRawMode(true);
      return;
    }
    setRawError('');
    setRawMode(false);
  };

  const handleRawChange = (text: string) => {
    setRawText(text);
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setRawError('用例 JSON 必须是对象');
        return;
      }
      setRawError('');
      onChange(parsed);
    } catch (err) {
      setRawError(`JSON 解析失败：${(err as Error).message}`);
    }
  };

  const handleSubmit = () => {
    let finalValue = value;
    if (rawMode) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch (err) {
        setRawError(`JSON 解析失败：${(err as Error).message}`);
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setRawError('用例 JSON 必须是对象');
        return;
      }
      if (rawError) return;
      finalValue = parsed as Record<string, any>;
      onChange(finalValue);
    }
    if (issues.length > 0) return;
    onSubmit?.(finalValue);
  };

  const fields = Object.entries(normalized.fields);
  const hasExternalKeyField = fields.some(([name]) => name === 'externalKey');

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-gray-500">
          带 * 的字段为必填；复杂字段可用原始 JSON 模式编辑。
        </div>
        <Button size="sm" variant="outline" onClick={toggleRawMode}>
          {rawMode ? '返回表单编辑' : '原始 JSON 模式'}
        </Button>
      </div>

      {rawMode ? (
        <div className="space-y-1">
          <textarea
            aria-label="用例 JSON"
            className="h-56 w-full rounded-lg border p-2 font-mono text-xs dark:border-white/10 dark:bg-gray-800"
            value={rawText}
            onChange={(e) => handleRawChange(e.target.value)}
          />
          {rawError ? (
            <div className="text-xs text-red-600 dark:text-red-300">
              {rawError}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          {!hasExternalKeyField ? (
            <div className="space-y-1">
              <div className="text-xs font-medium text-gray-600 dark:text-gray-300">
                外部键（可选）
              </div>
              <input
                aria-label="外部键（可选）"
                className="w-full rounded-lg border px-2 py-1 text-sm dark:border-white/10 dark:bg-gray-800"
                placeholder="导入去重键；留空由系统生成"
                value={value?.externalKey ?? ''}
                onChange={(e) =>
                  onChange({
                    ...value,
                    externalKey: e.target.value || undefined,
                  })
                }
              />
            </div>
          ) : null}
          {fields.length === 0 ? (
            <div className="text-xs text-gray-500">
              当前数据集没有字段 schema，可切换到原始 JSON 模式填写。
            </div>
          ) : null}
          {fields.map(([name, node]) => (
            <FieldEditor
              key={name}
              name={name}
              node={node}
              path={[name]}
              root={value ?? {}}
              onRootChange={onChange}
              issues={issues}
            />
          ))}
        </div>
      )}

      {issues.length > 0 ? (
        <ul
          data-testid="case-validation-errors"
          className="space-y-1 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
        >
          {issues.map((issue, index) => (
            <li key={`${issue.path}-${issue.code}-${index}`}>
              <span>
                {issue.fieldLabel}（{issue.path}）：
              </span>
              <span>{issue.message}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex gap-2">
        {onSubmit ? (
          <Button size="sm" disabled={submitting} onClick={handleSubmit}>
            {submitting ? '保存中…' : submitLabel}
          </Button>
        ) : null}
        {onCancel ? (
          <Button size="sm" variant="outline" onClick={onCancel}>
            {cancelLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
