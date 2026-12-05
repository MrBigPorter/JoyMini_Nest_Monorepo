import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  makeUseRequest,
  PageHeaderMock,
  repoUiMock,
} from '../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockGetList = vi.hoisted(() => vi.fn());
const mockGetFlowAudit = vi.hoisted(() => vi.fn());
const mockGetReleaseGateMode = vi.hoisted(() => vi.fn());
const mockSetReleaseGateMode = vi.hoisted(() => vi.fn());

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  adminOperationLogApi: {
    getList: (...args: unknown[]) => mockGetList(...args),
  },
  aiOpsApi: {
    getFlowAudit: (...args: unknown[]) => mockGetFlowAudit(...args),
  },
  aiQualityApi: {
    getReleaseGateMode: (...args: unknown[]) =>
      mockGetReleaseGateMode(...args),
    setReleaseGateMode: (...args: unknown[]) =>
      mockSetReleaseGateMode(...args),
  },
}));

vi.mock('@/components/scaffold/PageHeader', () => ({
  PageHeader: PageHeaderMock,
}));

vi.mock('@repo/ui', () => repoUiMock);

import AiGovernanceAuditPage from '@/app/(dashboard)/ai-ops/audit/page';

const older = {
  id: 'log-older',
  createdAt: '2026-12-05T09:00:00.000Z',
  adminId: 'admin-1',
  adminName: 'porter',
  module: 'ai-prompt',
  action: 'rollback',
  details: null,
  requestIp: null,
  source: 'operation-log' as const,
  actor: { id: 'admin-1', name: 'porter' },
  target: 'prompt-1',
  from: 3,
  to: 2,
  reason: 'rollback-to-previous-version',
};

const newer = {
  id: 'log-newer',
  createdAt: '2026-12-05T10:00:00.000Z',
  adminId: 'admin-2',
  adminName: 'ops',
  module: 'ai-eval',
  action: 'promote',
  details: null,
  requestIp: null,
  source: 'operation-log' as const,
  actor: { id: 'admin-2', name: 'ops' },
  target: 'run-1',
  from: null,
  to: 'BASELINE',
  reason: 'manual-promote',
};

const flowRow = {
  id: 'flow-1',
  conversationId: 'conv-1',
  flowType: 'WITHDRAWAL',
  action: 'SWITCH',
  actorId: 'admin-1',
  reason: 'manual',
  fromVersionId: 'def-1',
  toVersionId: 'def-2',
  threadId: null,
  checkpointId: null,
  createdAt: '2026-12-05T11:00:00.000Z',
  source: 'flow-binding' as const,
};

function wireRequests(options: {
  logs?: unknown;
  flow?: unknown;
  gate?: unknown;
  logsError?: Error;
  flowError?: Error;
  gateError?: Error;
  logsLoading?: boolean;
  flowLoading?: boolean;
  gateLoading?: boolean;
} = {}) {
  const logsResult = {
    ...makeUseRequest(options.logs ?? { list: [newer, older], total: 2 }, options.logsLoading ?? false),
    ...(options.logsError ? { error: options.logsError } : {}),
  };
  const flowResult = {
    ...makeUseRequest(options.flow ?? [flowRow], options.flowLoading ?? false),
    ...(options.flowError ? { error: options.flowError } : {}),
  };
  const gateResult = {
    ...makeUseRequest(
      options.gate ?? { mode: 'advisory', source: 'db', raw: 'advisory' },
      options.gateLoading ?? false,
    ),
    ...(options.gateError ? { error: options.gateError } : {}),
  };

  const results = [logsResult, flowResult, gateResult, gateResult];
  let index = 0;
  mockUseRequest.mockImplementation(
    (service: unknown, requestOptions?: { manual?: boolean }) => {
      const result = results[index % results.length];
      index += 1;
      const run =
        typeof service === 'function'
          ? vi.fn((arg?: unknown) => (service as (a?: unknown) => unknown)(arg))
          : result.run;
      if (typeof service === 'function' && !requestOptions?.manual) {
        void (service as () => unknown)();
      }
      return { ...result, run };
    },
  );
}

describe('AiGovernanceAuditPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetList.mockResolvedValue({ list: [newer, older], total: 2 });
    mockGetFlowAudit.mockResolvedValue([flowRow]);
    mockGetReleaseGateMode.mockResolvedValue({
      mode: 'advisory',
      source: 'db',
      raw: 'advisory',
    });
    mockSetReleaseGateMode.mockResolvedValue({
      mode: 'enforce',
      previousMode: 'advisory',
    });
    wireRequests();
  });

  it('治理操作按接口返回的时间倒序渲染，并展示归一化字段', () => {
    render(<AiGovernanceAuditPage />);

    expect(screen.getByText('治理审计')).toBeTruthy();
    expect(mockGetList).toHaveBeenCalledWith(
      expect.objectContaining({
        module: [
          'ai-ops-clusters',
          'ai-ops-alerts',
          'ai-eval',
          'ai-prompt',
        ],
        page: 1,
        pageSize: 20,
      }),
    );

    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    // 第一行是较新的 promote，第二行是较早的 rollback：不重排。
    expect(rows[0].textContent).toContain('ops');
    expect(rows[0].textContent).toContain('晋升基线');
    expect(rows[1].textContent).toContain('porter');
    expect(rows[1].textContent).toContain('回滚提示词');
    expect(rows[1].textContent).toContain('3 → 2');
  });

  it('空态：没有记录时给出明确提示', () => {
    wireRequests({ logs: { list: [], total: 0 } });
    render(<AiGovernanceAuditPage />);

    expect(screen.getByText('暂无审计记录')).toBeTruthy();
  });

  it('错误态：展示可重试的错误横幅', () => {
    wireRequests({ logsError: new Error('boom') });
    render(<AiGovernanceAuditPage />);

    expect(screen.getByText('治理审计加载失败，请重试')).toBeTruthy();
    expect(screen.getByText('重试')).toBeTruthy();
  });

  it('切到流程绑定来源后展示 flow 审计，不与操作日志混排', () => {
    render(<AiGovernanceAuditPage />);

    fireEvent.click(screen.getByText(/流程绑定（1）/));

    expect(screen.getByText('conv-1')).toBeTruthy();
    expect(screen.getByText('切换')).toBeTruthy();
    expect(screen.getByText('def-1 → def-2')).toBeTruthy();
    // 治理操作的行不再展示。
    expect(screen.queryByText('晋升基线')).toBeNull();
  });

  it('展示应用开关与部署开关两个值，切换后调用写接口', () => {
    render(<AiGovernanceAuditPage />);

    expect(screen.getAllByText('advisory').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('应用开关（DB）')).toBeTruthy();
    expect(screen.getByText('部署开关（发布时生效值）')).toBeTruthy();

    fireEvent.click(screen.getByText('切到 enforce'));
    expect(mockSetReleaseGateMode).toHaveBeenCalledWith('enforce');
  });
});
