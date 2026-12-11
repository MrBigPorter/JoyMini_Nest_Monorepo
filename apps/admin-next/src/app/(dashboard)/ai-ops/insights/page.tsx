'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRequest } from 'ahooks';
import { aiQualityApi } from '@/api';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { AiErrorBanner } from '@/components/ai-ops/AiErrorBanner';
import type { AiInsightsOverview, AiInsightsRate } from '@/type/types';
import {
  compareAllInsightMetrics,
  directionLabel,
  formatInsightDelta,
  formatInsightRate,
} from '@/lib/ai-insights-metrics';
import {
  insightComparisonWindows,
  type InsightComparisonMode,
} from '@/lib/ai-insights-windows';

const TRANSFER_REASON_LABELS: Record<string, string> = {
  explicit_request: '用户明确要求',
  negative_sentiment: '负面情绪',
  repeated_attempts: '反复追问未解决',
  agent_request: '客服主动接管',
  ai_error: 'AI 异常',
  manual_switch: '人工手动切换',
  below_accept_threshold: '意图置信度不足',
  below_llm_fallback_threshold: 'LLM 兜底置信度不足',
  below_execution_threshold: '执行阈值不足',
  unknown: '未知',
};

const REVIEW_STATUS_LABELS: Record<string, string> = {
  PENDING: '待审核',
  REVIEWED: '已审核',
  IGNORED: '已忽略',
};

function isoDaysAgo(days: number) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

function labelOf(map: Record<string, string>, raw: string): string {
  return map[raw] ?? raw;
}

function formatNumber(value: number | undefined): string {
  return typeof value === 'number' ? value.toLocaleString() : '—';
}

function formatRate(rate: AiInsightsRate | undefined): string {
  if (!rate) return '—';
  // 后端在分母为 0 时固定返回 rate=0；直接格式化会显示成「0.0%」，
  // 运营会把「没有样本」读成「错误率极低」。必须如实说明没有样本。
  if (rate.denominator === 0) return '暂无样本';
  return `${(rate.rate * 100).toFixed(1)}%`;
}

function formatFraction(rate: AiInsightsRate | undefined): string {
  return rate ? `分子/分母：${rate.numerator} / ${rate.denominator}` : '—';
}

function formatTransferRate(overview: AiInsightsOverview): string {
  const numerator = overview.transfers.numerator ?? overview.transfers.total;
  const denominator = overview.transfers.denominator ?? overview.conversations;
  if (!denominator) return '暂无样本';
  const pct = (numerator / denominator) * 100;
  return `${pct.toFixed(1)}% (${numerator}/${denominator})`;
}

type CompareMode = InsightComparisonMode | 'custom';

interface InsightsPayload {
  current: AiInsightsOverview | null;
  previous?: AiInsightsOverview | null;
}

