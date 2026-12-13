'use client';

import React, { useMemo, useState } from 'react';
import { X, Loader2, Save, AlertTriangle } from 'lucide-react';
import { Button } from '@repo/ui';
import { aiConfigApi } from '@/api';
import { useToastStore } from '@/store/useToastStore';
import { formatAiConfigValue } from '@/lib/ai-config-labels';
import type {
  AiConfigEntry,
  AiConfigSchemaItem,
  AiConfigValue,
} from '@/type/types';

interface Props {
  item: AiConfigSchemaItem;
  entry: AiConfigEntry;
  /** 已按角色 + minRole 判定；false 时抽屉只读。 */
  canWrite: boolean;
  onClose: () => void;
  /** 保存成功或版本冲突后刷新列表。 */
  onSaved: () => void | Promise<void>;
}

/**
 * 类型化配置编辑抽屉。
 *
 * 控件由 /schema 的 type 决定；边界、options、confirm 都由后端再校验一遍，
 * 前端校验只为少一次往返。写入带 expectedVersion：别人先改了会 409，
 * 页面提示冲突并刷新，不盲目覆盖。
 */
export function AiConfigEditDrawer({
  item,
  entry,
  canWrite,
  onClose,
  onSaved,
}: Props) {
  const [value, setValue] = useState<AiConfigValue>(entry.value);
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toast = useToastStore((s) => s.addToast);

  const boundsHint = useMemo(() => {
    if (item.type !== 'number') return null;
    if (item.min != null && item.max != null) {
      return `范围 ${item.min} – ${item.max}${item.unit ? ` ${item.unit}` : ''}`;
    }
    if (item.min != null) {
      return `不小于 ${item.min}${item.unit ? ` ${item.unit}` : ''}`;
    }
    if (item.max != null) {
      return `不大于 ${item.max}${item.unit ? ` ${item.unit}` : ''}`;
    }
    return null;
  }, [item]);

  const parsedValue = (): AiConfigValue | null => {
    if (item.type === 'boolean') return value === true;
    if (item.type === 'number') {
      const num = Number(value);
      if (!Number.isFinite(num)) return null;
      if (item.min != null && num < item.min) return null;
      if (item.max != null && num > item.max) return null;
      return num;
    }
    if (typeof value !== 'string') return null;
    if (item.type === 'enum' && item.options && !item.options.includes(value)) {
      return null;
    }
    if (!value.trim()) return null;
    return value.trim();
  };

  const handleSubmit = async () => {
    setError(null);
    // json 类型走专用结构化编辑器（配置页按 type 路由），这里只做兜底。
    if (item.type === 'json') {
      setError('该项是结构化配置，请使用专用编辑器修改。');
      return;
    }
    const next = parsedValue();
    if (next === null) {
      setError('填写值不符合该项的类型或边界，请检查后重试。');
      return;
    }
    if (item.requiresConfirm && !confirmed) {
      setError('该项属于高风险配置，请先勾选确认。');
      return;
    }
    setBusy(true);
    try {
      const result = await aiConfigApi.update(item.key, {
        value: next,
        expectedVersion: entry.version,
        reason: reason.trim() || undefined,
        confirm: item.requiresConfirm ? true : undefined,
      });
      toast('info', `已保存 ${item.label}（v${result.version}）`);
      await onSaved();
      onClose();
    } catch (err: any) {
      const status = err?.response?.status ?? err?.status;
      if (status === 409) {
        setError(
          '配置已被他人修改（版本冲突），已刷新当前值，请重新确认后再提交。',
        );
        await onSaved();
      } else if (status === 403) {
        setError('当前角色无权修改该项配置。');
      } else {
        setError(err?.message ?? '保存失败，请重试。');
      }
    } finally {
      setBusy(false);
    }
  };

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
        className="h-full w-full max-w-xl overflow-y-auto bg-white p-5 shadow-xl dark:bg-gray-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">修改配置 · {item.label}</h2>
            <p className="mt-1 font-mono text-xs text-gray-500">{item.key}</p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 dark:hover:bg-white/5"
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mt-4 space-y-4 text-sm">
          <p className="text-gray-600 dark:text-gray-400">{item.description}</p>

          <div className="grid gap-2 rounded-xl border border-gray-100 bg-gray-50 p-3 text-xs dark:border-white/10 dark:bg-white/5">
            <div className="flex justify-between gap-2">
              <span className="text-gray-500">当前生效值</span>
              <span className="font-medium">
                {formatAiConfigValue(entry.value)}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-gray-500">来源</span>
              <span>
                {entry.source === 'db'
                  ? `配置中心覆盖（v${entry.version}）`
                  : entry.source === 'env'
                    ? `环境变量 ${item.env ?? '（未声明）'}`
                    : '注册表默认值'}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-gray-500">默认值</span>
              <span>{formatAiConfigValue(item.defaultValue)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-gray-500">生效时机</span>
              <span>
                {item.appliesAt === 'restart'
                  ? '需重启进程后生效'
                  : '保存后热生效'}
              </span>
            </div>
            {item.highRisk ? (
              <div className="flex justify-between gap-2 text-amber-600 dark:text-amber-400">
                <span>风险等级</span>
                <span>高风险（普通项 15s、高风险项 5s 内多实例收敛）</span>
              </div>
            ) : null}
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-xs text-gray-500">新值</span>
            {item.type === 'json' ? (
              <p className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-500 dark:border-white/10 dark:bg-white/5 dark:text-gray-400">
                该项是结构化配置（JSON），不支持在此直接编辑。请关闭抽屉后点击「修改」使用专用编辑器。
              </p>
            ) : item.type === 'boolean' ? (
              <select
                className="rounded-lg border px-3 py-2 dark:border-white/10 dark:bg-gray-800"
                value={value === true ? 'true' : 'false'}
                onChange={(e) => setValue(e.target.value === 'true')}
                disabled={!canWrite || busy}
              >
                <option value="true">开启</option>
                <option value="false">关闭</option>
              </select>
            ) : item.type === 'enum' ? (
              <select
                className="rounded-lg border px-3 py-2 dark:border-white/10 dark:bg-gray-800"
                value={String(value)}
                onChange={(e) => setValue(e.target.value)}
                disabled={!canWrite || busy}
              >
                {(item.options ?? []).map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : item.type === 'number' ? (
              <input
                type="number"
                className="rounded-lg border px-3 py-2 dark:border-white/10 dark:bg-gray-800"
                value={String(value)}
                step="any"
                onChange={(e) => setValue(e.target.value)}
                disabled={!canWrite || busy}
              />
            ) : (
              <input
                type="text"
                className="rounded-lg border px-3 py-2 dark:border-white/10 dark:bg-gray-800"
                value={String(value)}
                onChange={(e) => setValue(e.target.value)}
                disabled={!canWrite || busy}
              />
            )}
            {boundsHint ? (
              <span className="text-[11px] text-gray-400">{boundsHint}</span>
            ) : null}
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs text-gray-500">修改原因（进入审计）</span>
            <textarea
              className="min-h-[72px] rounded-lg border px-3 py-2 dark:border-white/10 dark:bg-gray-800"
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              placeholder="为什么改？例如：高峰期误拦截过多，临时降到 log"
              disabled={!canWrite || busy}
            />
          </label>

          {item.requiresConfirm ? (
            <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                disabled={!canWrite || busy}
              />
              <span className="flex items-start gap-1">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                我确认这是高风险配置变更，理解它会影响线上行为。
              </span>
            </label>
          ) : null}

          {error ? (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button
              onClick={() => void handleSubmit()}
              disabled={!canWrite || busy || item.type === 'json'}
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
            <p className="text-right text-xs text-gray-400">
              当前角色只能查看，不能修改该项。
            </p>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
