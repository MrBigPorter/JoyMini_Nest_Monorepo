import type { AiInsightsOverview, AiInsightsRate } from '@/type/types';

/**
 * 线上运营指标登记表。
 *
 * 与 `openspec/specs/ai-quality/loop-contract` 的「指标必须登记族、分母与版本」
 * 对应：每个上屏的线上指标都在这里写清族、分子、分母、版本、消费者与展示位置，
 * 页面只按 key 取数，不再各写一份公式。
 *
 * 只登记 `/ai-ops` 与 `/ai-ops/insights` 上会展示的线上指标；评测指标（kbAccuracy
 * 等）属于另一族，定义在 `tools/eval/e2e/METRICS.md`，不在此列。
 */
export const INSIGHT_METRIC_FAMILY = 'online-ops-v1';
export const INSIGHT_METRIC_VERSION = 1;

/** 分母低于该值时不下结论：样本太小，方向可能只是噪声。 */
export const MIN_COMPARABLE_DENOMINATOR = 20;

export type InsightMetricKey =
  | 'transfers'
  | 'modelError'
  | 'serviceError'
  | 'misTransfer';

export interface InsightMetricDef {
  key: InsightMetricKey;
  label: string;
  family: typeof INSIGHT_METRIC_FAMILY;
  version: typeof INSIGHT_METRIC_VERSION;
  numerator: string;
  denominator: string;
  /** 明确不参与分子/分母的数据，防止口径被悄悄放大。 */
  exclusions: string;
  /** 这个指标朝哪个方向走算好。 */
  betterWhen: 'down' | 'up';
  /** 哪些页面消费它（展示位置）。 */
  consumers: string[];
}

export const INSIGHT_METRICS: InsightMetricDef[] = [
  {
    key: 'transfers',
    label: '转人工率',
    family: INSIGHT_METRIC_FAMILY,
    version: INSIGHT_METRIC_VERSION,
    numerator: '窗口内转人工的会话数',
    denominator: '窗口内创建或转人工的 SUPPORT/AI 会话数',
    exclusions: '非 SUPPORT/AI 会话不入分母',
    betterWhen: 'down',
    consumers: ['/ai-ops', '/ai-ops/insights'],
  },
  {
    key: 'modelError',
    label: '模型错误率',
    family: INSIGHT_METRIC_FAMILY,
    version: INSIGHT_METRIC_VERSION,
    numerator: '归因为 MODEL_ERROR 的反馈数',
    denominator: 'MODEL_ERROR + UNEXPECTED_TRANSFER 的反馈数',
    exclusions:
      'EXPECTED_TRANSFER、SERVICE_ERROR 不入分母；无失败归因的反馈不计入',
    betterWhen: 'down',
    consumers: ['/ai-ops', '/ai-ops/insights'],
  },
  {
    key: 'serviceError',
    label: '服务故障率',
    family: INSIGHT_METRIC_FAMILY,
    version: INSIGHT_METRIC_VERSION,
    numerator: '归因为 SERVICE_ERROR 的反馈数',
    denominator: '显式负反馈 ∪ SERVICE_ERROR（可行动反馈）',
    exclusions: '只有 implicit transferred 信号、没有显式负反馈的会话不入分母',
    betterWhen: 'down',
    consumers: ['/ai-ops', '/ai-ops/insights'],
  },
  {
    key: 'misTransfer',
    label: '误转率',
    family: INSIGHT_METRIC_FAMILY,
    version: INSIGHT_METRIC_VERSION,
    numerator: '人工确认的 UNEXPECTED_TRANSFER 反馈数',
    denominator:
      'EXPECTED_TRANSFER + UNEXPECTED_TRANSFER + SERVICE_ERROR 的反馈数',
    exclusions:
      'implicit transferred 只作信号展示，不入分子分母；未人工确认的疑似误转不计入',
    betterWhen: 'down',
    consumers: ['/ai-ops', '/ai-ops/insights'],
  },
];

export type CompareDirection = 'better' | 'worse' | 'flat' | 'insufficient';

export interface InsightMetricComparison {
  def: InsightMetricDef;
  current?: AiInsightsRate;
  previous?: AiInsightsRate;
  /** 本期率减对比期率（0~1 小数）；样本不足或缺失时为 null。 */
  delta: number | null;
  direction: CompareDirection | null;
}

/** 从 overview 取某个已登记指标的分母与分子。 */
export function rateOf(
  overview: AiInsightsOverview | null | undefined,
  key: InsightMetricKey,
): AiInsightsRate | undefined {
  if (!overview) return undefined;
  if (key === 'transfers') {
    const numerator = overview.transfers.numerator ?? overview.transfers.total;
    const denominator =
      overview.transfers.denominator ?? overview.conversations;
    return {
      numerator,
      denominator,
      rate: denominator ? numerator / denominator : 0,
    };
  }
  return overview.rates?.[key];
}

export function compareInsightMetric(
  def: InsightMetricDef,
  current: AiInsightsOverview | null | undefined,
  previous: AiInsightsOverview | null | undefined,
): InsightMetricComparison {
  const currentRate = rateOf(current, def.key);
  const previousRate = rateOf(previous, def.key);
  if (!currentRate || !previousRate) {
    return {
      def,
      current: currentRate,
      previous: previousRate,
      delta: null,
      direction: null,
    };
  }
  // 任一期分母不足 20：不下方向结论，避免把噪声当改善。
  if (
    currentRate.denominator < MIN_COMPARABLE_DENOMINATOR ||
    previousRate.denominator < MIN_COMPARABLE_DENOMINATOR
  ) {
    return {
      def,
      current: currentRate,
      previous: previousRate,
      delta: null,
      direction: 'insufficient',
    };
  }
  const delta = currentRate.rate - previousRate.rate;
  const EPSILON = 1e-9;
  let direction: CompareDirection = 'flat';
  if (Math.abs(delta) > EPSILON) {
    direction =
      (delta < 0 && def.betterWhen === 'down') ||
      (delta > 0 && def.betterWhen === 'up')
        ? 'better'
        : 'worse';
  }
  return {
    def,
    current: currentRate,
    previous: previousRate,
    delta,
    direction,
  };
}

export function compareAllInsightMetrics(
  current: AiInsightsOverview | null | undefined,
  previous: AiInsightsOverview | null | undefined,
): InsightMetricComparison[] {
  return INSIGHT_METRICS.map((def) =>
    compareInsightMetric(def, current, previous),
  );
}

/** 比率展示：分母为 0 时如实说没有样本，不显示 0.0%。 */
export function formatInsightRate(rate: AiInsightsRate | undefined): string {
  if (!rate) return '—';
  if (rate.denominator === 0) return '暂无样本';
  return `${(rate.rate * 100).toFixed(1)}%`;
}

export function formatInsightDelta(delta: number | null): string {
  if (delta === null) return '—';
  const points = delta * 100;
  const sign = points > 0 ? '+' : '';
  return `${sign}${points.toFixed(1)} 个百分点`;
}

export function directionLabel(direction: CompareDirection | null): string {
  switch (direction) {
    case 'better':
      return '变好';
    case 'worse':
      return '变坏';
    case 'flat':
      return '持平';
    case 'insufficient':
      return '样本不足';
    default:
      return '—';
  }
}
