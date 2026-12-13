'use client';

import React from 'react';
import { Button } from '@repo/ui';
import { auditActionLabel, auditModuleLabel } from '@/lib/audit-labels';
import {
  formatAuditChange,
  formatAuditClock,
  formatAuditTime,
  groupAuditEntriesByDate,
  isTestAuditReason,
} from '@/lib/audit-format';

export { formatAuditChange, formatAuditTime };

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
  /** 有筛选条件时的空态可提供清除入口。 */
  onClearFilters?: () => void;
  /** 首次加载还没有数据时展示加载文案。 */
  loading?: boolean;
  /** 已有数据正在刷新时保留行并降低不透明度。 */
  refreshing?: boolean;
}

const CARD_CLASS =
  'overflow-hidden rounded-xl border border-gray-100 bg-white dark:border-white/10 dark:bg-gray-900';

const ROW_GRID =
  'md:grid md:grid-cols-[150px_110px_150px_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)_20px] md:items-center md:gap-3';

/** 时间线里的单行展示值：单行截断，完整内容留给 title 与详情抽屉。 */
function Cell({
  children,
  title,
  mono,
}: React.PropsWithChildren<{ title?: string; mono?: boolean }>) {
  return (
    <span
      className={`block min-w-0 truncate ${mono ? 'font-mono text-xs' : ''}`}
      title={title}
    >
      {children}
    </span>
  );
}

/**
 * 通用审计时间线：按本地日期分组，组内保持接口返回顺序，点击条目打开详情。
 * 未知 module/action 显示原始值（label 函数内部回退）。
 */
export function AuditTimeline({
  entries,
  selectedId,
  onSelect,
  emptyText = '暂无审计记录',
  onClearFilters,
  loading = false,
  refreshing = false,
}: AuditTimelineProps) {
  if (loading && entries.length === 0) {
    return (
      <div
        className={`${CARD_CLASS} px-4 py-8 text-center text-sm text-gray-500`}
        aria-busy="true"
      >
        正在加载审计记录…
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-gray-200 p-6 text-center dark:border-white/10">
        <p className="text-sm text-gray-500">{emptyText}</p>
        {onClearFilters ? (
          <div className="mt-3">
            <Button size="sm" variant="outline" onClick={onClearFilters}>
              清除筛选
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  const groups = groupAuditEntriesByDate(entries);

  return (
    <div className={CARD_CLASS} aria-busy={refreshing}>
      <div className="flex items-center justify-between border-b border-gray-100 px-4 py-2.5 dark:border-white/5">
        <div className="text-xs font-medium text-gray-500">审计记录</div>
        {refreshing ? (
          <span className="text-xs text-gray-400">更新中…</span>
        ) : null}
      </div>

      {/* 桌面列头：移动端隐藏，行内容按块堆叠。 */}
      <div
        className={`hidden border-b border-gray-100 px-4 py-2 text-xs text-gray-400 dark:border-white/5 md:grid md:grid-cols-[150px_110px_150px_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)_20px] md:gap-3`}
      >
        <span>时间</span>
        <span>操作者</span>
        <span>类型</span>
        <span>目标</span>
        <span>变更</span>
        <span>原因</span>
        <span />
      </div>

      <div className={refreshing ? 'opacity-60' : undefined}>
        {groups.map((group) => (
          <section key={group.key}>
            <h3 className="bg-gray-50 px-4 py-1.5 text-xs font-medium text-gray-500 dark:bg-white/5">
              {group.label}
            </h3>
            <ol className="divide-y divide-gray-100 dark:divide-white/5">
              {group.entries.map((entry) => {
                const selected = entry.id === selectedId;
                const change = formatAuditChange(entry.from, entry.to, {
                  module: entry.module,
                  source: entry.source,
                });
                return (
                  <li
                    key={entry.id}
                    className={
                      selected ? 'bg-gray-50 dark:bg-white/5' : undefined
                    }
                  >
                    <button
                      type="button"
                      className={`flex w-full flex-col gap-1 px-4 py-3 text-left text-sm hover:bg-gray-50 dark:hover:bg-white/5 ${ROW_GRID}`}
                      aria-expanded={selected}
                      onClick={() => onSelect(entry)}
                    >
                      <span className="text-xs text-gray-500">
                        {formatAuditClock(entry.createdAt)}
                      </span>
                      <span className="min-w-0 truncate font-medium">
                        {entry.actorName || '—'}
                      </span>
                      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="rounded bg-gray-100 px-2 py-0.5 text-xs dark:bg-white/10">
                          {auditModuleLabel(entry.module)}
                        </span>
                        <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs text-blue-700 dark:bg-blue-500/10 dark:text-blue-300">
                          {auditActionLabel(entry.action)}
                        </span>
                        {isTestAuditReason(entry.reason) ? (
                          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
                            测试
                          </span>
                        ) : null}
                      </span>
                      <Cell mono title={entry.target ?? undefined}>
                        {entry.target ?? '—'}
                      </Cell>
                      <Cell title={change}>{change}</Cell>
                      <Cell title={entry.reason ?? undefined}>
                        {entry.reason ?? '—'}
                      </Cell>
                      <span
                        aria-hidden
                        className="hidden text-right text-xs text-gray-400 md:block"
                      >
                        →
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
    </div>
  );
}
