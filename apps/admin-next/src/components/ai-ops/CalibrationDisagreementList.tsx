'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { RunCalibrationDisagreement } from '@/type/types';
import {
  DIRECTION_LABELS,
  disagreementDirection,
  disagreementIdentifier,
  disagreementRowKey,
  filterDisagreements,
  summarizeDisagreements,
  verdictLabel,
  type DisagreementDirection,
  type DisagreementDirectionFilter,
} from './calibration-disagreement-lib';

interface CalibrationDisagreementListProps {
  disagreements: RunCalibrationDisagreement[];
  emptyNote?: string;
}

const PAGE_SIZE = 10;

function directionBadgeClass(direction: DisagreementDirection): string {
  if (direction === 'strict') {
    return 'rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300';
  }
  if (direction === 'lenient') {
    return 'rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300';
  }
  return 'rounded border border-gray-200 bg-gray-50 px-1.5 py-0.5 text-gray-600 dark:border-white/10 dark:bg-white/5 dark:text-gray-300';
}

const controlClass =
  'rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs text-gray-700 dark:border-white/10 dark:bg-gray-800 dark:text-gray-200';

export function CalibrationDisagreementList({
  disagreements,
  emptyNote,
}: CalibrationDisagreementListProps) {
  const [direction, setDirection] =
    useState<DisagreementDirectionFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [copiedRow, setCopiedRow] = useState<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  const summary = useMemo(
    () => summarizeDisagreements(disagreements),
    [disagreements],
  );

  const filtered = useMemo(
    () => filterDisagreements(disagreements, { direction, keyword }),
    [disagreements, direction, keyword],
  );

  const visible = filtered.slice(0, visibleCount);

  const changeDirection = (next: DisagreementDirectionFilter) => {
    setDirection(next);
    setVisibleCount(PAGE_SIZE);
    setExpandedRow(null);
  };

  const changeKeyword = (next: string) => {
    setKeyword(next);
    setVisibleCount(PAGE_SIZE);
    setExpandedRow(null);
  };

  const copyIdentifier = async (key: string, text: string) => {
    const clipboard =
      typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== 'function') return;
    try {
      await clipboard.writeText(text);
      setCopiedRow(key);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedRow(null), 1500);
    } catch {
      // 剪贴板不可用或只读权限下静默降级，不弹错误。
    }
  };

  if (disagreements.length === 0) {
    return emptyNote ? (
      <div className="mt-2 text-xs text-gray-400">{emptyNote}</div>
    ) : null;
  }

  return (
    <div
      data-testid="calibration-disagreements"
      className="mt-2 space-y-2 text-xs text-gray-600 dark:text-gray-300"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-gray-500 dark:text-gray-400">
          分歧 {summary.total} 条
        </span>
        <span className="text-gray-500 dark:text-gray-400">
          判官偏严 {summary.strict}
        </span>
        <span className="text-gray-500 dark:text-gray-400">
          判官偏宽 {summary.lenient}
        </span>
        {summary.other > 0 ? (
          <span className="text-gray-500 dark:text-gray-400">
            结论不同 {summary.other}
          </span>
        ) : null}
        <select
          aria-label="按分歧方向筛选"
          className={controlClass}
          value={direction}
          onChange={(event) =>
            changeDirection(event.target.value as DisagreementDirectionFilter)
          }
        >
          <option value="all">全部方向</option>
          <option value="strict">{DIRECTION_LABELS.strict}</option>
          <option value="lenient">{DIRECTION_LABELS.lenient}</option>
          {summary.other > 0 ? (
            <option value="other">{DIRECTION_LABELS.other}</option>
          ) : null}
        </select>
        <input
          aria-label="搜索分歧标识"
          className={`${controlClass} min-w-[12rem] flex-1`}
          type="search"
          value={keyword}
          onChange={(event) => changeKeyword(event.target.value)}
          placeholder="搜索会话 / 用例标识"
        />
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-gray-200 px-3 py-2 text-gray-500 dark:border-white/10 dark:text-gray-400">
          没有匹配的分歧
        </div>
      ) : (
        <ul className="space-y-1">
          {visible.map((item, index) => {
            const key = disagreementRowKey(item, index);
            const direction = disagreementDirection(
              item.judgeVerdict,
              item.humanCorrectness,
            );
            const identifier = disagreementIdentifier(item);
            const isConversation = Boolean(item.conversationId);
            const expanded = expandedRow === key;
            return (
              <li
                key={key}
                className="rounded-lg border border-gray-100 bg-white dark:border-white/10 dark:bg-gray-900/40"
              >
                <button
                  type="button"
                  aria-label={`分歧详情 ${identifier}`}
                  aria-expanded={expanded}
                  className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left hover:bg-gray-50 dark:hover:bg-white/5"
                  onClick={() => setExpandedRow(expanded ? null : key)}
                >
                  <span className={directionBadgeClass(direction)}>
                    {DIRECTION_LABELS[direction]}
                  </span>
                  <span className="text-gray-500 dark:text-gray-400">
                    {isConversation ? '会话' : '用例'}
                  </span>
                  <span className="font-mono text-xs text-gray-800 dark:text-gray-100">
                    {identifier}
                  </span>
                  <span className="text-gray-600 dark:text-gray-300">
                    判官 {verdictLabel(item.judgeVerdict)} / 人工{' '}
                    {verdictLabel(item.humanCorrectness)}
                  </span>
                </button>
                {expanded ? (
                  <div className="space-y-1 border-t border-gray-100 px-3 pb-2 pt-2 dark:border-white/10">
                    {item.question ? (
                      <p className="text-gray-700 dark:text-gray-200">
                        <span className="font-medium">题目：</span>
                        {item.question}
                      </p>
                    ) : null}
                    {item.judgeReason ? (
                      <p className="whitespace-pre-wrap text-gray-700 dark:text-gray-200">
                        <span className="font-medium">判官理由：</span>
                        {item.judgeReason}
                      </p>
                    ) : null}
                    {item.humanComment ? (
                      <p className="whitespace-pre-wrap text-gray-700 dark:text-gray-200">
                        <span className="font-medium">人工备注：</span>
                        {item.humanComment}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        className={controlClass}
                        onClick={() => void copyIdentifier(key, identifier)}
                      >
                        {copiedRow === key ? '已复制' : '复制标识'}
                      </button>
                      {item.conversationId ? (
                        <a
                          href={`/ai-ops/context?conversationId=${encodeURIComponent(item.conversationId)}`}
                          className="rounded-lg border border-gray-200 px-2 py-1 text-xs text-sky-700 hover:bg-sky-50 dark:border-white/10 dark:text-sky-300 dark:hover:bg-sky-500/10"
                        >
                          打开会话
                        </a>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {visibleCount < filtered.length ? (
        <button
          type="button"
          className={controlClass}
          onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
        >
          加载更多
        </button>
      ) : null}
    </div>
  );
}
