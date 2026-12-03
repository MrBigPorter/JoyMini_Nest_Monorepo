'use client';

import React from 'react';

/**
 * 趋势区的诚实空态：数据不存在时说明原因，不画 0 线。
 */
export function TrendEmptyState({
  title,
  hint,
}: {
  title: string;
  hint?: string;
}) {
  return (
    <div className="rounded-xl border border-dashed border-gray-200 bg-white px-4 py-8 text-center dark:border-white/10 dark:bg-gray-900">
      <p className="text-sm text-gray-600 dark:text-gray-300">{title}</p>
      {hint ? (
        <p className="mt-1 text-xs text-gray-400">{hint}</p>
      ) : null}
    </div>
  );
}
