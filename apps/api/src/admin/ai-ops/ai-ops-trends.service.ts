import { Injectable } from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DAYS = 30;
const MIN_DAYS = 1;
const MAX_DAYS = 90;

export type OpsMetricUnit = 'count' | 'ratio' | 'ms' | 'second';

export interface OpsTrendPoint {
  date: string;
  value: number | null;
  numerator: number;
  denominator: number;
  sampleSize: number;
}

export interface OpsTrendSeries {
  key: string;
  label: string;
  unit: OpsMetricUnit;
  dimension: 'ALL' | 'intent';
  points: OpsTrendPoint[];
}

/** 诊断行不进业务序列，单独返回，前端可解释“这天为什么没有业务数据”。 */
export interface OpsTrendDiagnostic {
  date: string;
  metric: string;
  value: number | null;
  meta: Record<string, unknown> | null;
}

export interface OpsTrendsResponse {
  days: number;
  timezone: 'UTC';
  generatedAt: string;
  daysWithData: number;
  series: OpsTrendSeries[];
  diagnostics: OpsTrendDiagnostic[];
}

const METRIC_LABELS: Record<string, string> = {
  session_volume: '会话量',
  session_volume_sim: '模拟会话量',
  handoff_rate: '转人工率',
  action_success_rate: '动作成功率',
  feedback_model_error: '模型错误',
  feedback_service_error: '服务故障',
  feedback_unexpected_transfer: '误转人工',
  feedback_pending: '待处理反馈',
  sla_waiting_peak: '排队峰值',
  sla_breached_ratio: 'SLA 超时分钟占比',
  sla_longest_wait: '最长等待（秒）',
  token_total: 'Token 总量',
  request_count: '请求数',
  latency_p50: '延迟 P50',
  latency_p95: '延迟 P95',
};

const RATIO_METRICS = new Set([
  'handoff_rate',
  'action_success_rate',
  'sla_breached_ratio',
]);

const LATENCY_METRICS = new Set(['latency_p50', 'latency_p95']);

/** 已知指标的展示顺序；意图序列排在最后，按 key 字典序。 */
const METRIC_ORDER = Object.keys(METRIC_LABELS);

function clampDays(days: number | undefined): number {
  if (!Number.isFinite(days)) return DEFAULT_DAYS;
  return Math.min(MAX_DAYS, Math.max(MIN_DAYS, Math.trunc(days as number)));
}

function unitOf(metric: string): OpsMetricUnit {
  if (RATIO_METRICS.has(metric) || metric.startsWith('intent_')) {
    return 'ratio';
  }
  if (LATENCY_METRICS.has(metric)) return 'ms';
  if (metric === 'sla_longest_wait') return 'second';
  return 'count';
}

function labelOf(metric: string, dimensionValue: string): string {
  if (metric.startsWith('intent_')) return `意图：${dimensionValue}`;
  return METRIC_LABELS[metric] ?? metric;
}

/** 白名单：只有已知业务指标与 intent_* 可以进入趋势序列。 */
function isBusinessMetric(metric: string): boolean {
  return metric in METRIC_LABELS || metric.startsWith('intent_');
}

function isDiagnosticMeta(meta: unknown): boolean {
  return (
    !!meta &&
    typeof meta === 'object' &&
    !Array.isArray(meta) &&
    (meta as Record<string, unknown>).kind === 'diagnostic'
  );
}

/**
 * 运营趋势读取器。
 *
 * 只读快照表，不在请求时重算；只返回已存在的完整 UTC 日，缺失日不补点。
 * value=null（分母 0）原样透传，前端据此断线而不是画成 0。
 */
@Injectable()
export class AiOpsTrendsService {
  constructor(private readonly prisma: PrismaService) {}

  async getTrends(days?: number): Promise<OpsTrendsResponse> {
    const windowDays = clampDays(days);
    const todayStart = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS);
    const start = new Date(todayStart.getTime() - windowDays * DAY_MS);
    // 今天不算趋势：右边界取昨天 23:59:59.999。
    const end = new Date(todayStart.getTime() - 1);

    const rows = await this.prisma.aiOpsMetricDaily.findMany({
      where: { day: { gte: start, lte: end } },
      orderBy: [{ day: 'asc' }, { metric: 'asc' }],
      select: {
        day: true,
        metric: true,
        dimension: true,
        dimensionValue: true,
        numerator: true,
        denominator: true,
        value: true,
        sampleSize: true,
        meta: true,
      },
    });

    const businessRows = rows.filter(
      (row) => isBusinessMetric(row.metric) && !isDiagnosticMeta(row.meta),
    );
    const diagnosticRows = rows.filter((row) => isDiagnosticMeta(row.meta));

    const grouped = new Map<string, typeof businessRows>();
    for (const row of businessRows) {
      const list = grouped.get(row.metric);
      if (list) list.push(row);
      else grouped.set(row.metric, [row]);
    }

    const series: OpsTrendSeries[] = [...grouped.entries()].map(
      ([metric, list]) => ({
        key: metric,
        label: labelOf(metric, list[0].dimensionValue),
        unit: unitOf(metric),
        dimension: list[0].dimension === 'intent' ? 'intent' : 'ALL',
        points: list
          .map((row) => ({
            date: row.day.toISOString().slice(0, 10),
            value: row.value,
            numerator: row.numerator,
            denominator: row.denominator,
            sampleSize: row.sampleSize,
          }))
          .sort((a, b) => a.date.localeCompare(b.date)),
      }),
    );

    series.sort((a, b) => {
      const ai = METRIC_ORDER.indexOf(a.key);
      const bi = METRIC_ORDER.indexOf(b.key);
      if (ai !== -1 || bi !== -1) {
        return (ai === -1 ? Number.MAX_SAFE_INTEGER : ai) -
          (bi === -1 ? Number.MAX_SAFE_INTEGER : bi);
      }
      return a.key.localeCompare(b.key);
    });

    const daysWithData = new Set(
      businessRows.map((row) => row.day.toISOString().slice(0, 10)),
    ).size;

    const diagnostics: OpsTrendDiagnostic[] = diagnosticRows.map((row) => ({
      date: row.day.toISOString().slice(0, 10),
      metric: row.metric,
      value: row.value,
      meta:
        row.meta && typeof row.meta === 'object' && !Array.isArray(row.meta)
          ? (row.meta as Record<string, unknown>)
          : null,
    }));

    return {
      days: windowDays,
      timezone: 'UTC',
      generatedAt: new Date().toISOString(),
      daysWithData,
      series,
      diagnostics,
    };
  }
}
