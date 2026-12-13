'use client';

import React, { useState } from 'react';
import { useRequest } from 'ahooks';
import { X, Eye, RotateCcw, Loader2 } from 'lucide-react';
import { intentExamplesApi } from '@/api';
import { useToastStore } from '@/store/useToastStore';
import type { IntentExampleVersion } from '@/type/types';

const MODE_LABEL: Record<string, string> = {
  replace: '替换',
  append: '追加',
  reindex: '重建',
  rollback: '回滚',
  create: '新建',
  'undo-candidate': '撤销候选',
};

/** sentences 存的是 `{ flat, sections }` JSON；解析失败时返回原文行。 */
function previewSentences(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.flat)) return parsed.flat as string[];
    if (Array.isArray(parsed)) return parsed as string[];
  } catch {
    // 旧数据或损坏 JSON：按行展示
  }
  return raw.split('\n').filter(Boolean);
}

interface Props {
  domain: string;
  canWrite: boolean;
  onClose: () => void;
  onRolledBack: () => void;
}

/**
 * 意图例句域配置版本抽屉：查看历史快照、按快照回滚。
 * 回滚 = 写新版本 + 重建向量，页面会提示「重建中」由调用方刷新。
 */
export function IntentExampleVersionDrawer({
  domain,
  canWrite,
  onClose,
  onRolledBack,
}: Props) {
  const [viewing, setViewing] = useState<IntentExampleVersion | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const { data, loading, refresh } = useRequest(
    () => intentExamplesApi.listVersions(domain, { pageSize: 50 }),
    { refreshDeps: [domain] },
  );
  const versions = data?.list ?? [];
  // 快照与配置行同事务写入，最新快照版本即当前 config.version（CAS 期望值）。
  const currentVersion = versions[0]?.version;

  const handleView = async (version: number) => {
    setBusy(`view-${version}`);
    try {
      setViewing(await intentExamplesApi.getVersion(domain, version));
    } catch (error: any) {
      useToastStore
        .getState()
        .addToast('error', `读取版本失败：${error?.message ?? '未知错误'}`);
    } finally {
      setBusy(null);
    }
  };

  const handleRollback = async (version: number) => {
    if (currentVersion === undefined) return;
    setBusy(`rollback-${version}`);
    try {
      const result = await intentExamplesApi.rollbackVersion(domain, version, {
        expectedVersion: currentVersion,
        reason: reason.trim() || undefined,
      });
      useToastStore
        .getState()
        .addToast(
          'info',
          `已恢复 v${version}：当前 v${currentVersion + 1} · ${result.count} 条例句，正在重建向量`,
        );
      setRollbackTarget(null);
      setReason('');
      await refresh();
      onRolledBack();
    } catch (error: any) {
      const status = error?.response?.status;
      useToastStore
        .getState()
        .addToast(
          'error',
          status === 409
            ? '该域已被他人更新，回滚被拒绝；请刷新后重试。'
            : `回滚失败：${error?.message ?? '未知错误'}`,
        );
      await refresh();
    } finally {
      setBusy(null);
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
        aria-label="意图例句版本历史"
        className="h-full w-full max-w-lg overflow-y-auto bg-white p-5 shadow-xl dark:bg-gray-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">
              版本历史 · <span className="font-mono">{domain}</span>
            </h2>
            <p className="mt-1 text-xs text-gray-500">
              回滚会新建一个版本并全量重建向量，重建期间新例句暂不生效；
              撤销例句会立即删除对应句子的向量。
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

        {loading && versions.length === 0 ? (
          <p className="mt-6 text-center text-sm text-gray-400">加载中…</p>
        ) : versions.length === 0 ? (
          <p className="mt-6 rounded-xl border border-dashed p-6 text-center text-sm text-gray-500 dark:border-white/10">
            还没有该域的配置快照。
          </p>
        ) : (
          <ul className="mt-4 divide-y rounded-xl border dark:divide-white/10 dark:border-white/10">
            {versions.map((v) => {
              const isCurrent = v.version === currentVersion;
              return (
                <li key={v.id} className="px-3 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-medium">v{v.version}</span>
                    <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600 dark:bg-white/10 dark:text-gray-300">
                      {MODE_LABEL[v.mode] ?? v.mode}
                      {v.source ? ` · ${v.source}` : ''}
                    </span>
                    {isCurrent && (
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
                        当前
                      </span>
                    )}
                    <span className="ml-auto text-xs text-gray-400">
                      {new Date(v.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-gray-500">
                    <span>{v.sentenceCount} 条例句</span>
                    {v.sectionCount > 0 && (
                      <>
                        <span>·</span>
                        <span>{v.sectionCount} 个分节</span>
                      </>
                    )}
                    {v.actorId && (
                      <>
                        <span>·</span>
                        <span className="font-mono">{v.actorId}</span>
                      </>
                    )}
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleView(v.version)}
                      disabled={busy === `view-${v.version}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50 dark:border-white/10 dark:text-gray-300 dark:hover:bg-white/5"
                    >
                      <Eye size={12} />
                      查看
                    </button>
                    {canWrite && !isCurrent && (
                      <button
                        type="button"
                        onClick={() => {
                          setRollbackTarget(v.version);
                          setReason('');
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-xs text-white hover:bg-amber-700"
                      >
                        <RotateCcw size={12} />
                        回滚到此版本
                      </button>
                    )}
                  </div>

                  {rollbackTarget === v.version && (
                    <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 dark:border-amber-900/40 dark:bg-amber-950/20">
                      <p className="text-xs text-amber-800 dark:text-amber-200">
                        将恢复 v{v.version} 的 {v.sentenceCount} 条例句为新版本
                        v
                        {currentVersion !== undefined ? currentVersion + 1 : ''}
                        ，并重建向量。
                      </p>
                      <input
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        maxLength={200}
                        placeholder="回滚原因（可选，写入审计）"
                        className="mt-2 w-full rounded-lg border border-amber-200 bg-white px-2 py-1 text-xs outline-none dark:border-amber-900/40 dark:bg-gray-900"
                      />
                      <div className="mt-2 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleRollback(v.version)}
                          disabled={busy === `rollback-${v.version}`}
                          className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                        >
                          {busy === `rollback-${v.version}` && (
                            <Loader2 size={12} className="animate-spin" />
                          )}
                          确认回滚
                        </button>
                        <button
                          type="button"
                          onClick={() => setRollbackTarget(null)}
                          className="rounded-lg border border-gray-200 px-3 py-1 text-xs text-gray-600 hover:bg-gray-50 dark:border-white/10 dark:text-gray-300 dark:hover:bg-white/5"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {viewing && (
          <div className="mt-4 rounded-xl border p-3 dark:border-white/10">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-medium">v{viewing.version} 例句</h3>
              <button
                type="button"
                onClick={() => setViewing(null)}
                className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
              >
                收起
              </button>
            </div>
            <ul className="max-h-72 space-y-1 overflow-auto rounded-lg bg-gray-50 p-3 text-xs dark:bg-gray-800">
              {previewSentences(viewing.sentences).map((sentence, index) => (
                <li key={index} className="text-gray-700 dark:text-gray-300">
                  {sentence}
                </li>
              ))}
            </ul>
          </div>
        )}
      </aside>
    </div>
  );
}
