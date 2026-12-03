'use client';

import React, { useMemo, useState } from 'react';
import { useRequest } from 'ahooks';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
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
import type {
  AiOpsMetricUnit,
  AiOpsSeries,
  AiOpsTrendResponse,
} from '@/type/types';
import { DaysToggle, type DaysOption } from './DaysToggle';
import { TrendEmptyState } from './TrendEmptyState';

const DAY_MS = 24 * 60 * 60 * 1000;
const COLORS = [
  '#6366f1',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#06b6d4',
  '#ec4899',
  '#84cc16',
];

type ChartRow = Record<string, string | number | null>;

const cardClass =
  'rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900';

function utcDayString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * 把各指标序列按 UTC 日对齐成连续行：窗口内缺失的日期补 null，
 * 已有但分母为 0 的点保留 null。null 在折线里断线，绝不画成 0。
 */
export function buildChartRows(series: AiOpsSeries[]): ChartRow[] {
  const dates = new Set<string>();
  for (const item of series) {
    for (const point of item.points) dates.add(point.date);
  }
  if (dates.size === 0) return [];

  const sorted = [...dates].sort();
  const bySeries = new Map<string, Map<string, number | null>>();
  for (const item of series) {
    bySeries.set(
      item.key,
      new Map(item.points.map((point) => [point.date, point.value])),
    );
  }

  const rows: ChartRow[] = [];
  const end = Date.parse(`${sorted[sorted.length - 1]}T00:00:00.000Z`);
  for (
    let time = Date.parse(`${sorted[0]}T00:00:00.000Z`);
    time <= end;
    time += DAY_MS
  ) {
    const date = utcDayString(new Date(time));
    const row: ChartRow = { date };
    for (const item of series) {
      row[item.key] = bySeries.get(item.key)?.get(date) ?? null;
    }
    rows.push(row);
  }
  return rows;
}

export function formatMetricValue(
  unit: AiOpsMetricUnit,
  value: number | null,
): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (unit === 'ratio') return `${(value * 100).toFixed(1)}%`;
  if (unit === 'ms') return `${Math.round(value)} ms`;
  if (unit === 'second') return `${value} s`;
  return value.toLocaleString();
}

/** 比例类样本 <20、延迟类 <30 的点只作参考。 */
export function isLowSample(unit: AiOpsMetricUnit, sampleSize: number): boolean {
  if (unit === 'ratio') return sampleSize < 20;
  if (unit === 'ms') return sampleSize < 30;
  return false;
}

/** 最新快照距今天的 UTC 天数；1 表示昨天，属于正常。 */
export function snapshotGapDays(lastDate: string, now = new Date()): number {
  const todayStart = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const last = Date.parse(`${lastDate}T00:00:00.000Z`);
  return Math.floor((todayStart - last) / DAY_MS);
}

function hasLowSample(series: AiOpsSeries[]): boolean {
  return series.some((item) =>
    item.points.some((point) => isLowSample(item.unit, point.sampleSize)),
  );
}

