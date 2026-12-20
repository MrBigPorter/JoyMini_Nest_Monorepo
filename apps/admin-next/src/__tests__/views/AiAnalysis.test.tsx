import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  makeUseRequest,
  PageHeaderMock,
  repoUiMock,
} from '../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  aiOpsApi: {
    getAnalysisRuns: vi.fn(),
    getAnalysisMetrics: vi.fn(),
    getAnalysisEvents: vi.fn(),
    getAnalysisClusters: vi.fn(),
    getAnalysisAlerts: vi.fn(),
    updateAnalysisCluster: vi.fn(),
    createClusterRegression: vi.fn(),
    ackAnalysisAlert: vi.fn(),
    runAnalysis: vi.fn(),
  },
}));

vi.mock('@/store/useAuthStore', () => ({
  useAuthStore: (selector: (state: unknown) => unknown) =>
    selector({ userInfo: { id: 'admin-1', role: 'ADMIN' } }),
}));

vi.mock('@/components/scaffold/PageHeader', () => ({
  PageHeader: PageHeaderMock,
}));

vi.mock('@repo/ui', () => repoUiMock);

import { aiOpsApi } from '@/api';
import AiAnalysisPage from '@/app/(dashboard)/ai-ops/analysis/page';

const runs = [
  {
    id: 'run-1',
    windowStart: '2026-12-05T00:00:00.000Z',
    trafficScope: 'business',
    status: 'COMPLETED',
    createdEvents: 3,
    startedAt: '2026-12-05T00:00:00.000Z',
    finishedAt: '2026-12-05T00:00:12.000Z',
    error: null,
  },
];

const metrics = {
  windowStart: '2026-12-05T00:00:00.000Z',
  trafficScope: 'business',
  metrics: [
    {
      id: 'm-1',
      metric: 'problem_rate',
      trafficScope: 'business',
      dimension: 'ALL',
      dimensionValue: '',
      value: 0,
      numerator: 0,
      denominator: 0,
      sampleSize: 0,
    },
  ],
  excluded: null,
};

const events = {
  windowStart: '2026-12-05T00:00:00.000Z',
  trafficScope: 'business',
  total: 1,
  list: [
    {
      id: 'ev-1',
      occurredAt: '2026-12-05T01:00:00.000Z',
      windowStart: '2026-12-05T00:00:00.000Z',
      type: 'SERVICE_ERROR',
      severity: 3,
      confidence: 0.95,
      source: 'feedback',
      conversationId: 'conv-1',
      trafficScope: 'business',
      intent: 'order',
      status: 'NEW',
    },
  ],
};

const clusters = {
  trafficScope: 'business',
  total: 1,
  list: [
    {
      id: 'cl-1',
      trafficScope: 'business',
      signature: 'sig-1',
      representativeText: '订单查询失败',
      count: 2,
      severity: 2,
      intent: 'order',
      suggestedCause: 'SERVICE_ERROR',
      fixType: null,
      status: 'NEW',
      ownerAdminId: null,
      firstSeenAt: '2026-12-05T01:00:00.000Z',
      lastSeenAt: '2026-12-05T01:00:00.000Z',
    },
  ],
};

const alerts = {
  total: 1,
  list: [
    {
      id: 'al-1',
      windowStart: '2026-12-05T00:00:00.000Z',
      metric: 'problem_rate',
      dimension: 'ALL',
      dimensionValue: '',
      value: 0.5,
      baseline: 0.1,
      sampleSize: 10,
      severity: 'HIGH',
      message: '问题率明显高于基线',
      status: 'NEW',
      createdAt: '2026-12-05T02:00:00.000Z',
    },
  ],
};

function wire() {
  const results = [
    makeUseRequest(runs, false),
    makeUseRequest(metrics, false),
    makeUseRequest(events, false),
    makeUseRequest(clusters, false),
    makeUseRequest(alerts, false),
  ];
  let index = 0;
  mockUseRequest.mockImplementation(() => {
    const result = results[index % results.length];
    index += 1;
    return result;
  });
}

