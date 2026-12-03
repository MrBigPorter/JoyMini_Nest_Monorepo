import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { AiOpsSeries } from '@/type/types';

const mockUseRequest = vi.hoisted(() => vi.fn());

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  aiOpsApi: { getOpsTrends: vi.fn() },
}));

vi.mock('@/components/ai-ops/AiErrorBanner', () => ({
  AiErrorBanner: () => null,
}));

vi.mock('recharts', () => {
  const Container = ({ children }: React.PropsWithChildren) => (
    <div>{children}</div>
  );
  return {
    ResponsiveContainer: Container,
    AreaChart: ({
      children,
    }: React.PropsWithChildren<{ data?: unknown }>) => (
      <div data-testid="area-chart">{children}</div>
    ),
    LineChart: ({
      children,
    }: React.PropsWithChildren<{ data?: unknown }>) => (
      <div data-testid="line-chart">{children}</div>
    ),
    BarChart: ({
      children,
    }: React.PropsWithChildren<{ data?: unknown }>) => (
      <div data-testid="bar-chart">{children}</div>
    ),
    CartesianGrid: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
    Area: () => null,
    Line: () => null,
    Bar: () => null,
  };
});

import {
  OpsTrendSection,
  buildChartRows,
  formatMetricValue,
  isLowSample,
  snapshotGapDays,
} from '@/components/ai-ops/trends/OpsTrendSection';

function point(date: string, value: number | null, sampleSize = 30) {
  return { date, value, numerator: value ?? 0, denominator: 30, sampleSize };
}

function series(
  key: string,
  label: string,
  unit: AiOpsSeries['unit'],
  points: AiOpsSeries['points'],
  dimension: AiOpsSeries['dimension'] = 'ALL',
): AiOpsSeries {
  return { key, label, unit, dimension, points };
}

const data = {
  days: 30,
  timezone: 'UTC' as const,
  generatedAt: '2026-12-03T00:00:00.000Z',
  daysWithData: 2,
  series: [
    series('session_volume', '会话量', 'count', [
      point('2026-12-01', 10),
      point('2026-12-02', 12),
    ]),
    series('handoff_rate', '转人工率', 'ratio', [
      point('2026-12-01', 0.2, 5),
      point('2026-12-02', null, 0),
    ]),
    series(
      'intent_order',
      '意图：order',
      'ratio',
      [point('2026-12-02', 0.6, 30)],
      'intent',
    ),
  ],
};

function makeRequest(value: unknown) {
  return {
    data: value,
    loading: false,
    error: undefined,
    refresh: vi.fn(),
    run: vi.fn(),
    runAsync: vi.fn(),
    mutate: vi.fn(),
    cancel: vi.fn(),
    params: [],
  };
}

describe('OpsTrendSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseRequest.mockReturnValue(makeRequest(data));
  });

  it('渲染 UTC 标注与图表容器', () => {
    render(<OpsTrendSection />);

    expect(screen.getByText('运营趋势')).toBeInTheDocument();
    expect(screen.getByText(/UTC · 今日不计入趋势/)).toBeInTheDocument();
    expect(screen.getAllByTestId('area-chart').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('line-chart').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('bar-chart').length).toBeGreaterThan(0);
  });

  it('切换范围后按新天数重新请求', () => {
    render(<OpsTrendSection />);

    fireEvent.click(screen.getByRole('button', { name: '14d' }));

    const lastCall = mockUseRequest.mock.calls.at(-1);
    expect(lastCall?.[1]).toMatchObject({ refreshDeps: [14] });
    expect(screen.getByRole('button', { name: '14d' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('缺失日补 null，null 不变成 0', () => {
    const rows = buildChartRows([
      series('session_volume', '会话量', 'count', [
        point('2026-12-01', 10),
        point('2026-12-03', 12),
      ]),
    ]);

    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatchObject({ date: '2026-12-02', session_volume: null });
    expect(rows[1].session_volume).not.toBe(0);
  });

  it('分母为 0 的点保留 null', () => {
    const rows = buildChartRows([
      series('handoff_rate', '转人工率', 'ratio', [
        point('2026-12-01', null, 0),
      ]),
    ]);

    expect(rows[0].handoff_rate).toBeNull();
  });

  it('无快照和不足两天分别给出空态', () => {
    mockUseRequest.mockReturnValue(
      makeRequest({ ...data, daysWithData: 0, series: [] }),
    );
    const { unmount } = render(<OpsTrendSection />);
    expect(screen.getByText('还没有运营快照')).toBeInTheDocument();
    unmount();

    mockUseRequest.mockReturnValue(makeRequest({ ...data, daysWithData: 1 }));
    render(<OpsTrendSection />);
    expect(
      screen.getByText(/只有 1 天快照，趋势需要至少 2 天/),
    ).toBeInTheDocument();
  });

  it('样本不足时给出标注', () => {
    render(<OpsTrendSection />);
    expect(screen.getByText(/部分点样本不足/)).toBeInTheDocument();
  });

  it('值与样本阈值口径', () => {
    expect(formatMetricValue('ratio', 0.256)).toBe('25.6%');
    expect(formatMetricValue('ms', 1234.6)).toBe('1235 ms');
    expect(formatMetricValue('second', 300)).toBe('300 s');
    expect(formatMetricValue('count', null)).toBe('—');
    expect(isLowSample('ratio', 19)).toBe(true);
    expect(isLowSample('ratio', 20)).toBe(false);
    expect(isLowSample('ms', 29)).toBe(true);
  });

  it('快照缺口按 UTC 日计算', () => {
    const now = new Date('2026-12-03T05:00:00.000Z');
    expect(snapshotGapDays('2026-12-02', now)).toBe(1);
    expect(snapshotGapDays('2026-11-30', now)).toBe(3);
  });
});
