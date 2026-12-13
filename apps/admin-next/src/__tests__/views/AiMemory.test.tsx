import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  makeUseRequest,
  PageHeaderMock,
  repoUiMock,
} from '../mocks/view-helpers';
import type {
  AiMemoryRow,
  AiMemoryStats,
  AiMemorySummaryRow,
  ClientUserListItem,
} from '@/type/types';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockGetUsers = vi.hoisted(() => vi.fn());
const mockGetMemoryUser = vi.hoisted(() => vi.fn());
const mockGetMemoryStats = vi.hoisted(() => vi.fn());
const mockDeleteMemory = vi.hoisted(() => vi.fn());
const mockRestoreMemory = vi.hoisted(() => vi.fn());
const mockDeleteUserMemories = vi.hoisted(() => vi.fn());
const mockGetMemoryKeyPreview = vi.hoisted(() => vi.fn());
const mockCanRead = vi.hoisted(() => vi.fn(() => true));
const mockCanDelete = vi.hoisted(() => vi.fn(() => true));
const mockRole = vi.hoisted(() => vi.fn(() => 'SUPER_ADMIN'));

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  clientUserApi: {
    getUsers: (...args: unknown[]) => mockGetUsers(...args),
  },
  aiOpsApi: {
    getMemoryUser: (...args: unknown[]) => mockGetMemoryUser(...args),
    getMemoryStats: (...args: unknown[]) => mockGetMemoryStats(...args),
    deleteMemory: (...args: unknown[]) => mockDeleteMemory(...args),
    restoreMemory: (...args: unknown[]) => mockRestoreMemory(...args),
    deleteUserMemories: (...args: unknown[]) => mockDeleteUserMemories(...args),
  },
  aiConfigApi: {
    getMemoryKeyPreview: (...args: unknown[]) =>
      mockGetMemoryKeyPreview(...args),
  },
}));

vi.mock('@/lib/ai-ops-permissions', () => ({
  useAiOpsRole: () => mockRole(),
  canReadMemory: () => mockCanRead(),
  canDeleteMemory: () => mockCanDelete(),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@/components/scaffold/PageHeader', () => ({
  PageHeader: PageHeaderMock,
}));

vi.mock('@repo/ui', () => repoUiMock);

import AiMemoryPage from '@/app/(dashboard)/ai-ops/memory/page';

const user: ClientUserListItem = {
  id: 'u1',
  nickname: '张三',
  phone: '13812341234',
  avatar: '',
  vipLevel: 0,
  kycStatus: 1,
  inviteCode: 'INV-001',
  createdAt: 0,
  lastLoginAt: 0,
  status: 1,
  wallet: { realBalance: '0', coinBalance: '0' },
};

