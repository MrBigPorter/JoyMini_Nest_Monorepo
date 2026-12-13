import { describe, expect, it } from 'vitest';
import {
  compareAllInsightMetrics,
  compareInsightMetric,
  directionLabel,
  formatInsightDelta,
  formatInsightRate,
  INSIGHT_METRICS,
  rateOf,
} from '@/lib/ai-insights-metrics';
import type { AiInsightsOverview } from '@/type/types';

function overview(
  overrides: Partial<AiInsightsOverview> = {},
): AiInsightsOverview {
  return {
    range: { from: '', to: '', timezone: 'UTC' },
    conversations: 100,
    messages: { ai: 0, user: 0, human: 0 },
    feedback: {
      repeatedQuestion: 0,
      abandoned: 0,
      transferred: 0,
      byReviewStatus: [],
    },
    transfers: {
      total: 10,
      byReason: [],
      rate: 0.1,
      numerator: 10,
      denominator: 100,
    },
    rates: {
      modelError: { numerator: 5, denominator: 50, rate: 0.1 },
      serviceError: { numerator: 10, denominator: 50, rate: 0.2 },
      misTransfer: { numerator: 2, denominator: 40, rate: 0.05 },
    },
    usage: { totalTokens: 0, requests: 0 },
    notes: [],
    ...overrides,
  };
}

describe('线上指标登记表', () => {
  it('每个指标都有族、分子、分母、排除项、版本与展示位置', () => {
    for (const def of INSIGHT_METRICS) {
      expect(def.family).toBe('online-ops-v1');
      expect(def.version).toBe(1);
      expect(def.numerator).toBeTruthy();
      expect(def.denominator).toBeTruthy();
      expect(def.exclusions).toBeTruthy();
      expect(def.consumers.length).toBeGreaterThan(0);
    }
  });

  it('整体效果条与对比视图只消费已登记指标', () => {
    expect(INSIGHT_METRICS.map((def) => def.key).sort()).toEqual([
      'misTransfer',
      'modelError',
      'serviceError',
      'transfers',
    ]);
    for (const def of INSIGHT_METRICS) {
      expect(def.consumers).toContain('/ai-ops');
      expect(def.consumers).toContain('/ai-ops/insights');
    }
  });
});

describe('compareInsightMetric', () => {
  const transfers = INSIGHT_METRICS.find((m) => m.key === 'transfers')!;

  it('差值 = 本期 − 对比期，方向按「下降为好」', () => {
    const current = overview({
      transfers: {
        total: 10,
        byReason: [],
        rate: 0.1,
        numerator: 10,
        denominator: 100,
      },
    });
    const previous = overview({
      transfers: {
        total: 20,
        byReason: [],
        rate: 0.2,
        numerator: 20,
        denominator: 100,
      },
    });

    const result = compareInsightMetric(transfers, current, previous);
    expect(result.delta).toBeCloseTo(-0.1);
    expect(result.direction).toBe('better');
    expect(directionLabel(result.direction)).toBe('变好');
  });

  it('任一期分母小于 20 时判样本不足，不给差值', () => {
    const current = overview({
      transfers: {
        total: 3,
        byReason: [],
        rate: 0.3,
        numerator: 3,
        denominator: 10,
      },
    });
    const previous = overview();

    const result = compareInsightMetric(transfers, current, previous);
    expect(result.direction).toBe('insufficient');
    expect(result.delta).toBeNull();
    expect(directionLabel(result.direction)).toBe('样本不足');
  });

  it('分母正好 20 时允许下结论（边界包含 20）', () => {
    const current = overview({
      transfers: {
        total: 4,
        byReason: [],
        rate: 0.2,
        numerator: 4,
        denominator: 20,
      },
    });
    const previous = overview({
      transfers: {
        total: 2,
        byReason: [],
        rate: 0.1,
        numerator: 2,
        denominator: 20,
      },
    });

    const result = compareInsightMetric(transfers, current, previous);
    expect(result.direction).toBe('worse');
  });

  it('rateOf 对 transfers 缺失分子分母时回退到总数与会话数', () => {
    const legacy = overview({
      transfers: { total: 3, byReason: [], rate: 0.03 },
    });
    expect(rateOf(legacy, 'transfers')).toEqual({
      numerator: 3,
      denominator: 100,
      rate: 0.03,
    });
  });

  it('两期一样时方向持平', () => {
    const result = compareInsightMetric(transfers, overview(), overview());
    expect(result.direction).toBe('flat');
    expect(formatInsightDelta(result.delta)).toBe('0.0 个百分点');
  });
});

describe('格式化', () => {
  it('分母为 0 时显示暂无样本，不显示 0.0%', () => {
    expect(formatInsightRate({ numerator: 0, denominator: 0, rate: 0 })).toBe(
      '暂无样本',
    );
  });

  it('分母非 0 时显示一位小数的百分比', () => {
    expect(
      formatInsightRate({ numerator: 1, denominator: 4, rate: 0.25 }),
    ).toBe('25.0%');
  });

  it('compareAllInsightMetrics 覆盖全部登记指标', () => {
    const rows = compareAllInsightMetrics(overview(), overview());
    expect(rows.map((row) => row.def.key)).toEqual(
      INSIGHT_METRICS.map((def) => def.key),
    );
  });
});
