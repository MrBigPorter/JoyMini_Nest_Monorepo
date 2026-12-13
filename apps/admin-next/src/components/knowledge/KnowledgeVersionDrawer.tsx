'use client';

import React, { useState } from 'react';
import { useRequest } from 'ahooks';
import { X, Eye, GitCompare, RotateCcw, Loader2 } from 'lucide-react';
import { knowledgeApi } from '@/api';
import { useToastStore } from '@/store/useToastStore';
import type {
  KnowledgeDocumentVersion,
  KnowledgeDocumentVersionDiff,
} from '@/type/types';

const SOURCE_LABEL: Record<string, string> = {
  create: '新建',
  upload: '上传',
  update: '正文修改',
  rollback: '回滚',
};

interface Props {
  documentId: string;
  /** 运营当前看到的最新版本号，回滚时作为 CAS 期望值 */
  currentVersion: number;
  canWrite: boolean;
  onClose: () => void;
  onRolledBack: () => void;
}

/**
 * 知识文档正文版本抽屉。
 *
 * 快照列表 → 查看正文 → 对比当前 → 以旧正文创建新版本（回滚）。
 * 回滚是 CAS：expectedVersion 与库中不一致时服务端返回 409，
 * 这里提示「别人先改了」并刷新，不盲目重试覆盖。
 */
export function KnowledgeVersionDrawer({
  documentId,
  currentVersion,
  canWrite,
  onClose,
  onRolledBack,
}: Props) {
  const [viewing, setViewing] = useState<KnowledgeDocumentVersion | null>(null);
  const [diff, setDiff] = useState<KnowledgeDocumentVersionDiff | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const { data, loading, refresh } = useRequest(
    () => knowledgeApi.listVersions(documentId, { pageSize: 50 }),
    { refreshDeps: [documentId] },
  );
  const versions = data?.list ?? [];

  const handleView = async (version: number) => {
    setDiff(null);
    setBusy(`view-${version}`);
    try {
      setViewing(await knowledgeApi.getVersion(documentId, version));
    } catch (error: any) {
      useToastStore
        .getState()
        .addToast('error', `读取版本失败：${error?.message ?? '未知错误'}`);
    } finally {
      setBusy(null);
    }
  };

  const handleDiff = async (version: number) => {
    setViewing(null);
    setBusy(`diff-${version}`);
    try {
      setDiff(await knowledgeApi.diffVersion(documentId, version));
    } catch (error: any) {
      useToastStore
        .getState()
        .addToast('error', `对比失败：${error?.message ?? '未知错误'}`);
    } finally {
      setBusy(null);
    }
  };

  const handleRollback = async (version: number) => {
    setBusy(`rollback-${version}`);
    try {
      const updated = await knowledgeApi.rollbackVersion(documentId, version, {
        expectedVersion: currentVersion,
        reason: reason.trim() || undefined,
      });
      useToastStore
        .getState()
        .addToast(
          'info',
          `已回滚：恢复为 v${version}，当前版本 v${updated.version}`,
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
            ? '文档已被他人更新，回滚已被拒绝；请刷新后重新确认版本。'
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
        aria-label="正文版本历史"
        className="h-full w-full max-w-lg overflow-y-auto bg-white p-5 shadow-xl dark:bg-gray-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">正文版本历史</h2>
            <p className="mt-1 text-xs text-gray-500">
              当前 v{currentVersion}
              ；回滚会以旧正文创建一个新版本并重新切片、向量化。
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
            还没有正文快照（旧文档只有升级后的写入才会产生版本）。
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
                      {SOURCE_LABEL[v.source] ?? v.source}
                      {v.restoredFromVersion
                        ? ` · 来自 v${v.restoredFromVersion}`
                        : ''}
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
                    <span>{v.title}</span>
                    <span>·</span>
                    <span>{v.contentLength} 字</span>
                    {v.createdBy && (
                      <>
                        <span>·</span>
                        <span className="font-mono">{v.createdBy}</span>
                      </>
                    )}
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleView(v.version)}
                      className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50 dark:border-white/10 dark:text-gray-300 dark:hover:bg-white/5"
                      disabled={busy === `view-${v.version}`}
                    >
                      <Eye size={12} />
                      查看
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDiff(v.version)}
                      className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50 dark:border-white/10 dark:text-gray-300 dark:hover:bg-white/5"
                      disabled={busy === `diff-${v.version}`}
                    >
                      <GitCompare size={12} />
                      对比当前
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
                        将以 v{v.version} 的正文创建 v{currentVersion + 1}
                        ，并重新切片、向量化；旧正文会被新版本覆盖到运行库。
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
              <h3 className="text-sm font-medium">v{viewing.version} 正文</h3>
              <button
                type="button"
                onClick={() => setViewing(null)}
                className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
              >
                收起
              </button>
            </div>
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-3 font-mono text-xs leading-relaxed text-gray-700 dark:bg-gray-800 dark:text-gray-300">
              {viewing.content}
            </pre>
          </div>
        )}

        {diff && (
          <div className="mt-4 rounded-xl border p-3 dark:border-white/10">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-medium">
                对比：v{diff.fromVersion} → 当前 v{diff.toVersion}
              </h3>
              <button
                type="button"
                onClick={() => setDiff(null)}
                className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
              >
                收起
              </button>
            </div>
            <p className="text-xs text-gray-500">
              {diff.contentMatch
                ? '正文完全一致'
                : `词错率 ${(diff.wer * 100).toFixed(1)}% · 数字差异 ${diff.numberErrors.length} 处`}
            </p>
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-3 font-mono text-xs leading-relaxed dark:bg-gray-800">
              {diff.diffRanges.map((range, index) => (
                <span
                  key={index}
                  className={
                    range.type === 'added'
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200'
                      : range.type === 'removed'
                        ? 'bg-red-100 text-red-800 line-through dark:bg-red-900/40 dark:text-red-200'
                        : 'text-gray-700 dark:text-gray-300'
                  }
                >
                  {range.value}
                </span>
              ))}
            </pre>
          </div>
        )}
      </aside>
    </div>
  );
}
