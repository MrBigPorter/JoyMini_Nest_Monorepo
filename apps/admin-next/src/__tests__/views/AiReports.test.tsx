import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  makeUseRequest,
  PageHeaderMock,
  repoUiMock,
} from '../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockCanRead = vi.hoisted(() => vi.fn(() => true));

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  aiOpsApi: { getEvalReports: vi.fn() },
}));

vi.mock('@/lib/ai-ops-permissions', () => ({
  useAiOpsRole: () => 'ADMIN',
  canReadEvalReports: () => mockCanRead(),
}));

vi.mock('@/components/scaffold/PageHeader', () => ({
  PageHeader: PageHeaderMock,
}));

vi.mock('@/components/ai-ops/trends/EvalTrendChart', () => ({
  EvalTrendChart: () => <div data-testid="eval-trend">评测趋势占位</div>,
}));

vi.mock('@/components/ai-ops/trends/OpsTrendSection', () => ({
  OpsTrendSection: () => <div data-testid="ops-trend">运营趋势占位</div>,
}));

vi.mock('@/components/ai-ops/ReleaseGatePanel', () => ({
  ReleaseGatePanel: () => <div data-testid="release-gate">门禁占位</div>,
}));

vi.mock('@repo/ui', () => repoUiMock);

import AiReportsPage from '@/app/(dashboard)/ai-ops/reports/page';

const report = {
  file: 'conv-1.json',
  runId: 'conv-1',
  datasetVersion: '2026-11-22.1',
  generatedAt: '2026-11-21T10:00:00.000Z',
  mode: 'advisory',
  gatePassed: false,
  schema: 'v1' as const,
  judgeVersion: 'judge-v1',
  conversationCount: 30,
  drillCount: 2,
  aggregates: {
    language_match: { pass: 29, fail: 1, unknown: 0, rate: 0.967 },
  },
  gates: [
    {
      key: 'language_match',
      label: '语言一致',
      ok: false,
      detail: 'pass=29, fail=1, unknown=0, rate=96.7%',
    },
  ],
  fairness: [],
};

describe('AiReportsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCanRead.mockReturnValue(true);
  });

  it('展示门禁 FAIL、指标与历史报告', () => {
    mockUseRequest.mockReturnValue(makeUseRequest([report]));
    render(<AiReportsPage />);

    expect(screen.getByText('评测与运营')).toBeInTheDocument();
    expect(screen.getByText(/门禁 FAIL/)).toBeInTheDocument();
    expect(screen.getAllByText('语言一致').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/96.7%/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('conv-1').length).toBeGreaterThan(0);
  });

  it('旧报告没有 gates 时给出提示', () => {
    mockUseRequest.mockReturnValue(makeUseRequest([{ ...report, gates: [] }]));
    render(<AiReportsPage />);
    expect(
      screen.getByText('该报告未包含门禁数据（旧格式）。'),
    ).toBeInTheDocument();
  });

  it('gatePassed 缺失显示「门禁数据缺失」，不显示 FAIL', () => {
    mockUseRequest.mockReturnValue(
      makeUseRequest([{ ...report, gatePassed: null, gates: [] }]),
    );
    render(<AiReportsPage />);

    expect(screen.getByText(/门禁数据缺失/)).toBeInTheDocument();
    expect(screen.queryByText(/门禁 FAIL/)).not.toBeInTheDocument();
    expect(screen.getAllByText('缺失').length).toBeGreaterThan(0);
  });

  it('发布门禁只在评测 tab 展示', () => {
    mockUseRequest.mockReturnValue(makeUseRequest([report]));
    render(<AiReportsPage />);

    expect(screen.getByTestId('release-gate')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '运营' }));
    expect(screen.queryByTestId('release-gate')).not.toBeInTheDocument();
  });

  it('默认展示评测 tab，切到运营 tab 展示运营趋势', () => {
    mockUseRequest.mockReturnValue(makeUseRequest([report]));
    render(<AiReportsPage />);

    expect(screen.getByTestId('eval-trend')).toBeInTheDocument();
    expect(screen.queryByTestId('ops-trend')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '运营' }));

    expect(screen.getByTestId('ops-trend')).toBeInTheDocument();
    expect(screen.queryByTestId('eval-trend')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '运营' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('无权限时显示提示', () => {
    mockCanRead.mockReturnValue(false);
    mockUseRequest.mockReturnValue(makeUseRequest([report]));
    render(<AiReportsPage />);
    expect(screen.getByText(/无权查看评测报告/)).toBeInTheDocument();
  });
});
