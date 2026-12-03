'use client';

import React, { useMemo, useState } from 'react';
import { useRequest } from 'ahooks';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { aiOpsApi } from '@/api';
import { AiErrorBanner } from '@/components/ai-ops/AiErrorBanner';
import type { AiEvalReportTrendPoint } from '@/type/types';
import { DaysToggle, type DaysOption } from './DaysToggle';
import { TrendEmptyState } from './TrendEmptyState';

const cardClass =
  'rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900';

const SAMPLE_THRESHOLD = 20;

function shortTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(5, 16).replace('T', ' ');
}

function pct(value: number | null): string {
  return value == null ? '—' : `${(value * 100).toFixed(1)}%`;
}

function gateLabel(gatePassed: boolean | null): string {
  if (gatePassed == null) return '门禁数据缺失';
  return gatePassed ? 'PASS' : 'FAIL';
}

function gateClass(gatePassed: boolean | null): string {
  if (gatePassed == null) return 'text-gray-400';
  return gatePassed
    ? 'text-emerald-600 dark:text-emerald-300'
    : 'text-red-600 dark:text-red-300';
}

/**
 * 评测趋势图数据：不可比的点给 null 断线，而不是画成上一次的延续；
 * 指标缺失或分母为 0 保留 null。
 */
export function buildEvalChartData(
  points: AiEvalReportTrendPoint[],
  metric: string,
) {
  return points.map((point) => ({
    label: shortTime(point.generatedAt),
    runId: point.runId,
    value: point.comparable ? (point.aggregates?.[metric]?.rate ?? null) : null,
  }));
}

export function EvalTrendChart() {
  const [days, setDays] = useState<DaysOption>(30);
  const [metric, setMetric] = useState('answered');
  const { data, loading, error, refresh } = useRequest(
    () => aiOpsApi.getEvalReportTrend(days),
    { refreshDeps: [days] },
  );

  const points = useMemo(
    () => (data as AiEvalReportTrendPoint[] | undefined) ?? [],
    [data],
  );

  const metrics = useMemo(() => {
    const keys = new Set<string>();
    for (const point of points) {
      for (const key of Object.keys(point.aggregates ?? {})) keys.add(key);
    }
    const list = [...keys];
    if (list.length === 0) return ['answered'];
    return list.includes('answered')
      ? ['answered', ...list.filter((k) => k !== 'answered')]
      : list;
  }, [points]);

  const activeMetric = metrics.includes(metric) ? metric : metrics[0];

  const chartData = useMemo(
    () => buildEvalChartData(points, activeMetric),
    [points, activeMetric],
  );

  return (
    <section className={cardClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">评测趋势</h2>
          <p className="mt-1 text-xs text-gray-500">
            UTC · 按报告生成时间升序 · 不可比的点断线
          </p>
        </div>
        <div className="flex items-center gap-3">
          <select
            aria-label="评测指标"
            value={activeMetric}
            onChange={(event) => setMetric(event.target.value)}
            className="rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs dark:border-white/10 dark:bg-gray-900"
          >
            {metrics.map((key) => (
              <option key={key} value={key}>
                {key}
              </option>
            ))}
          </select>
          <DaysToggle value={days} onChange={setDays} />
        </div>
      </div>

      {error ? (
        <div className="mt-3">
          <AiErrorBanner
            message="读取评测趋势失败，请稍后重试。"
            onRetry={() => void refresh()}
          />
        </div>
      ) : null}

      {loading ? (
        <div className="mt-3 h-48 animate-pulse rounded-xl bg-gray-100 dark:bg-white/5" />
      ) : points.length === 0 ? (
        <div className="mt-3">
          <TrendEmptyState
            title="窗口内还没有可用的评测报告"
            hint="运行每日评测后，这里会按生成的 UTC 时间出现运行点。"
          />
        </div>
      ) : (
        <>
          <div className="mt-3">
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis
                  tick={{ fontSize: 11 }}
                  tickFormatter={(value: number) => pct(value)}
                  width={54}
                  allowDecimals
                />
                <Tooltip
                  formatter={(value: unknown) =>
                    pct(typeof value === 'number' ? value : null)
                  }
                />
                <Line
                  type="monotone"
                  dataKey="value"
                  stroke="#6366f1"
                  strokeWidth={2}
                  dot
                  connectNulls={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="text-left text-gray-500">
                <tr>
                  <th className="px-2 py-1">运行</th>
                  <th className="px-2 py-1">dataset</th>
                  <th className="px-2 py-1">会话</th>
                  <th className="px-2 py-1">门禁</th>
                  <th className="px-2 py-1">可比性</th>
                </tr>
              </thead>
              <tbody>
                {points.map((point) => {
                  const row = point.aggregates?.[activeMetric];
                  const sample = (row?.pass ?? 0) + (row?.fail ?? 0);
                  return (
                    <tr
                      key={`${point.runId}-${point.generatedAt}`}
                      className="border-t border-gray-100 dark:border-white/5"
                    >
                      <td className="px-2 py-1 font-mono">{point.runId}</td>
                      <td className="px-2 py-1">
                        {point.datasetVersion || '—'}
                      </td>
                      <td className="px-2 py-1">
                        {point.conversationCount}
                        {sample > 0 && sample < SAMPLE_THRESHOLD ? (
                          <span className="ml-1 text-amber-600 dark:text-amber-300">
                            样本不足
                          </span>
                        ) : null}
                      </td>
                      <td
                        className={`px-2 py-1 ${gateClass(point.gatePassed)}`}
                      >
                        {gateLabel(point.gatePassed)}
                      </td>
                      <td className="px-2 py-1">
                        {point.comparable ? (
                          <span className="text-gray-400">可比</span>
                        ) : (
                          <span className="text-amber-600 dark:text-amber-300">
                            不可比：{point.incomparableReasons.join('；')}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
