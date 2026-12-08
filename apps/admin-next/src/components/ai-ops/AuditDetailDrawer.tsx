'use client';

import React, { useEffect, useRef } from 'react';
import { Button } from '@repo/ui';
import { auditActionLabel, auditModuleLabel } from '@/lib/audit-labels';
import {
  auditSourceLabel,
  formatAuditChange,
  formatAuditTime,
  isTestAuditReason,
} from '@/lib/audit-format';
import type { AuditTimelineEntry } from './AuditTimeline';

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

function rawValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return String(value);
}

/**
 * 审计详情抽屉：展示 actor/action/target/from-to/reason/requestId/时间。
 * 未传 entry 时不渲染。Esc 关闭，打开时聚焦关闭按钮、关闭后恢复焦点。
 */
export function AuditDetailDrawer({ entry, onClose }: AuditDetailDrawerProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!entry) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [entry, onClose]);

  if (!entry) return null;

  const ctx = { module: entry.module, source: entry.source };
  const change = formatAuditChange(entry.from, entry.to, ctx);
  const rawChange = `${rawValue(entry.from)} → ${rawValue(entry.to)}`;
  const testReason = isTestAuditReason(entry.reason);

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
            <h2 className="flex items-center gap-2 text-base font-semibold">
              审计详情
              {testReason ? (
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-normal text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
                  测试
                </span>
              ) : null}
            </h2>
            <p className="mt-1 text-xs text-gray-500">
              {auditModuleLabel(entry.module)} ·{' '}
              {auditActionLabel(entry.action)}
            </p>
          </div>
          <Button
            ref={closeRef}
            size="sm"
            variant="outline"
            onClick={onClose}
          >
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
          <Field label="变更">{change}</Field>
          <Field label="原始变更">
            {/* 摘要之外保留 from → to 原文；限高滚动，避免撑开抽屉。 */}
            <span className="block max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-gray-500">
              {rawChange}
            </span>
          </Field>
          <Field label="原因">{entry.reason ?? '—'}</Field>
          <Field label="请求 ID">
            <span className="font-mono text-xs">{entry.requestId ?? '—'}</span>
          </Field>
          <Field label="来源">{auditSourceLabel(entry.source)}</Field>
          <Field label="原始详情">
            {/* 完整原文保留在这里查看；限高滚动，避免整份配置 JSON 把抽屉撑开。 */}
            <span className="block max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-gray-500">
              {entry.details ?? '—'}
            </span>
          </Field>
        </div>
      </aside>
    </div>
  );
}
