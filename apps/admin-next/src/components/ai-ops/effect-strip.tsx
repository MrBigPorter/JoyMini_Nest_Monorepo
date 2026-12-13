'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRequest } from 'ahooks';
import { aiQualityApi } from '@/api';
import type { AiInsightsOverview } from '@/type/types';
import {
  compareAllInsightMetrics,
  directionLabel,
  formatInsightDelta,
  formatInsightRate,
} from '@/lib/ai-insights-metrics';
import {
  formatUtcAsOf,
  insightComparisonWindows,
} from '@/lib/ai-insights-windows';

interface EffectStripData {
  current: AiInsightsOverview;
  previous: AiInsightsOverview;
}

/**
 * 首页「整体效果」条。
 *
 * 只展示登记在 `ai-insights-metrics` 里的线上指标：今日截至现在的值、
 * 昨日同一时段的值、差值与方向。分母 <20 时显示「样本不足」，不给方向。
 */
export function EffectStrip() {
  // 进入页面时冻结 now，避免每次渲染生成新窗口导致轮询抖动。
  const [now] = useState(() => new Date());
  const windows = useMemo(() => insightComparisonWindows('today', now), [now]);

  const { data, loading, error } = useRequest(
    async () => {
      const [current, previous] = await Promise.all([
        aiQualityApi.insightsOverview(windows.current),
        aiQualityApi.insightsOverview(windows.previous),
      ]);
      return {
        current: current as AiInsightsOverview,
        previous: previous as AiInsightsOverview,
      };
    },
    { pollingInterval: 60_000 },
  );

  const comparisons = compareAllInsightMetrics(data?.current, data?.previous);

  return (
    <section
      data-testid="effect-strip"
      className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">整体效果</h2>
        <span className="text-[11px] text-gray-400">
          截至 {formatUtcAsOf(now)}（UTC）· 对比昨日同一时段
        </span>
      </div>

      {error ? (
        <div className="mt-3 text-sm text-red-600 dark:text-red-300">
          整体效果加载失败，下面的数字暂不可用。
        </div>
      ) : (
        <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {comparisons.map(({ def, current, previous, delta, direction }) => (
            <div
              key={def.key}
              className="rounded-lg border border-gray-100 px-3 py-2.5 dark:border-white/10"
              data-testid={`effect-${def.key}`}
            >
              <div className="text-xs text-gray-500">{def.label}</div>
              <div className="mt-1 text-xl font-semibold">
                {loading ? '—' : formatInsightRate(current)}
              </div>
              <div className="mt-1 text-[11px] text-gray-400">
                {loading
                  ? '加载中…'
                  : `昨日同期 ${formatInsightRate(previous)}`}
              </div>
              <div
                className={`mt-1 text-[11px] ${
                  direction === 'worse'
                    ? 'text-red-600 dark:text-red-300'
                    : direction === 'better'
                      ? 'text-emerald-600 dark:text-emerald-300'
                      : 'text-gray-400'
                }`}
              >
                {loading
                  ? ''
                  : `${formatInsightDelta(delta)} · ${directionLabel(direction)}`}
              </div>
              {current || previous ? (
                <div className="mt-1 text-[10px] text-gray-400">
                  分母 {current?.denominator ?? '—'} /{' '}
                  {previous?.denominator ?? '—'}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-3 text-xs">
        <Link className="text-blue-600 hover:underline" href="/ai-ops/insights">
          看运营洞察与完整对比
        </Link>
        <Link className="text-blue-600 hover:underline" href="/ai-ops/reports">
          看长周期趋势
        </Link>
      </div>
    </section>
  );
}