function memory(overrides: Partial<AiMemoryRow> = {}): AiMemoryRow {
  return {
    id: 'm1',
    userId: 'u1',
    kind: 'preference',
    key: 'language',
    value: 'zh',
    confidence: 0.9,
    importance: 0.6,
    sourceConversationId: 'conv-1',
    sourceMessageId: null,
    version: 1,
    status: 'ACTIVE',
    expiresAt: '2027-01-01T00:00:00.000Z',
    lastUsedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function memoryPayload(
  memories: AiMemoryRow[] = [memory()],
  summaries: unknown[] = [
    {
      id: 's1',
      userId: 'u1',
      threadId: 'thread-1',
      conversationId: 'conv-1',
      summary: '用户咨询订单进度',
      coveredToSeqId: 10,
      tokenCount: 20,
      expiresAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
) {
  return {
    userId: 'u1',
    memories,
    summaries,
    // 搜索与记忆读取共用同一份 mock 返回值，便于测试聚焦页面行为。
    list: [user],
    total: 1,
    page: 1,
    pageSize: 10,
    totalPages: 1,
  };
}

function summary(
  overrides: Partial<AiMemorySummaryRow> = {},
): AiMemorySummaryRow {
  return {
    id: 's1',
    userId: 'u1',
    threadId: 'thread-1',
    conversationId: 'conv-1',
    summary: '用户咨询订单进度',
    coveredMessageCount: 10,
    coveredToSeqId: 8,
    tokenCount: 20,
    status: 'ACTIVE',
    lastErrorCode: null,
    coverageLag: 4,
    expiresAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function statsPayload(overrides: Partial<AiMemoryStats> = {}): AiMemoryStats {
  return {
    range: {
      from: '2026-12-02T00:00:00.000Z',
      to: '2026-12-09T00:00:00.000Z',
      days: 7,
    },
    total: 6,
    byAction: { ADD: 2, UPDATE: 3, DELETE: 1, 'NO-OP': 0 },
    corrections: 1,
    topKeys: [
      { key: 'city', count: 3 },
      { key: 'addressAs', count: 2 },
    ],
    ...overrides,
  };
}

/**
 * 页面有两个独立 useRequest：记忆详情与质量统计。
 * 按 options 是否带 ready 区分（只有统计请求带 ready）。
 */
function mockRequests(
  memoryReq: Record<string, unknown> = makeUseRequest(memoryPayload()),
  statsReq: Record<string, unknown> = makeUseRequest(statsPayload()),
) {
  mockUseRequest.mockImplementation(
    (_fn: unknown, opts?: Record<string, unknown>) =>
      opts && 'ready' in opts ? statsReq : memoryReq,
  );
}

/** 通过搜索流程选中用户（用户 ID 模式），替代已删除的高级直达入口。 */
async function openUser(id = 'u1') {
  fireEvent.change(screen.getByLabelText('搜索方式'), {
    target: { value: 'userId' },
  });
  fireEvent.change(screen.getByPlaceholderText('用户 ID'), {
    target: { value: id },
  });
  fireEvent.click(screen.getByRole('button', { name: '搜索用户' }));
  fireEvent.click(await screen.findByRole('button', { name: '查看记忆' }));
}

describe('AiMemoryPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCanRead.mockReturnValue(true);
    mockCanDelete.mockReturnValue(true);
    mockRole.mockReturnValue('SUPER_ADMIN');
    mockRequests(makeUseRequest(memoryPayload()));
    mockGetUsers.mockResolvedValue({
      list: [user],
      total: 1,
      page: 1,
      pageSize: 10,
      totalPages: 1,
    });
    mockDeleteMemory.mockReset();
    mockRestoreMemory.mockReset();
    mockDeleteUserMemories.mockReset();
    mockGetMemoryKeyPreview.mockReset();
    mockGetMemoryKeyPreview.mockResolvedValue({
      schema: [],
      policy: 'allow',
      prompt: '',
      source: 'default',
      version: 0,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('searches users by phone and shows a masked result with an action', async () => {
    render(<AiMemoryPage />);

    fireEvent.change(screen.getByPlaceholderText('手机号'), {
      target: { value: '13812341234' },
    });
    fireEvent.click(screen.getByRole('button', { name: '搜索用户' }));

    await waitFor(() => {
      expect(mockGetUsers).toHaveBeenCalledWith({
        page: 1,
        pageSize: 10,
        phone: '13812341234',
      });
    });

    expect(await screen.findByText('张三')).toBeTruthy();
    expect(screen.getByText('138****1234')).toBeTruthy();
    expect(
      screen.getAllByRole('button', { name: '查看记忆' }).length,
    ).toBeGreaterThan(0);
  });

  it('groups memories by business category and keeps the raw key visible', async () => {
    mockRequests(
      makeUseRequest(
        memoryPayload([
          memory({
            id: 'm1',
            kind: 'preference',
            key: 'language',
            value: 'zh',
          }),
          memory({
            id: 'm2',
            kind: 'preference',
            key: 'addressAs',
            value: '王先生',
          }),
          memory({ id: 'm3', kind: 'fact', key: 'city', value: '上海' }),
          memory({ id: 'm4', kind: 'legacy', key: 'unknown_key', value: 'x' }),
        ]),
      ),
    );

    render(<AiMemoryPage />);
    await openUser();

    expect(
      screen.getByRole('heading', { level: 3, name: /基本信息/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { level: 3, name: /偏好/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { level: 3, name: /业务事实/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { level: 3, name: /其他/ }),
    ).toBeTruthy();
    expect(screen.getByTitle('称呼（addressAs）')).toBeTruthy();
    expect(screen.getByTitle('语言偏好（language）')).toBeTruthy();
    expect(screen.getByTitle('所在城市（city）')).toBeTruthy();
    expect(screen.getByTitle('unknown_key（unknown_key）')).toBeTruthy();
    expect(screen.getByText(/软删除（需后台恢复）/)).toBeTruthy();
    // 已知值翻译后展示，原始值仍保留在技术信息里。
    expect(screen.getByText('中文')).toBeTruthy();
    expect(screen.getAllByText('技术信息').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/重要度 60%/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('版本 v1').length).toBeGreaterThan(0);
    expect(
      screen.getAllByRole('button', { name: '变更历史' }).length,
    ).toBeGreaterThan(0);
    // 选中后搜索结果收起，不再重复同一用户。
    expect(screen.queryByRole('button', { name: '查看记忆' })).toBeNull();
  });

  it('translates known memory values and keeps unknown ones raw', async () => {
    mockRequests(
      makeUseRequest(
        memoryPayload([
          memory({
            id: 'm1',
            kind: 'fact',
            key: 'kyc_verified',
            value: 'true',
          }),
          memory({
            id: 'm2',
            kind: 'fact',
            key: 'kyc_verified',
            value: 'false',
          }),
          memory({
            id: 'm3',
            kind: 'preference',
            key: 'language',
            value: 'en',
          }),
          memory({ id: 'm4', kind: 'fact', key: 'city', value: '宿务' }),
        ]),
      ),
    );

    render(<AiMemoryPage />);
    await openUser();

    expect(screen.getByText('已实名')).toBeTruthy();
    expect(screen.getByText('未实名')).toBeTruthy();
    expect(screen.getByText('英文')).toBeTruthy();
    expect(screen.getByText('宿务')).toBeTruthy();
  });

  it('标签优先使用生效 schema，并标出未登记与已停用', async () => {
    mockGetMemoryKeyPreview.mockResolvedValue({
      schema: [
        {
          kind: 'fact',
          key: 'city',
          label: '常驻地',
          description: '用户常驻地。',
          examples: [],
          core: true,
          enabled: true,
        },
        {
          kind: 'preference',
          key: 'addressAs',
          label: '称呼',
          description: '用户希望被如何称呼。',
          examples: [],
          core: true,
          enabled: false,
        },
      ],
      policy: 'drop',
      prompt: '',
      source: 'db',
      version: 2,
    });
    mockRequests(
      makeUseRequest(
        memoryPayload([
          memory({ id: 'm1', kind: 'fact', key: 'city', value: '上海' }),
          memory({
            id: 'm2',
            kind: 'preference',
            key: 'addressAs',
            value: '王先生',
          }),
          memory({ id: 'm3', kind: 'legacy', key: 'unknown_key', value: 'x' }),
        ]),
      ),
    );

    render(<AiMemoryPage />);
    await openUser();

    await waitFor(() =>
      expect(screen.getByTitle('常驻地（city）')).toBeTruthy(),
    );
    expect(screen.getByText('已停用')).toBeTruthy();
    expect(screen.getByText('未登记')).toBeTruthy();
  });

  it('空 schema（自由抽取）不显示未登记徽标', async () => {
    mockRequests(
      makeUseRequest(
        memoryPayload([
          memory({ id: 'm1', kind: 'legacy', key: 'unknown_key', value: 'x' }),
        ]),
      ),
    );

    render(<AiMemoryPage />);
    await openUser();

    expect(screen.getByTitle('unknown_key（unknown_key）')).toBeTruthy();
    expect(screen.queryByText('未登记')).toBeNull();
    expect(screen.queryByText('已停用')).toBeNull();
  });

  it('schema 预览失败时回退内置标签，不影响页面', async () => {
    mockGetMemoryKeyPreview.mockRejectedValue(new Error('preview down'));
    mockRequests(
      makeUseRequest(
        memoryPayload([memory({ kind: 'fact', key: 'city', value: '宿务' })]),
      ),
    );

    render(<AiMemoryPage />);
    await openUser();

    expect(screen.getByTitle('所在城市（city）')).toBeTruthy();
  });

  it('shows an API error instead of an empty-state message', async () => {
    mockRequests({
      ...makeUseRequest(null),
      error: { message: '读取记忆接口失败' },
    });

    render(<AiMemoryPage />);
    await openUser();

    expect(screen.getByText('读取记忆接口失败')).toBeTruthy();
    expect(screen.queryByText('该用户暂无长期记忆')).toBeNull();
  });

  it('shows an explicit empty state when the user has no memories', async () => {
    mockRequests(makeUseRequest(memoryPayload([], [])));

    render(<AiMemoryPage />);
    await openUser();

    expect(screen.getByText('该用户暂无长期记忆')).toBeTruthy();
    expect(screen.getByText('尚未生成')).toBeTruthy();
    // 空摘要时不展示游标定义。
    expect(screen.queryByText(/覆盖游标只前进/)).toBeNull();
  });

  it('hides every delete action when the role cannot delete memories', async () => {
    mockCanDelete.mockReturnValue(false);

    render(<AiMemoryPage />);
    await openUser();

    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除全部记忆' })).toBeNull();
    expect(screen.queryByText('危险操作')).toBeNull();
  });

  it('blocks the page for roles without memory read permission', () => {
    mockCanRead.mockReturnValue(false);

    render(<AiMemoryPage />);

    expect(screen.getByText(/无权查看客户记忆/)).toBeTruthy();
    expect(screen.queryByPlaceholderText('手机号')).toBeNull();
  });

  it('空搜索词不发请求并给出校验提示', () => {
    render(<AiMemoryPage />);

    fireEvent.click(screen.getByRole('button', { name: '搜索用户' }));

    expect(screen.getByText('请输入手机号或用户 ID')).toBeTruthy();
    expect(mockGetUsers).not.toHaveBeenCalled();
  });

  describe('近 7 天记忆质量卡片', () => {
    it('按近 7 天、Top 5 请求统计接口', async () => {
      mockRequests();
      mockGetMemoryStats.mockResolvedValue(statsPayload());

      render(<AiMemoryPage />);

      const statsCall = mockUseRequest.mock.calls.find(
        ([, opts]) => opts && 'ready' in (opts as object),
      );
      expect(statsCall).toBeTruthy();
      await (statsCall![0] as () => Promise<unknown>)();

      expect(mockGetMemoryStats).toHaveBeenCalledWith(
        { days: 7, topKeys: 5 },
        { showError: false },
      );
    });

    it('展示总数、动作计数、纠正数与 Top keys 标签', () => {
      mockRequests();

      render(<AiMemoryPage />);

      expect(screen.getByText('近 7 天记忆质量')).toBeTruthy();
      expect(screen.getByText('总数')).toBeTruthy();
      expect(screen.getByText('纠正生效')).toBeTruthy();
      // Top keys 用业务标签展示，数字来自聚合。
      expect(screen.getByText('所在城市')).toBeTruthy();
      expect(screen.getByText('称呼')).toBeTruthy();
    });

    it('空范围显示明确空态', () => {
      mockRequests(
        makeUseRequest(memoryPayload()),
        makeUseRequest(
          statsPayload({
            total: 0,
            byAction: { ADD: 0, UPDATE: 0, DELETE: 0, 'NO-OP': 0 },
            corrections: 0,
            topKeys: [],
          }),
        ),
      );

      render(<AiMemoryPage />);

      expect(screen.getByText('近 7 天暂无记忆事件')).toBeTruthy();
    });

    it('加载中不阻塞按用户查询', async () => {
      mockRequests(makeUseRequest(memoryPayload()), {
        ...makeUseRequest(null),
        loading: true,
      });

      render(<AiMemoryPage />);
      expect(screen.getByText('正在加载质量统计...')).toBeTruthy();

      await openUser();
      expect(await screen.findByText('张三')).toBeTruthy();
      expect(screen.getByTitle('语言偏好（language）')).toBeTruthy();
    });

    it('失败展示独立错误态，重试只刷新统计', async () => {
      const statsReq = {
        ...makeUseRequest(null),
        error: { message: 'stats 500' },
      };
      mockRequests(makeUseRequest(memoryPayload()), statsReq);

      render(<AiMemoryPage />);

      expect(
        screen.getByText('读取记忆质量统计失败，请稍后重试。'),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '重试' }));
      expect(statsReq.refresh).toHaveBeenCalledTimes(1);

      // 按用户查询不受影响。
      await openUser();
      expect(screen.getByTitle('语言偏好（language）')).toBeTruthy();
    });
  });

  it('用户 ID 搜索模式按 userId 参数查询', async () => {
    render(<AiMemoryPage />);

    fireEvent.change(screen.getByLabelText('搜索方式'), {
      target: { value: 'userId' },
    });
    fireEvent.change(screen.getByPlaceholderText('用户 ID'), {
      target: { value: 'u9' },
    });
    fireEvent.click(screen.getByRole('button', { name: '搜索用户' }));

    await waitFor(() => {
      expect(mockGetUsers).toHaveBeenCalledWith({
        page: 1,
        pageSize: 10,
        userId: 'u9',
      });
    });
  });

  it('单条删除：确认后调用接口并刷新', async () => {
    const req = makeUseRequest(memoryPayload());
    mockRequests(req);
    mockDeleteMemory.mockResolvedValue(undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<AiMemoryPage />);
    await openUser();

    fireEvent.click(await screen.findByRole('button', { name: '删除' }));

    await waitFor(() => expect(mockDeleteMemory).toHaveBeenCalledWith('m1'));
    await waitFor(() => expect(req.refresh).toHaveBeenCalledTimes(1));
  });

  it('单条删除：取消确认既不调用接口也不刷新', async () => {
    const req = makeUseRequest(memoryPayload());
    mockRequests(req);
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    render(<AiMemoryPage />);
    await openUser();

    fireEvent.click(await screen.findByRole('button', { name: '删除' }));

    expect(mockDeleteMemory).not.toHaveBeenCalled();
    expect(req.refresh).not.toHaveBeenCalled();
  });

  it('单条删除失败：提示错误且不刷新', async () => {
    const req = makeUseRequest(memoryPayload());
    mockRequests(req);
    mockDeleteMemory.mockRejectedValue({
      response: { data: { message: '记忆已不存在' } },
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const alertSpy = vi
      .spyOn(window, 'alert')
      .mockImplementation(() => undefined);

    render(<AiMemoryPage />);
    await openUser();

    fireEvent.click(await screen.findByRole('button', { name: '删除' }));

    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('记忆已不存在'));
    expect(req.refresh).not.toHaveBeenCalled();
  });

  it('软删除记忆展示恢复按钮，确认后恢复并刷新', async () => {
    const req = makeUseRequest(memoryPayload([memory({ status: 'DELETED' })]));
    mockRequests(req);
    mockRestoreMemory.mockResolvedValue(undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<AiMemoryPage />);
    await openUser();

    fireEvent.click(await screen.findByRole('button', { name: '恢复' }));

    await waitFor(() => expect(mockRestoreMemory).toHaveBeenCalledWith('m1'));
    await waitFor(() => expect(req.refresh).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
  });

  it('删除全部记忆：原因 + DELETE 两次确认后调用接口并刷新', async () => {
    const req = makeUseRequest(memoryPayload());
    mockRequests(req);
    mockDeleteUserMemories.mockResolvedValue({ memories: 3, summaries: 2 });
    vi.spyOn(window, 'prompt')
      .mockReturnValueOnce('用户要求清理')
      .mockReturnValueOnce('DELETE');
    const alertSpy = vi
      .spyOn(window, 'alert')
      .mockImplementation(() => undefined);

    render(<AiMemoryPage />);
    await openUser();

    fireEvent.click(
      await screen.findByRole('button', { name: '删除全部记忆' }),
    );

    await waitFor(() =>
      expect(mockDeleteUserMemories).toHaveBeenCalledWith('u1'),
    );
    expect(alertSpy).toHaveBeenCalledWith('已删除 memories=3, summaries=2');
    await waitFor(() => expect(req.refresh).toHaveBeenCalledTimes(1));
  });

  it('删除全部记忆：原因为空则取消，不调用接口', async () => {
    const req = makeUseRequest(memoryPayload());
    mockRequests(req);
    vi.spyOn(window, 'prompt').mockReturnValueOnce('   ');
    const alertSpy = vi
      .spyOn(window, 'alert')
      .mockImplementation(() => undefined);

    render(<AiMemoryPage />);
    await openUser();

    fireEvent.click(
      await screen.findByRole('button', { name: '删除全部记忆' }),
    );

    expect(alertSpy).toHaveBeenCalledWith('删除原因不能为空，已取消');
    expect(mockDeleteUserMemories).not.toHaveBeenCalled();
    expect(req.refresh).not.toHaveBeenCalled();
  });

  it('删除全部记忆：确认文本错误则取消，不调用接口', async () => {
    const req = makeUseRequest(memoryPayload());
    mockRequests(req);
    vi.spyOn(window, 'prompt')
      .mockReturnValueOnce('用户要求清理')
      .mockReturnValueOnce('delete');
    const alertSpy = vi
      .spyOn(window, 'alert')
      .mockImplementation(() => undefined);

    render(<AiMemoryPage />);
    await openUser();

    fireEvent.click(
      await screen.findByRole('button', { name: '删除全部记忆' }),
    );

    expect(alertSpy).toHaveBeenCalledWith('确认文本不匹配，已取消');
    expect(mockDeleteUserMemories).not.toHaveBeenCalled();
    expect(req.refresh).not.toHaveBeenCalled();
  });

  it('摘要 FAILED / CLEARED 分别展示失败原因与清理说明', async () => {
    mockRequests(
      makeUseRequest(
        memoryPayload(
          [memory()],
          [
            summary({ status: 'FAILED', lastErrorCode: 'timeout' }),
            summary({ id: 's2', threadId: 'thread-2', status: 'CLEARED' }),
          ],
        ),
      ),
    );

    render(<AiMemoryPage />);
    await openUser();

    expect(await screen.findByText('生成失败')).toBeTruthy();
    expect(screen.getByText(/摘要模型超时/)).toBeTruthy();
    expect(screen.getByText('已清理')).toBeTruthy();
    expect(screen.getByText(/该摘要不再注入上下文/)).toBeTruthy();
    // 覆盖率滞后按「最新游标 − 已覆盖游标」展示。
    expect(screen.getAllByText(/滞后 4 条/).length).toBeGreaterThan(0);
  });

  it('读取失败展示错误 banner，点击重试触发刷新', async () => {
    const req = {
      ...makeUseRequest(null),
      error: { message: '读取记忆接口失败' },
    };
    mockRequests(req);

    render(<AiMemoryPage />);
    await openUser();

    expect(screen.getByText('读取记忆接口失败')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(req.refresh).toHaveBeenCalledTimes(1);
  });

  it('切换用户时丢弃上一个用户的陈旧响应', async () => {
    mockGetUsers.mockResolvedValue({
      list: [{ ...user, id: 'u2' }],
      total: 1,
      page: 1,
      pageSize: 10,
      totalPages: 1,
    });
    // useRequest 仍返回 u1 的数据，但当前查看的是 u2。
    mockRequests(makeUseRequest(memoryPayload()));

    render(<AiMemoryPage />);
    await openUser('u2');

    expect(await screen.findByText('正在加载该用户的记忆...')).toBeTruthy();
    // 陈旧数据不得渲染：u1 的偏好 key 不应出现。
    expect(screen.queryByTitle('语言偏好（language）')).toBeNull();
    expect(screen.queryByText('该用户暂无长期记忆')).toBeNull();
  });
});
