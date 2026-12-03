'use client';

import React from 'react';

export const DAYS_OPTIONS = [7, 14, 30] as const;
export type DaysOption = (typeof DAYS_OPTIONS)[number];

/** 7 / 14 / 30 天范围切换，样式对齐 analytic 趋势区。 */
export function DaysToggle({
  value,
  onChange,
}: {
  value: DaysOption;
  onChange: (days: DaysOption) => void;
}) {
  return (
    <div className="flex gap-1" role="group" aria-label="趋势范围">
      {DAYS_OPTIONS.map((days) => (
        <button
          key={days}
          type="button"
          onClick={() => onChange(days)}
          aria-pressed={value === days}
          className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors ${
            value === days
              ? 'bg-primary-500 text-white'
              : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-white/10'
          }`}
        >
          {days}d
        </button>
      ))}
    </div>
  );
}
