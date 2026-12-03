import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AiEvalReportTrendPoint } from '@/type/types';

const mockUseRequest = vi.hoisted(() => vi.fn());

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  aiOpsApi: { getEvalReportTrend: vi.fn() },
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
    LineChart: ({
      children,
    }: React.PropsWithChildren<{ data?: unknown }>) => (
      <div data-testid="line-chart">{children}</div>
    ),
    CartesianGrid: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
    Line: () => null,
  };
});

import {
  EvalTrendChart,
  buildEvalChartData,
} from '@/components/ai-ops/trends/EvalTrendChart';

function evalPoint(
  overrides: Partial<AiEvalReportTrendPoint> = {},
): AiEvalReportTrendPoint {
  return {
    runId: 'run-1',
    generatedAt: '2026-12-01T10:00:00.000Z',
    datasetVersion: '2026-12-01.1',
    mode: 'enforce',
    schema: 'v1',
    gatePassed: true,
    conversationCount: 30,
    aggregates: {
      answered: { pass: 24, fail: 6, unknown: 0, rate: 0.8 },
    },
    comparable: true,
    incomparableReasons: [],
    ...overrides,
  };
}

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

describe('EvalTrendChart', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseRequest.mockReturnValue(
      makeRequest([
        evalPoint(),
        evalPoint({
          runId: 'run-2',
          generatedAt: '2026-12-02T10:00:00.000Z',
          datasetVersion: '2026-12-02.1',
          gatePassed: null,
          comparable: false,
          incomparableReasons: ['数据集版本不同'],
        }),
      ]),
    );
  });

  it('不可比的点在图上断线（值为 null）', () => {
    const rows = buildEvalChartData(
      [
        evalPoint(),
        evalPoint({
          runId: 'run-2',
          comparable: false,
          incomparableReasons: ['数据集版本不同'],
        }),
      ],
      'answered',
    );

    expect(rows[0].value).toBe(0.8);
    expect(rows[1].value).toBeNull();
  });

  it('门禁缺失显示「门禁数据缺失」并给出不可比原因', () => {
    render(<EvalTrendChart />);

    expect(screen.getByText('评测趋势')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '7d' })).toBeInTheDocument();
    expect(screen.getByText('门禁数据缺失')).toBeInTheDocument();
    expect(screen.getByText(/不可比：数据集版本不同/)).toBeInTheDocument();
  });

  it('没有报告时给出空态', () => {
    mockUseRequest.mockReturnValue(makeRequest([]));
    render(<EvalTrendChart />);
    expect(
      screen.getByText('窗口内还没有可用的评测报告'),
    ).toBeInTheDocument();
  });

  it('样本不足的运行标注出来', () => {
    mockUseRequest.mockReturnValue(
      makeRequest([
        evalPoint({
          conversationCount: 5,
          aggregates: {
            answered: { pass: 4, fail: 1, unknown: 0, rate: 0.8 },
          },
        }),
      ]),
    );
    render(<EvalTrendChart />);
    expect(screen.getByText('样本不足')).toBeInTheDocument();
  });
});
