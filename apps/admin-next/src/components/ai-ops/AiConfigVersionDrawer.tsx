'use client';

import React, { useState } from 'react';
import { useRequest } from 'ahooks';
import { X, Loader2, RotateCcw, Undo2, AlertTriangle } from 'lucide-react';
import { Button } from '@repo/ui';
import { aiConfigApi } from '@/api';
import { useToastStore } from '@/store/useToastStore';
import { formatAiConfigValue } from '@/lib/ai-config-labels';
import type { AiConfigSchemaItem, AiConfigVersionRow } from '@/type/types';

const CHANGE_TYPE_LABELS: Record<string, string> = {
  update: '修改',
  rollback: '回滚',
  reset: '恢复默认',
};

interface Props {
  item: AiConfigSchemaItem;
  /** 当前 DB 版本号；回滚/重置作为 CAS 期望值。 */
  currentVersion: number;
  /** 当前是否处于配置中心覆盖状态。 */
  overridden: boolean;
  canWrite: boolean;
  onClose: () => void;
  /** 回滚/重置成功后刷新页面卡片。 */
  onChanged: () => void | Promise<void>;
}

/**
 * 配置版本历史抽屉。
 *
 * 只展示不可变历史；回滚不是「删除版本再指回去」，而是以旧值创建新版本，
 * 所以历史永远可追溯。写入带 expectedVersion，冲突时提示并刷新。
 */
export function AiConfigVersionDrawer({
  item,
  currentVersion,
  overridden,
  canWrite,
  onClose,
  onChanged,
}: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<number | 'reset' | null>(
    null,
  );
  const [confirmed, setConfirmed] = useState(false);

  const toast = useToastStore((s) => s.addToast);

  const { data, loading, error, refresh } = useRequest(
    () => aiConfigApi.getVersions(item.key, { pageSize: 50 }),
    { refreshDeps: [item.key] },
  );
  const rows = data?.list ?? [];

  const runWrite = async (
    label: string,
    fn: () => Promise<unknown>,
    successText: string,
  ) => {
    setBusy(label);
    try {
      await fn();
      toast('info', successText);
      setConfirmTarget(null);
      setConfirmed(false);
      await refresh();
      await onChanged();
    } catch (err: any) {
      const status = err?.response?.status ?? err?.status;
      toast(
        'error',
        status === 409
          ? '配置已被他人修改（版本冲突），已刷新当前值，请重新确认。'
          : status === 403
            ? '当前角色无权执行该操作。'
            : `操作失败：${err?.message ?? '未知错误'}`,
      );
      await refresh();
      await onChanged();
    } finally {
      setBusy(null);
    }
  };

  const handleRollback = (row: AiConfigVersionRow) =>
    runWrite(
      `rollback-${row.version}`,
      () =>
        aiConfigApi.rollback(item.key, {
          version: row.version,
          expectedVersion: currentVersion,
          confirm: item.requiresConfirm ? true : undefined,
        }),
      `已回滚到 v${row.version} 的值（生成新版本）。`,
    );

  const handleReset = () =>
    runWrite(
      'reset',
      () =>
        aiConfigApi.reset(item.key, {
          expectedVersion: currentVersion,
          confirm: item.requiresConfirm ? true : undefined,
        }),
      '已恢复默认（删除配置中心覆盖）。',
    );

  const needConfirm = item.requiresConfirm;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40"
      role="presentation"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`${item.label} 版本历史`}
        className="h-full w-full max-w-2xl overflow-y-auto bg-white p-5 shadow-xl dark:bg-gray-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">版本历史 · {item.label}</h2>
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

        {item.appliesAt === 'restart' ? (
          <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            该项修改后需要重启进程才生效；版本历史立即可见，但线上行为不会变。
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-gray-500">
            当前{' '}
            {overridden
              ? `配置中心覆盖 v${currentVersion}`
              : '使用环境变量/默认值'}
          </span>
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5"
            disabled={!canWrite || !overridden || busy !== null}
            onClick={() => {
              setConfirmTarget('reset');
              setConfirmed(false);
            }}
          >
            <RotateCcw size={14} />
            恢复默认
          </Button>
        </div>

        {confirmTarget === 'reset' ? (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            <p>
              恢复默认会删除配置中心覆盖，回到环境变量或注册表默认值，并留一条历史记录。
            </p>
            {needConfirm ? (
              <label className="mt-2 flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                确认这是高风险变更
              </label>
            ) : null}
            <div className="mt-2 flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setConfirmTarget(null)}
                disabled={busy !== null}
              >
                取消
              </Button>
              <Button
                size="sm"
                disabled={busy !== null || (needConfirm && !confirmed)}
                onClick={() => void handleReset()}
                className="gap-1.5"
              >
                {busy === 'reset' ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : null}
                确认恢复默认
              </Button>
            </div>
          </div>
        ) : null}

        <div className="mt-4">
          {error ? (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
              读取版本历史失败，请稍后重试。
            </p>
          ) : loading ? (
            <p className="py-6 text-center text-sm text-gray-400">加载中…</p>
          ) : rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-gray-400">
              还没有版本记录；第一次修改或回滚后会出现在这里。
            </p>
          ) : (
            <ul className="space-y-2">
              {rows.map((row) => (
                <li
                  key={row.id}
                  className="rounded-xl border border-gray-100 p-3 text-sm dark:border-white/10"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs dark:bg-white/10">
                        v{row.version}
                      </span>
                      <span className="text-xs text-gray-500">
                        {CHANGE_TYPE_LABELS[row.changeType] ?? row.changeType}
                        {row.restoredFromVersion != null
                          ? ` ← v${row.restoredFromVersion}`
                          : ''}
                      </span>
                    </div>
                    <span className="text-xs text-gray-400">
                      {new Date(row.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-gray-500">值</span>
                    <span className="font-medium">
                      {formatAiConfigValue(row.value)}
                    </span>
                    <span className="text-gray-400">
                      · {row.actorName ?? row.actorId ?? '未知操作人'}
                    </span>
                  </div>
                  {row.reason ? (
                    <p className="mt-1 text-xs text-gray-500">
                      原因：{row.reason}
                    </p>
                  ) : null}
                  <div className="mt-2 flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1"
                      disabled={
                        !canWrite ||
                        row.version === currentVersion ||
                        busy !== null
                      }
                      onClick={() => {
                        setConfirmTarget(row.version);
                        setConfirmed(false);
                      }}
                    >
                      <Undo2 size={13} />
                      回滚到此版本
                    </Button>
                    {row.version === currentVersion ? (
                      <span className="text-xs text-gray-400">当前版本</span>
                    ) : null}
                  </div>

                  {confirmTarget === row.version ? (
                    <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                      <p className="flex items-start gap-1">
                        <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                        回滚会以 v{row.version}{' '}
                        的值创建一个新版本，历史不会被删除。
                      </p>
                      {needConfirm ? (
                        <label className="mt-2 flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={confirmed}
                            onChange={(e) => setConfirmed(e.target.checked)}
                          />
                          确认这是高风险变更
                        </label>
                      ) : null}
                      <div className="mt-2 flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setConfirmTarget(null)}
                          disabled={busy !== null}
                        >
                          取消
                        </Button>
                        <Button
                          size="sm"
                          disabled={
                            busy !== null || (needConfirm && !confirmed)
                          }
                          onClick={() => void handleRollback(row)}
                          className="gap-1.5"
                        >
                          {busy === `rollback-${row.version}` ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : null}
                          确认回滚
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
