'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Loader2,
  Save,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
} from 'lucide-react';
import { Button } from '@repo/ui';
import { aiConfigApi } from '@/api';
import { useToastStore } from '@/store/useToastStore';
import type {
  AiConfigEntry,
  AiConfigSchemaItem,
  MemoryKeyDef,
  MemoryKeyKind,
  MemoryKeyPreview,
} from '@/type/types';

interface Props {
  item: AiConfigSchemaItem;
  entry: AiConfigEntry;
  canWrite: boolean;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}

interface Row {
  kind: MemoryKeyKind;
  key: string;
  label: string;
  description: string;
  /** 逗号分隔，保存时拆成数组。 */
  examples: string;
  core: boolean;
  enabled: boolean;
}

const MAX_KEYS = 50;
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const RESERVED_KEYS = ['__proto__', 'constructor', 'prototype'];

const KIND_OPTIONS: Array<{ value: MemoryKeyKind; label: string }> = [
  { value: 'preference', label: '偏好 preference' },
  { value: 'fact', label: '事实 fact' },
];

const POLICY_LABELS: Record<string, string> = {
  allow: '放行并标注未登记（allow）',
  drop: '丢弃并计数（drop）',
};

function toRows(value: unknown): Row[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is MemoryKeyDef =>
      Boolean(item && typeof item === 'object' && 'key' in item),
    )
    .map((item) => ({
      kind: item.kind,
      key: item.key,
      label: item.label,
      description: item.description,
      examples: (item.examples ?? []).join('，'),
      core: item.core === true,
      enabled: item.enabled !== false,
    }));
}

function emptyRow(): Row {
  return {
    kind: 'preference',
    key: '',
    label: '',
    description: '',
    examples: '',
    core: false,
    enabled: true,
  };
}

function splitExamples(raw: string): string[] {
  return raw
    .split(/[，,、]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 5);
}

/**
 * 长期记忆键 schema 的结构化编辑器。
 *
 * 保存仍走通用 PATCH /ai-config/:key（CAS + 版本 + 审计 + 回滚），
 * 版本历史复用配置页的 `AiConfigVersionDrawer`。后端会再校验键格式、
 * 重复键、业务事实键与数量上限；这里的提示只为少一次往返。
 *
 * 注意：与会话属性 schema 相反，空数组表示「自由抽取」，不是停止抽取。
 */
