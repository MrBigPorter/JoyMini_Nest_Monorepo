'use client';

import React, { useMemo, useState } from 'react';
import { useRequest } from 'ahooks';
import { X, History } from 'lucide-react';
import { adminOperationLogApi } from '@/api';
import { AiErrorBanner } from './AiErrorBanner';
import {
  AuditTimeline,
  type AuditTimelineEntry,
} from './AuditTimeline';
import { AuditDetailDrawer } from './AuditDetailDrawer';

interface Props {
  /** 审计模块值，如 ai-eval / ai-security */
  module: string;
  /** 写审计时记录的 target（如 `caseId#turn`、安全事件 id） */
  target: string;
  /** 抽屉标题，默认「变更历史」 */
  title?: string;
  onClose: () => void;
}

/**
 * 通用「按目标追溯」抽屉：只读该 target 的审计时间线。
 * 数据来自 GET /admin/operation-logs/target-history（时间倒序）。
 */
export function TargetHistoryDrawer({
  module,
  target,
  title = '变更历史',
  onClose,
}: Props) {
  const [selected, setSelected] = useState<AuditTimelineEntry | null>(null);

  const { data, loading, error, refresh } = useRequest(
    () => adminOperationLogApi.getTargetHistory({ module, target, limit: 100 }),
    { refreshDeps: [module, target] },
  );

  const entries: AuditTimelineEntry[] = useMemo(
    () =>
      (data?.list ?? []).map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        actorName: row.actor?.name ?? row.adminName,
        actorId: row.actor?.id ?? row.adminId,
        module: row.module,
        action: row.action,
        target: row.target ?? target,
        from: row.from ?? null,
        to: row.to ?? null,
        reason: row.reason ?? null,
        requestId: row.requestId ?? null,
        source: row.source ?? null,
        details: row.details ?? null,
      })),
    [data?.list, target],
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
        aria-label={title}
        className="h-full w-full max-w-2xl overflow-y-auto bg-white p-5 shadow-xl dark:bg-gray-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-1.5 text-base font-semibold">
              <History size={16} />
              {title}
            </h2>
            <p className="mt-1 font-mono text-xs text-gray-500">
              {module} · {target}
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
              message="读取变更历史失败，请稍后重试。"
              onRetry={() => void refresh()}
            />
          ) : loading ? (
            <p className="py-6 text-center text-sm text-gray-400">加载中…</p>
          ) : (
            <AuditTimeline
              entries={entries}
              selectedId={selected?.id ?? null}
              onSelect={setSelected}
              emptyText="这条目标还没有审计记录（可能发生在审计上线之前）。"
            />
          )}
        </div>

        <AuditDetailDrawer
          entry={selected}
          onClose={() => setSelected(null)}
        />
      </aside>
    </div>
  );
}