export default function AiInsightsPage() {
  const [mode, setMode] = useState<CompareMode>('today');
  const [from, setFrom] = useState(isoDaysAgo(7));
  const [to, setTo] = useState(isoDaysAgo(0));
  const invalidRange = Boolean(from && to && from > to);
  // 进入页面时冻结 now：否则每次渲染都生成新窗口，轮询会一直抖动。
  const [now] = useState(() => new Date());
  const windows = useMemo(() => {
    const kind: InsightComparisonMode =
      mode === 'last7' ? 'last7' : 'today';
    return insightComparisonWindows(kind, now);
  }, [mode, now]);

  const { data, loading, error, refresh } = useRequest(
    (): Promise<InsightsPayload | null> => {
      if (invalidRange) return Promise.resolve(null);
      if (mode === 'custom') {
        return aiQualityApi
          .insightsOverview({ from, to })
          .then((current): InsightsPayload => ({
            current: current as AiInsightsOverview,
          }));
      }
      return Promise.all([
        aiQualityApi.insightsOverview(windows.current),
        aiQualityApi.insightsOverview(windows.previous),
      ]).then(
        ([current, previous]): InsightsPayload => ({
          current: current as AiInsightsOverview,
          previous: previous as AiInsightsOverview,
        }),
      );
    },
    { refreshDeps: [mode, from, to] },
  );
  const overview = data?.current;
  const comparison = data?.previous
    ? compareAllInsightMetrics(data.current, data.previous)
    : [];

  const kpis: Array<{
    label: string;
    value: string;
    sub?: string;
    href?: string;
  }> = [
    {
      label: '会话数',
      value: formatNumber(overview?.conversations),
      href: '/customer-service',
    },
    {
      label: 'AI 消息',
      value: formatNumber(overview?.messages.ai),
    },
    {
      label: '转人工率',
      value: overview ? formatTransferRate(overview) : '—',
      sub: '会话口径；分母 = 窗口内创建或转人工的 SUPPORT/AI 会话（暂无列表下钻）',
    },
    {
      label: '模型错误率',
      value: formatRate(overview?.rates?.modelError),
      sub: formatFraction(overview?.rates?.modelError),
    },
    {
      label: '服务故障率',
      value: formatRate(overview?.rates?.serviceError),
      sub: formatFraction(overview?.rates?.serviceError),
    },
    {
      label: '误转率',
      value: formatRate(overview?.rates?.misTransfer),
      sub: formatFraction(overview?.rates?.misTransfer),
    },
    {
      label: '重复追问',
      value: formatNumber(overview?.feedback.repeatedQuestion),
      href: '/ai-ops/quality?queue=SIGNAL&signal=repeated_question',
    },
    {
      label: '用户放弃',
      value: formatNumber(overview?.feedback.abandoned),
      href: '/ai-ops/quality?queue=SIGNAL&signal=abandoned',
    },
    {
      label: '人工消息（客服回复）',
      value: formatNumber(overview?.messages.human),
    },
    {
      label: '疑似误转（信号区）',
      value: formatNumber(
        overview?.feedback.suspectedMisTransfer ??
          overview?.feedback.transferred,
      ),
      href: '/ai-ops/quality?signal=transferred',
    },
    {
      label: 'Token 用量',
      value: formatNumber(overview?.usage.totalTokens),
      href: '/ai-ops/usage',
    },
    {
      label: '请求数',
      value: formatNumber(overview?.usage.requests),
      href: '/ai-ops/usage',
    },
  ];

  return (
    <div className="space-y-5 p-4">
      <PageHeader
        title="运营洞察"
      />

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {(
          [
            ['today', '今天 vs 昨天同一时段'],
            ['last7', '近 7 天 vs 前 7 天'],
            ['custom', '自定义日期'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            className={`rounded-lg border px-3 py-1.5 ${
              mode === value
                ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-500/10 dark:text-blue-300'
                : 'dark:border-white/10'
            }`}
            onClick={() => setMode(value)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-2">
          <span className="text-xs text-gray-500">From</span>
          <input
            type="date"
            aria-label="From date"
            className="rounded-lg border px-3 py-1.5 dark:border-white/10 dark:bg-gray-800"
            value={from}
            onChange={(e) => {
              setMode('custom');
              setFrom(e.target.value);
            }}
          />
        </label>
        <span>→</span>
        <label className="flex items-center gap-2">
          <span className="text-xs text-gray-500">To</span>
          <input
            type="date"
            aria-label="To date"
            className="rounded-lg border px-3 py-1.5 dark:border-white/10 dark:bg-gray-800"
            value={to}
            onChange={(e) => {
              setMode('custom');
              setTo(e.target.value);
            }}
          />
        </label>
        <span className="text-xs text-gray-500">
          时间范围：
          {overview?.range
            ? `${overview.range.from} → ${overview.range.to}`
            : `${from || '—'} → ${to || '—'}`}
          {' · '}
          {overview?.range?.timezone ?? 'UTC'}
        </span>
      </div>

      {invalidRange ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          开始日期不能晚于结束日期，请调整筛选范围。
        </div>
      ) : loading ? (
        <div className="py-6 text-center text-sm text-gray-400">加载中…</div>
      ) : error ? (
        <AiErrorBanner message="洞察数据加载失败，请重试" onRetry={refresh} />
      ) : !overview ? (
        <div className="py-6 text-center text-sm text-gray-400">暂无数据</div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {kpis.map((kpi) => {
              const content = (
                <>
                  <div className="text-xs text-gray-500">{kpi.label}</div>
                  <div className="mt-1 text-2xl font-semibold">{kpi.value}</div>
                  {kpi.sub ? (
                    <div className="mt-1 text-xs text-gray-500">{kpi.sub}</div>
                  ) : null}
                </>
              );

              return kpi.href ? (
                <Link
                  key={kpi.label}
                  href={kpi.href}
                  className="rounded-xl border p-4 transition hover:border-blue-400 dark:border-white/10"
                >
                  {content}
                </Link>
              ) : (
                <div
                  key={kpi.label}
                  className="rounded-xl border p-4 dark:border-white/10"
                >
                  {content}
                </div>
              );
            })}
          </div>

          {comparison.length > 0 ? (
            <section
              data-testid="insights-comparison"
              className="rounded-xl border p-4 dark:border-white/10"
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">本期对比</h2>
                <span className="text-[11px] text-gray-400">
                  差值 = 本期 − 对比期 · 分母 &lt; 20 不下结论
                </span>
              </div>
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="text-xs text-gray-500">
                    <th className="py-1 text-left font-medium">指标</th>
                    <th className="py-1 text-right font-medium">本期</th>
                    <th className="py-1 text-right font-medium">对比期</th>
                    <th className="py-1 text-right font-medium">差值</th>
                    <th className="py-1 text-right font-medium">方向</th>
                    <th className="py-1 text-right font-medium">分母</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.map((row) => (
                    <tr
                      key={row.def.key}
                      className="border-t dark:border-white/5"
                    >
                      <td className="py-1">{row.def.label}</td>
                      <td className="py-1 text-right">
                        {formatInsightRate(row.current)}
                      </td>
                      <td className="py-1 text-right">
                        {formatInsightRate(row.previous)}
                      </td>
                      <td className="py-1 text-right">
                        {row.direction === 'insufficient'
                          ? '—'
                          : formatInsightDelta(row.delta)}
                      </td>
                      <td
                        className={`py-1 text-right ${
                          row.direction === 'worse'
                            ? 'text-red-600 dark:text-red-300'
                            : row.direction === 'better'
                              ? 'text-emerald-600 dark:text-emerald-300'
                              : 'text-gray-500'
                        }`}
                      >
                        {directionLabel(row.direction)}
                      </td>
                      <td className="py-1 text-right text-xs text-gray-500">
                        {row.current?.denominator ?? '—'} /{' '}
                        {row.previous?.denominator ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-xl border p-4 dark:border-white/10">
              <h2 className="mb-2 text-sm font-semibold">转人工原因</h2>
              {overview.transfers.byReason.length === 0 ? (
                <div className="py-4 text-sm text-gray-400">暂无</div>
              ) : (
                <table className="min-w-full text-sm">
                  <tbody>
                    {overview.transfers.byReason.map((item) => (
                      <tr
                        key={item.reason}
                        className="border-t dark:border-white/5"
                      >
                        <td className="py-1" title={item.reason}>
                          {labelOf(TRANSFER_REASON_LABELS, item.reason)}
                        </td>
                        <td className="py-1 text-right">{item.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="rounded-xl border p-4 dark:border-white/10">
              <h2 className="mb-2 text-sm font-semibold">反馈分诊状态</h2>
              {overview.feedback.byReviewStatus.length === 0 ? (
                <div className="py-4 text-sm text-gray-400">暂无</div>
              ) : (
                <table className="min-w-full text-sm">
                  <tbody>
                    {overview.feedback.byReviewStatus.map((item) => (
                      <tr
                        key={item.status}
                        className="border-t dark:border-white/5"
                      >
                        <td className="py-1" title={item.status}>
                          {labelOf(REVIEW_STATUS_LABELS, item.status)}
                        </td>
                        <td className="py-1 text-right">{item.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </div>

          <div className="rounded-xl border p-4 text-xs text-gray-500 dark:border-white/10">
            {(overview.notes ?? []).map((note) => (
              <div key={note}>· {note}</div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