describe('AiAnalysisPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wire();
  });

  it('严重度与事件状态使用中文，不直印原始枚举', () => {
    render(<AiAnalysisPage />);

    // 事件 severity=3 → 高；cluster severity=2 → 中；告警 HIGH → 高。
    expect(screen.getAllByText('高').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('中').length).toBeGreaterThanOrEqual(1);
    // 事件状态 NEW → 待处理；问题簇状态下拉同样显示中文。
    expect(screen.getAllByText('待处理').length).toBeGreaterThanOrEqual(2);

    for (const raw of ['NEW', 'HIGH', 'MEDIUM', 'Loading...']) {
      expect(screen.queryByText(raw)).toBeNull();
    }
  });

  it('分母为 0 的指标显示「暂无样本」，不显示 0.0%', () => {
    render(<AiAnalysisPage />);

    expect(screen.getByText('暂无样本')).toBeTruthy();
    expect(screen.queryByText('0.0%')).toBeNull();
  });

  it('默认流量范围为业务流量，查询与运行携带当前范围', async () => {
    render(<AiAnalysisPage />);

    const select = screen.getByLabelText('流量范围') as HTMLSelectElement;
    expect(select.value).toBe('business');
    expect(screen.getByText('业务流量', { selector: 'option' })).toBeTruthy();
    expect(screen.getByText('验收流量', { selector: 'option' })).toBeTruthy();
    expect(screen.getByText('全部流量', { selector: 'option' })).toBeTruthy();

    const calls = mockUseRequest.mock.calls.slice(-5);
    const [runsFn, runsOpts] = calls[0];
    const [metricsFn, metricsOpts] = calls[1];
    const [eventsFn, eventsOpts] = calls[2];
    const [clustersFn, clustersOpts] = calls[3];
    const [, alertsOpts] = calls[4];
    expect(runsFn()).toBeUndefined();
    metricsFn();
    eventsFn();
    clustersFn();
    expect(aiOpsApi.getAnalysisRuns).toHaveBeenCalledWith(20, 'business');
    expect(aiOpsApi.getAnalysisMetrics).toHaveBeenCalledWith(
      expect.any(String),
      'business',
    );
    expect(aiOpsApi.getAnalysisEvents).toHaveBeenCalledWith(
      expect.objectContaining({ pageSize: 50, trafficScope: 'business' }),
    );
    expect(aiOpsApi.getAnalysisClusters).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, trafficScope: 'business' }),
    );
    expect(runsOpts.refreshDeps).toEqual(['business']);
    expect(metricsOpts.refreshDeps).toEqual([expect.any(String), 'business']);
    expect(eventsOpts.refreshDeps).toEqual([expect.any(String), 'business']);
    expect(clustersOpts.refreshDeps).toEqual(['business']);
    expect(alertsOpts.ready).toBe(true);

    vi.mocked(aiOpsApi.runAnalysis).mockResolvedValue({
      createdEvents: 1,
      windowStart: '2026-12-05T00:00:00.000Z',
      trafficScope: 'business',
    } as any);
    fireEvent.click(screen.getByRole('button', { name: '运行分析' }));
    await waitFor(() => {
      expect(aiOpsApi.runAnalysis).toHaveBeenCalledWith(
        expect.any(String),
        'business',
      );
    });
  });

  it('切换到验收流量后按验收范围刷新，隐藏告警区并提示仅业务流量有告警', async () => {
    render(<AiAnalysisPage />);

    fireEvent.change(screen.getByLabelText('流量范围'), {
      target: { value: 'acceptance' },
    });

    await waitFor(() => {
      expect(screen.getByText('告警仅基于业务流量')).toBeTruthy();
    });
    expect(screen.queryByText(/待确认告警/)).toBeNull();
    expect(screen.queryByText('问题率明显高于基线')).toBeNull();

    const calls = mockUseRequest.mock.calls.slice(-5);
    calls[0][0]();
    calls[1][0]();
    calls[2][0]();
    calls[3][0]();
    expect(aiOpsApi.getAnalysisRuns).toHaveBeenLastCalledWith(
      20,
      'acceptance',
    );
    expect(aiOpsApi.getAnalysisMetrics).toHaveBeenLastCalledWith(
      expect.any(String),
      'acceptance',
    );
    expect(aiOpsApi.getAnalysisEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ pageSize: 50, trafficScope: 'acceptance' }),
    );
    expect(aiOpsApi.getAnalysisClusters).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, trafficScope: 'acceptance' }),
    );
    expect(calls[0][1].refreshDeps).toEqual(['acceptance']);
    expect(calls[4][1].ready).toBe(false);

    vi.mocked(aiOpsApi.runAnalysis).mockResolvedValue({
      createdEvents: 2,
      windowStart: '2026-12-05T00:00:00.000Z',
      trafficScope: 'acceptance',
    } as any);
    fireEvent.click(screen.getByRole('button', { name: '运行分析' }));
    await waitFor(() => {
      expect(aiOpsApi.runAnalysis).toHaveBeenCalledWith(
        expect.any(String),
        'acceptance',
      );
    });
  });
});
