'use client';

import React from 'react';
import { Button } from '@repo/ui';
import { auditActionLabel, auditModuleLabel } from '@/lib/audit-labels';
import {
  formatAuditChange,
  formatAuditTime,
  type AuditTimelineEntry,
} from './AuditTimeline';

interface AuditDetailDrawerProps {
  entry: AuditTimelineEntry | null;
  onClose: () => void;
}

function Field({
  label,
  children,
}: React.PropsWithChildren<{ label: string }>) {
  return (
    <div className="space-y-0.5">
      <div className="text-xs text-gray-500">{label}</div>
      <div className="break-words text-sm">{children}</div>
    </div>
  );
}

/**
 * 审计详情抽屉：展示 actor/action/target/from-to/reason/requestId/时间。
 * 未传 entry 时不渲染。
 */
export function AuditDetailDrawer({ entry, onClose }: AuditDetailDrawerProps) {
  if (!entry) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30"
      role="presentation"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="审计详情"
        className="h-full w-full max-w-md overflow-y-auto bg-white p-5 shadow-xl dark:bg-gray-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">审计详情</h2>
            <p className="mt-1 text-xs text-gray-500">
              {auditModuleLabel(entry.module)} ·{' '}
              {auditActionLabel(entry.action)}
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={onClose}>
            关闭
          </Button>
        </div>

        <div className="mt-4 space-y-3">
          <Field label="时间">{formatAuditTime(entry.createdAt)}</Field>
          <Field label="操作者">
            {entry.actorName || '—'}
            {entry.actorId ? (
              <span className="ml-2 font-mono text-xs text-gray-400">
                {entry.actorId}
              </span>
            ) : null}
          </Field>
          <Field label="模块">
            {auditModuleLabel(entry.module)}
            {auditModuleLabel(entry.module) !== entry.module ? (
              <span className="ml-2 font-mono text-xs text-gray-400">
                {entry.module}
              </span>
            ) : null}
          </Field>
          <Field label="动作">
            {auditActionLabel(entry.action)}
            {auditActionLabel(entry.action) !== entry.action ? (
              <span className="ml-2 font-mono text-xs text-gray-400">
                {entry.action}
              </span>
            ) : null}
          </Field>
          <Field label="目标">
            <span className="font-mono text-xs">{entry.target ?? '—'}</span>
          </Field>
          <Field label="变更">
            <span className="font-mono text-xs">
              {formatAuditChange(entry.from, entry.to)}
            </span>
          </Field>
          <Field label="原因">{entry.reason ?? '—'}</Field>
          <Field label="请求 ID">
            <span className="font-mono text-xs">{entry.requestId ?? '—'}</span>
          </Field>
          <Field label="来源">{entry.source ?? '—'}</Field>
          <Field label="原始详情">
            <span className="break-all font-mono text-xs text-gray-500">
              {entry.details ?? '—'}
            </span>
          </Field>
        </div>
      </aside>
    </div>
  );
}
