import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import {
  makeUseRequest,
  PageHeaderMock,
  repoUiMock,
} from '../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockGetList = vi.hoisted(() => vi.fn());
const mockGetFacets = vi.hoisted(() => vi.fn());
const mockGetFlowAudit = vi.hoisted(() => vi.fn());

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
  useDebounce: (value: unknown) => value,
}));

vi.mock('@/api', () => ({
  adminOperationLogApi: {
    getList: (...args: unknown[]) => mockGetList(...args),
    getFacets: (...args: unknown[]) => mockGetFacets(...args),
  },
  aiOpsApi: {
    getFlowAudit: (...args: unknown[]) => mockGetFlowAudit(...args),
  },
}));

vi.mock('@/components/scaffold/PageHeader', () => ({
  PageHeader: PageHeaderMock,
}));

vi.mock('@/components/scaffold/Pagination', () => ({
  Pagination: ({
    current,
    total,
  }: {
    current: number;
    pageSize: number;
    total: number;
  }) => (
    <div data-testid="pagination">
      第 {current} 页 · 共 {total} 条
    </div>
  ),
}));

vi.mock('@repo/ui', () => repoUiMock);

import AiGovernanceAuditPage from '@/app/(dashboard)/ai-ops/audit/page';

const facets = {
  from: '2026-11-29T00:00:00.000Z',
  to: '2026-12-06T00:00:00.000Z',
  days: 7,
  modules: [
    { value: 'ai-eval', count: 5 },
    { value: 'ai-prompt', count: 3 },
    { value: 'ai-unknown-x', count: 1 },
  ],
  actions: [
    { value: 'promote', count: 4 },
    { value: 'rollback', count: 3 },
    { value: 'cancel', count: 1 },
  ],
  pairs: [
    { module: 'ai-eval', action: 'promote', count: 4 },
    { module: 'ai-eval', action: 'cancel', count: 1 },
    { module: 'ai-prompt', action: 'rollback', count: 3 },
    { module: 'ai-unknown-x', action: 'rollback', count: 1 },
  ],
};

const older = {
  id: 'log-older',
  createdAt: '2026-12-05T09:00:00.000Z',
  adminId: 'admin-1',
  adminName: 'porter',
  module: 'ai-prompt',
  action: 'rollback',
  details: null,
  requestIp: null,
  requestId: 'req-1',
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
  requestId: 'req-2',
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

function wireRequests(
  options: {
    logs?: unknown;
    facets?: unknown;
    flow?: unknown;
    logsError?: Error;
    flowError?: Error;
    logsLoading?: boolean;
    flowLoading?: boolean;
  } = {},
) {
  const facetsResult = makeUseRequest(options.facets ?? facets, false);
  const logsResult = {
    ...makeUseRequest(
      options.logs ?? { list: [newer, older], total: 2 },
      options.logsLoading ?? false,
    ),
    ...(options.logsError ? { error: options.logsError } : {}),
  };
  const flowResult = {
    ...makeUseRequest(options.flow ?? [flowRow], options.flowLoading ?? false),
    ...(options.flowError ? { error: options.flowError } : {}),
  };

  const results = [facetsResult, logsResult, flowResult];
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
    mockGetFacets.mockResolvedValue(facets);
    mockGetFlowAudit.mockResolvedValue([flowRow]);
    wireRequests();
  });

  it('治理操作按接口返回的时间倒序渲染，并展示归一化字段', () => {
    render(<AiGovernanceAuditPage />);

    expect(screen.getByText('治理审计')).toBeTruthy();
    expect(mockGetFacets).toHaveBeenCalled();
    // 未选模块时不带 module 白名单，展示全部治理审计。
    expect(mockGetList).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 20 }),
    );
    expect(mockGetList.mock.calls[0][0]).not.toHaveProperty('module');

    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    // 第一行是较新的 promote，第二行是较早的 rollback：不重排。
    expect(rows[0].textContent).toContain('ops');
    expect(rows[0].textContent).toContain('设为基线');
    expect(rows[0].textContent).toContain('— → BASELINE');
    expect(rows[1].textContent).toContain('porter');
    expect(rows[1].textContent).toContain('回滚');
    expect(rows[1].textContent).toContain('v3 → v2');
    expect(screen.getByText('共 2 条（当前筛选）')).toBeTruthy();
  });

  it('空态：没有记录时给出明确提示', () => {
    wireRequests({ logs: { list: [], total: 0 } });
    render(<AiGovernanceAuditPage />);

    expect(screen.getByText('还没有审计记录')).toBeTruthy();
  });

  it('有筛选的空态给出清除筛选入口', () => {
    wireRequests({ logs: { list: [], total: 0 } });
    render(<AiGovernanceAuditPage />);

    fireEvent.click(screen.getByRole('button', { name: /^评测/ }));
    expect(screen.getByText('没有符合筛选条件的记录')).toBeTruthy();
    expect(screen.getAllByText('清除筛选').length).toBeGreaterThan(0);
  });

  it('错误态：展示可重试的错误横幅', () => {
    wireRequests({ logsError: new Error('boom') });
    render(<AiGovernanceAuditPage />);

    expect(screen.getByText('治理审计加载失败，请重试')).toBeTruthy();
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
  });

  it('模块 chip 显示 7 天计数，零计数的已知模块收进更多模块', () => {
    render(<AiGovernanceAuditPage />);

    // 有计数的模块与分面里的未知模块常驻展示。
    expect(screen.getByRole('button', { name: /评测（5）/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /ai-unknown-x/ })).toBeTruthy();
    // 零计数已知模块默认折叠。
    expect(screen.queryByRole('button', { name: /知识库/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /更多模块（/ }));
    expect(screen.getByRole('button', { name: /知识库/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /意图示例/ })).toBeTruthy();
  });

  it('选中模块后 action 选项联动收窄', () => {
    render(<AiGovernanceAuditPage />);

    const actionSelect = screen.getByLabelText(/操作类型/) as HTMLSelectElement;
    // 未选模块时展示全部已知动作，但不含流程绑定专属动作。
    expect(within(actionSelect).getByText('清理')).toBeTruthy();
    const optionValues = Array.from(actionSelect.options).map(
      (option) => option.value,
    );
    expect(optionValues).not.toContain('SWITCH');
    expect(optionValues).not.toContain('BIND');

    fireEvent.click(screen.getByRole('button', { name: /^评测/ }));

    const narrowed = screen.getByLabelText(/操作类型/) as HTMLSelectElement;
    expect(within(narrowed).getByText('设为基线')).toBeTruthy();
    expect(within(narrowed).queryByText('清理')).toBeNull();
  });

  it('点击记录展开详情抽屉，展示 requestId 与原始字段', () => {
    render(<AiGovernanceAuditPage />);

    fireEvent.click(screen.getByText('ops').closest('button')!);

    expect(screen.getByRole('dialog', { name: '审计详情' })).toBeTruthy();
    expect(screen.getByText('请求 ID')).toBeTruthy();
    expect(screen.getByText('req-2')).toBeTruthy();
  });

  it('切到流程绑定来源后展示 flow 审计，不与操作日志混排', () => {
    render(<AiGovernanceAuditPage />);

    fireEvent.click(screen.getByRole('tab', { name: '流程绑定' }));

    expect(screen.getByText('conv-1')).toBeTruthy();
    expect(screen.getByText('切换')).toBeTruthy();
    expect(screen.getByText('版本 def-1 → def-2')).toBeTruthy();
    // 治理操作的行不再展示。
    expect(screen.queryByText('设为基线')).toBeNull();
  });
});
