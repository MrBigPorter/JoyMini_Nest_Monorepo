'use client';

import { useMemo } from 'react';
import { useRequest } from 'ahooks';
import { X, History } from 'lucide-react';
import { aiOpsApi } from '@/api';
import { formatDateTime } from '@/lib/datetime';
import type { AiMemoryEventRow, AiMemoryRow } from '@/type/types';
import { AiErrorBanner } from './AiErrorBanner';

const ACTION_LABELS: Record<string, string> = {
  ADD: '新增',
  UPDATE: '更新',
  DELETE: '删除',
  'NO-OP': '未变更',
};

const ACTION_CLASSES: Record<string, string> = {
  ADD: 'text-emerald-600 dark:text-emerald-400',
  UPDATE: 'text-blue-600 dark:text-blue-400',
  DELETE: 'text-red-600 dark:text-red-400',
  'NO-OP': 'text-gray-500',
};

export function memoryActionLabel(action: string): string {
  return ACTION_LABELS[action] ?? (action || '未知');
}

export function formatImportance(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return `${Math.round(value * 100)}%`;
}

interface Props {
  memory: AiMemoryRow;
  onClose: () => void;
}

/**
 * 单条记忆的合并历史抽屉：
 * 展示 ADD / UPDATE / DELETE / NO-OP 动作、旧值→新值、来源与操作者。
 * 数据来自 GET /admin/ai-memory/:id/events（时间倒序）。
 */
export function MemoryHistoryDrawer({ memory, onClose }: Props) {
  const { data, loading, error, refresh } = useRequest(
    () => aiOpsApi.getMemoryEvents(memory.id),
    { refreshDeps: [memory.id] },
  );

  const events: AiMemoryEventRow[] = useMemo(
    () => (data?.events ?? []) as AiMemoryEventRow[],
    [data?.events],
  );

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30"
      role="presentation"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="记忆变更历史"
        className="h-full w-full max-w-xl overflow-y-auto bg-white p-5 shadow-xl dark:bg-gray-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-1.5 text-base font-semibold">
              <History size={16} />
              记忆变更历史
            </h2>
            <p className="mt-1 font-mono text-xs text-gray-500">
              {memory.kind}.{memory.key} · v{memory.version}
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

        <div className="mt-4">
          {error ? (
            <AiErrorBanner
              message="读取记忆变更历史失败，请稍后重试。"
              onRetry={() => void refresh()}
            />
          ) : loading ? (
            <p className="py-6 text-center text-sm text-gray-400">加载中…</p>
          ) : events.length === 0 ? (
            <div className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-gray-400 dark:border-white/10">
              <div className="font-medium">暂无变更历史</div>
              <p className="mt-1 text-xs">
                该记忆还没有 ADD / UPDATE / DELETE
                记录（可能写入发生在历史功能上线之前）。
              </p>
            </div>
          ) : (
            <ol className="space-y-2">
              {events.map((event) => (
                <li
                  key={event.id}
                  className="rounded-lg border p-3 text-sm dark:border-white/10"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5">
                      <span
                        className={`text-xs font-medium ${ACTION_CLASSES[event.action] ?? 'text-gray-500'}`}
                      >
                        {memoryActionLabel(event.action)}
                      </span>
                      {event.reason === 'correction' ? (
                        <span
                          className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
                          title="用户改口触发的记忆更新或删除"
                        >
                          用户纠正
                        </span>
                      ) : null}
                    </span>
                    <span className="text-xs text-gray-500">
                      {formatDateTime(event.createdAt)} · {event.actor}
                    </span>
                  </div>

                  <div className="mt-2 space-y-1 text-xs text-gray-600 dark:text-gray-300">
                    {event.oldValue ? (
                      <p className="break-words">
                        <span className="text-gray-400">旧值：</span>
                        {event.oldValue}
                      </p>
                    ) : null}
                    {event.newValue ? (
                      <p className="break-words">
                        <span className="text-gray-400">新值：</span>
                        {event.newValue}
                      </p>
                    ) : null}
                    {!event.oldValue && !event.newValue ? (
                      <p className="text-gray-400">（无值变化）</p>
                    ) : null}
                  </div>

                  {event.confidence != null ||
                  event.sourceConversationId ||
                  event.sourceMessageId ? (
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
                      {event.confidence != null ? (
                        <span>
                          置信度 {Math.round(event.confidence * 100)}%
                        </span>
                      ) : null}
                      {event.sourceConversationId ? (
                        <span className="font-mono">
                          conversation={event.sourceConversationId}
                        </span>
                      ) : null}
                      {event.sourceMessageId ? (
                        <span className="font-mono">
                          message={event.sourceMessageId}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </div>
      </aside>
    </div>
  );
}
