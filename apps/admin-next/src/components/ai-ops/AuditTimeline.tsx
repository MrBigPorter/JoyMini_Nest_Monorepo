'use client';

import React from 'react';
import { auditActionLabel, auditModuleLabel } from '@/lib/audit-labels';

/** 审计时间线的一条记录（操作日志与流程绑定审计归一化后的同构视图）。 */
export interface AuditTimelineEntry {
  id: string;
  createdAt: string;
  actorName: string;
  actorId?: string | null;
  module: string;
  action: string;
  target?: string | null;
  from?: string | number | null;
  to?: string | number | null;
  reason?: string | null;
  requestId?: string | null;
  source?: string | null;
  details?: string | null;
}

interface AuditTimelineProps {
  entries: AuditTimelineEntry[];
  /** 当前展开详情的记录 id */
  selectedId?: string | null;
  onSelect: (entry: AuditTimelineEntry) => void;
  emptyText?: string;
}

export function formatAuditTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

export function formatAuditChange(
  from: string | number | null | undefined,
  to: string | number | null | undefined,
): string {
  if (from === null || from === undefined) {
    if (to === null || to === undefined) return '—';
    return `— → ${to}`;
  }
  if (to === null || to === undefined) return `${from} → —`;
  return `${from} → ${to}`;
}

/**
 * 通用审计时间线：按接口返回顺序渲染，点击条目打开详情。
 * 未知 module/action 显示原始值（label 函数内部回退）。
 */
export function AuditTimeline({
  entries,
  selectedId,
  onSelect,
  emptyText = '暂无审计记录',
}: AuditTimelineProps) {
  if (entries.length === 0) {
    return (
      <p className="rounded-xl border border-dashed p-6 text-center text-sm text-gray-500 dark:border-white/10">
        {emptyText}
      </p>
    );
  }

  return (
    <ol className="divide-y rounded-xl border dark:border-white/10">
      {entries.map((entry) => {
        const selected = entry.id === selectedId;
        return (
          <li
            key={entry.id}
            className={selected ? 'bg-gray-50 dark:bg-white/5' : undefined}
          >
            <button
              type="button"
              className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-3 py-3 text-left text-sm hover:bg-gray-50 dark:hover:bg-white/5"
              aria-expanded={selected}
              onClick={() => onSelect(entry)}
            >
              <span className="w-40 shrink-0 text-xs text-gray-500">
                {formatAuditTime(entry.createdAt)}
              </span>
              <span className="min-w-24 font-medium">
                {entry.actorName || '—'}
              </span>
              <span className="rounded bg-gray-100 px-2 py-0.5 text-xs dark:bg-white/10">
                {auditModuleLabel(entry.module)}
              </span>
              <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs text-blue-700 dark:bg-blue-500/10 dark:text-blue-300">
                {auditActionLabel(entry.action)}
              </span>
              <span className="font-mono text-xs text-gray-600 dark:text-gray-400">
                {entry.target ?? '—'}
              </span>
              <span className="font-mono text-xs text-gray-500">
                {formatAuditChange(entry.from, entry.to)}
              </span>
              <span className="text-xs text-gray-500">
                {entry.reason ?? '—'}
              </span>
              <span className="ml-auto text-xs text-gray-400">详情</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