function TrendCard({
  title,
  hint,
  rows,
  keys,
  unit,
  variant = 'line',
  stacked = false,
  height = 200,
}: {
  title: string;
  hint?: string;
  rows: ChartRow[];
  keys: string[];
  unit: AiOpsMetricUnit;
  variant?: 'line' | 'area' | 'bar';
  stacked?: boolean;
  height?: number;
}) {
  const tick = (value: number) => formatMetricValue(unit, value);
  const tooltip = (value: unknown) =>
    formatMetricValue(unit, typeof value === 'number' ? value : null);

  return (
    <section className={cardClass}>
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {hint ? <p className="mt-1 text-xs text-gray-500">{hint}</p> : null}
      </div>
      <div className="mt-3">
        <ResponsiveContainer width="100%" height={height}>
          {variant === 'bar' ? (
            <BarChart data={rows}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="date" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} tickFormatter={tick} width={54} />
              <Tooltip formatter={tooltip} />
              {keys.map((key, index) => (
                <Bar
                  key={key}
                  dataKey={key}
                  stackId={stacked ? 'stack' : undefined}
                  fill={COLORS[index % COLORS.length]}
                  isAnimationActive={false}
                />
              ))}
            </BarChart>
          ) : variant === 'area' ? (
            <AreaChart data={rows}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="date" tick={{ fontSize: 11 }} />
              <YAxis
                tick={{ fontSize: 11 }}
                tickFormatter={tick}
                width={54}
                allowDecimals={unit === 'ratio'}
              />
              <Tooltip formatter={tooltip} />
              {keys.map((key, index) => (
                <Area
                  key={key}
                  type="monotone"
                  dataKey={key}
                  stroke={COLORS[index % COLORS.length]}
                  fill={COLORS[index % COLORS.length]}
                  fillOpacity={0.15}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ))}
            </AreaChart>
          ) : (
            <LineChart data={rows}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="date" tick={{ fontSize: 11 }} />
              <YAxis
                tick={{ fontSize: 11 }}
                tickFormatter={tick}
                width={54}
                allowDecimals={unit === 'ratio'}
              />
              <Tooltip formatter={tooltip} />
              {keys.map((key, index) => (
                <Line
                  key={key}
                  type="monotone"
                  dataKey={key}
                  stroke={COLORS[index % COLORS.length]}
                  strokeWidth={2}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          )}
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function IntentBreakdown({ series }: { series: AiOpsSeries[] }) {
  const latest = useMemo(() => {
    const intentSeries = series.filter((item) => item.dimension === 'intent');
    const dates = intentSeries.flatMap((item) =>
      item.points.map((point) => point.date),
    );
    const date = dates.sort().slice(-1)[0];
    if (!date) return [];
    return intentSeries
      .map((item) => {
        const point = item.points.find((entry) => entry.date === date);
        return {
          name: item.label.replace(/^意图：/, ''),
          value: point?.value ?? 0,
        };
      })
      .filter((item) => item.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);
  }, [series]);

  if (latest.length === 0) return null;

  return (
    <section className={cardClass}>
      <h3 className="text-sm font-semibold">意图分布（最后一天）</h3>
      <p className="mt-1 text-xs text-gray-500">仅统计生产流量，按占比排序</p>
      <div className="mt-3">
        <ResponsiveContainer width="100%" height={200}>
          <BarChart data={latest} layout="vertical">
            <CartesianGrid strokeDasharray="3 3" horizontal={false} />
            <XAxis
              type="number"
              tick={{ fontSize: 11 }}
              tickFormatter={(value: number) =>
                formatMetricValue('ratio', value)
              }
            />
            <YAxis
              type="category"
              dataKey="name"
              tick={{ fontSize: 11 }}
              width={90}
            />
            <Tooltip
              formatter={(value: unknown) =>
                formatMetricValue(
                  'ratio',
                  typeof value === 'number' ? value : null,
                )
              }
            />
            <Bar dataKey="value" fill="#6366f1" isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function seriesByKey(
  series: AiOpsSeries[],
  keys: string[],
): AiOpsSeries[] {
  return keys
    .map((key) => series.find((item) => item.key === key))
    .filter((item): item is AiOpsSeries => item !== undefined);
}

export function OpsTrendSection() {
  const [days, setDays] = useState<DaysOption>(30);
  const { data, loading, error, refresh } = useRequest(
    () => aiOpsApi.getOpsTrends(days),
    { refreshDeps: [days] },
  );

  const response = data as AiOpsTrendResponse | undefined;
  const series = response?.series ?? [];
  const rows = useMemo(() => buildChartRows(series), [series]);
  const volume = seriesByKey(series, [
    'session_volume',
    'session_volume_sim',
  ]);
  const usage = seriesByKey(series, ['token_total', 'request_count']);
  const rates = seriesByKey(series, ['handoff_rate', 'action_success_rate']);
  const feedbackKinds = seriesByKey(series, [
    'feedback_model_error',
    'feedback_service_error',
    'feedback_unexpected_transfer',
  ]);
  const pending = seriesByKey(series, ['feedback_pending']);
  const breached = seriesByKey(series, ['sla_breached_ratio']);
  const waiting = seriesByKey(series, ['sla_waiting_peak']);
  const longestWait = seriesByKey(series, ['sla_longest_wait']);
  const latency = seriesByKey(series, ['latency_p50', 'latency_p95']);

  const lastDate = rows.length > 0 ? String(rows[rows.length - 1].date) : '';
  const gap = lastDate ? snapshotGapDays(lastDate) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">运营趋势</h2>
          <p className="mt-1 text-xs text-gray-500">
            UTC · 今日不计入趋势 · 缺失日不补点
          </p>
        </div>
        <div className="flex items-center gap-3">
          <DaysToggle value={days} onChange={setDays} />
        </div>
      </div>

      {error ? (
        <AiErrorBanner
          message="读取运营趋势失败，请稍后重试。"
          onRetry={() => void refresh()}
        />
      ) : null}

      {loading ? (
        <div className="h-56 animate-pulse rounded-xl bg-gray-100 dark:bg-white/5" />
      ) : !response || response.daysWithData === 0 ? (
        <TrendEmptyState
          title="还没有运营快照"
          hint="快照从上线开始按 UTC 日积累，可先运行 ai-ops-snapshot 补跑昨天。"
        />
      ) : response.daysWithData < 2 ? (
        <TrendEmptyState
          title="只有 1 天快照，趋势需要至少 2 天"
          hint="明天起会多一个点；今天的数据不计入趋势。"
        />
      ) : (
        <>
          {gap > 1 ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
              最近 {gap - 1} 天没有快照（最后一天 {lastDate}），趋势不补点。
            </div>
          ) : null}

          {hasLowSample(series) ? (
            <p className="text-xs text-gray-500">
              部分点样本不足（比例类 &lt;20、延迟 &lt;30），仅供参考。
            </p>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-2">
            <TrendCard
              title="会话量"
              hint="排除评测模拟流量，模拟会话单列"
              rows={rows}
              keys={volume.map((item) => item.key)}
              unit="count"
              variant="area"
            />
            <TrendCard
              title="Token 与请求"
              hint="主链路成功流"
              rows={rows}
              keys={usage.map((item) => item.key)}
              unit="count"
              variant="area"
            />
            <TrendCard
              title="转人工率与动作成功率"
              hint="动作只统计终态；分母为 0 时断线"
              rows={rows}
              keys={rates.map((item) => item.key)}
              unit="ratio"
            />
            <TrendCard
              title="反馈异常（每日）"
              hint="按 failureKind 计数"
              rows={rows}
              keys={feedbackKinds.map((item) => item.key)}
              unit="count"
              variant="bar"
              stacked
            />
            <TrendCard
              title="待处理反馈（积压）"
              hint="截至快照执行时仍为 PENDING"
              rows={rows}
              keys={pending.map((item) => item.key)}
              unit="count"
            />
            <TrendCard
              title="SLA 超时分钟占比"
              hint="breached>0 的分钟数 / 有快照的分钟数"
              rows={rows}
              keys={breached.map((item) => item.key)}
              unit="ratio"
            />
            <TrendCard
              title="排队峰值"
              hint="每分钟 waiting 的当日最大值"
              rows={rows}
              keys={waiting.map((item) => item.key)}
              unit="count"
            />
            <TrendCard
              title="最长等待"
              rows={rows}
              keys={longestWait.map((item) => item.key)}
              unit="second"
            />
            <TrendCard
              title="延迟 P50 / P95"
              hint="生产链路，毫秒"
              rows={rows}
              keys={latency.map((item) => item.key)}
              unit="ms"
            />
          </div>

          <IntentBreakdown series={series} />
        </>
      )}
    </div>
  );
}