export function AiMemoryKeyEditor({
  item,
  entry,
  canWrite,
  onClose,
  onSaved,
}: Props) {
  const [rows, setRows] = useState<Row[]>(() => toRows(entry.value));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<MemoryKeyPreview | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const toast = useToastStore((s) => s.addToast);

  useEffect(() => {
    let alive = true;
    aiConfigApi
      .getMemoryKeyPreview()
      .then((data) => {
        if (alive) setPreview(data);
      })
      .catch(() => {
        if (alive) setPreviewError(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const problems = useMemo(() => {
    const list: string[] = [];
    if (rows.length > MAX_KEYS) {
      list.push(`最多 ${MAX_KEYS} 条记忆键`);
    }
    const seen = new Set<string>();
    rows.forEach((row, index) => {
      const at = `第 ${index + 1} 行`;
      const key = row.key.trim();
      if (!KEY_PATTERN.test(key)) {
        list.push(`${at}：key 需以字母开头，只含字母数字下划线，≤64 位`);
      } else if (RESERVED_KEYS.includes(key)) {
        list.push(`${at}：key「${key}」不允许使用`);
      }
      if (key) {
        const identity = `${row.kind}:${key}`;
        if (seen.has(identity)) {
          list.push(`${at}：${row.kind}.${key} 重复`);
        }
        seen.add(identity);
      }
      if (!row.label.trim() || row.label.trim().length > 20) {
        list.push(`${at}：标签需 1–20 字`);
      }
      if (!row.description.trim() || row.description.trim().length > 200) {
        list.push(`${at}：说明需 1–200 字`);
      }
      const examples = splitExamples(row.examples);
      if (examples.some((example) => example.length > 40)) {
        list.push(`${at}：示例单条最多 40 字`);
      }
    });
    return list;
  }, [rows]);

  const updateRow = (index: number, patch: Partial<Row>) => {
    setRows((prev) =>
      prev.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  };

  const moveRow = (index: number, delta: number) => {
    setRows((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const handleSubmit = async () => {
    setError(null);
    if (problems.length > 0) {
      setError(problems[0]);
      return;
    }
    const value: MemoryKeyDef[] = rows.map((row) => ({
      kind: row.kind,
      key: row.key.trim(),
      label: row.label.trim(),
      description: row.description.trim(),
      examples: splitExamples(row.examples),
      core: row.core,
      enabled: row.enabled,
    }));

    setBusy(true);
    try {
      const result = await aiConfigApi.update(item.key, {
        value,
        expectedVersion: entry.version,
        reason: reason.trim() || undefined,
      });
      toast('info', `已保存长期记忆键 schema（v${result.version}）`);
      await onSaved();
      onClose();
    } catch (err: any) {
      const status = err?.response?.status ?? err?.status;
      if (status === 409) {
        setError('配置已被他人修改（版本冲突），已刷新当前值，请重新确认。');
        await onSaved();
      } else if (status === 403) {
        setError('当前角色无权修改该项配置。');
      } else {
        const message = err?.response?.data?.message ?? err?.message;
        setError(
          Array.isArray(message)
            ? message.join('；')
            : message || '保存失败，请重试。',
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const inputClass =
    'rounded-lg border px-2 py-1.5 text-xs dark:border-white/10 dark:bg-gray-800';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40"
      role="presentation"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`修改 ${item.label}`}
        className="h-full w-full max-w-4xl overflow-y-auto bg-white p-5 shadow-xl dark:bg-gray-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">长期记忆键 schema</h2>
            <p className="mt-1 font-mono text-xs text-gray-500">{item.key}</p>
            <p className="mt-1 text-xs text-gray-500">
              当前 {rows.length} / {MAX_KEYS} 条 · 来源{' '}
              {entry.source === 'db'
                ? `配置中心 v${entry.version}`
                : entry.source === 'env'
                  ? '环境变量'
                  : '代码默认值'}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 dark:hover:bg-white/5"
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>

        <p className="mt-3 rounded-lg border border-gray-100 bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:border-white/10 dark:bg-white/5 dark:text-gray-400">
          登记后抽取 prompt
          注入字典，写入按字典门禁；停用的键不再抽取、不再注入，历史数据保留。
          与会话属性相反：<strong>空 = 自由抽取</strong>，不是停止抽取。
        </p>

        <div className="mt-4 space-y-3">
          {rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-gray-400">
              还没有登记记忆键。空 = 自由抽取：模型可生成任意合法
              key，不做字典门禁。
            </p>
          ) : null}

          {rows.map((row, index) => (
            <div
              key={index}
              className="rounded-xl border border-gray-100 p-3 dark:border-white/10"
            >
              <div className="grid gap-2 md:grid-cols-12">
                <label className="md:col-span-2 flex flex-col gap-1">
                  <span className="text-[11px] text-gray-500">kind</span>
                  <select
                    className={inputClass}
                    value={row.kind}
                    onChange={(e) =>
                      updateRow(index, {
                        kind: e.target.value as MemoryKeyKind,
                      })
                    }
                    disabled={!canWrite || busy}
                  >
                    {KIND_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="md:col-span-3 flex flex-col gap-1">
                  <span className="text-[11px] text-gray-500">key</span>
                  <input
                    className={`${inputClass} font-mono`}
                    value={row.key}
                    maxLength={64}
                    onChange={(e) => updateRow(index, { key: e.target.value })}
                    disabled={!canWrite || busy}
                  />
                </label>
                <label className="md:col-span-3 flex flex-col gap-1">
                  <span className="text-[11px] text-gray-500">标签</span>
                  <input
                    className={inputClass}
                    value={row.label}
                    maxLength={20}
                    onChange={(e) =>
                      updateRow(index, { label: e.target.value })
                    }
                    disabled={!canWrite || busy}
                  />
                </label>
                <div className="md:col-span-4 flex items-end justify-end gap-1">
                  <button
                    type="button"
                    className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 disabled:opacity-40 dark:hover:bg-white/5"
                    onClick={() => moveRow(index, -1)}
                    disabled={!canWrite || busy || index === 0}
                    aria-label="上移"
                  >
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 disabled:opacity-40 dark:hover:bg-white/5"
                    onClick={() => moveRow(index, 1)}
                    disabled={!canWrite || busy || index === rows.length - 1}
                    aria-label="下移"
                  >
                    <ArrowDown size={14} />
                  </button>
                  <button
                    type="button"
                    className="rounded-lg p-1.5 text-red-500 hover:bg-red-50 disabled:opacity-40 dark:hover:bg-red-500/10"
                    onClick={() =>
                      setRows((prev) => prev.filter((_, i) => i !== index))
                    }
                    disabled={!canWrite || busy}
                    aria-label="删除"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>

              <div className="mt-2 grid gap-2 md:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-gray-500">
                    说明（进入抽取 prompt）
                  </span>
                  <input
                    className={inputClass}
                    value={row.description}
                    maxLength={200}
                    onChange={(e) =>
                      updateRow(index, { description: e.target.value })
                    }
                    disabled={!canWrite || busy}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-gray-500">
                    示例（逗号分隔，最多 5 条）
                  </span>
                  <input
                    className={inputClass}
                    value={row.examples}
                    onChange={(e) =>
                      updateRow(index, { examples: e.target.value })
                    }
                    disabled={!canWrite || busy}
                  />
                </label>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-gray-600 dark:text-gray-300">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={row.core}
                    onChange={(e) =>
                      updateRow(index, { core: e.target.checked })
                    }
                    disabled={!canWrite || busy}
                  />
                  核心常驻（读取时必定注入）
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    onChange={(e) =>
                      updateRow(index, { enabled: e.target.checked })
                    }
                    disabled={!canWrite || busy}
                  />
                  启用
                </label>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-3">
          <Button
            size="sm"
            variant="outline"
            disabled={!canWrite || busy || rows.length >= MAX_KEYS}
            onClick={() => setRows((prev) => [...prev, emptyRow()])}
            className="gap-1.5"
          >
            <Plus size={14} />
            新增记忆键
          </Button>
        </div>

        <label className="mt-4 flex flex-col gap-1">
          <span className="text-xs text-gray-500">修改原因（进入审计）</span>
          <textarea
            className="min-h-[64px] rounded-lg border px-3 py-2 text-sm dark:border-white/10 dark:bg-gray-800"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            placeholder="例如：停用不再存入记忆的字段，收紧抽取口径"
            disabled={!canWrite || busy}
          />
        </label>

        <div className="mt-4 rounded-xl border border-gray-100 p-3 dark:border-white/10">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-gray-700 dark:text-gray-200">
              当前生效 schema 的抽取指令（只读预览）
            </h3>
            {preview ? (
              <span className="text-[11px] text-gray-400">
                未知键策略：{POLICY_LABELS[preview.policy] ?? preview.policy}
                {' · '}
                {preview.source === 'db'
                  ? `配置中心 v${preview.version}`
                  : preview.source === 'env'
                    ? '环境变量'
                    : '代码默认值'}
              </span>
            ) : null}
          </div>
          {previewError ? (
            <p className="mt-2 text-[11px] text-gray-400">预览加载失败。</p>
          ) : (
            <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-[11px] leading-relaxed text-gray-600 dark:bg-white/5 dark:text-gray-300">
              {preview?.prompt ||
                (preview ? '（空 schema = 自由抽取，不注入字典）' : '加载中…')}
            </pre>
          )}
        </div>

        {problems.length > 0 ? (
          <ul className="mt-3 space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            {problems.slice(0, 5).map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}

        {error ? (
          <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
            {error}
          </p>
        ) : null}

        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            onClick={() => void handleSubmit()}
            disabled={!canWrite || busy || problems.length > 0}
            className="gap-1.5"
          >
            {busy ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Save size={14} />
            )}
            保存
          </Button>
        </div>
        {!canWrite ? (
          <p className="mt-2 text-right text-xs text-gray-400">
            当前角色只能查看，不能修改该项。
          </p>
        ) : null}
      </aside>
    </div>
  );
}
