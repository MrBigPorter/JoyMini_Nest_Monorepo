import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  makeUseRequest,
  PageHeaderMock,
  repoUiMock,
} from '../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockCanReadContext = vi.hoisted(() => vi.fn(() => true));

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  aiContextApi: { inspect: vi.fn() },
}));

vi.mock('@/lib/ai-ops-permissions', () => ({
  useAiOpsRole: () => 'ADMIN',
  canReadContext: () => mockCanReadContext(),
}));

vi.mock('@/components/scaffold/PageHeader', () => ({
  PageHeader: PageHeaderMock,
}));

vi.mock('@repo/ui', () => repoUiMock);

import AiContextPage from '@/app/(dashboard)/ai-ops/context/page';

const snapshot = {
  conversationId: 'conv-1',
  threadId: 'thread-1',
  checkpointId: 'cp-1',
  previousIntent: 'order_query',
  flowState: {
    activeFlow: 'WITHDRAWAL',
    step: 'CONFIRMING',
    data: { amount: '500' },
  },
  contextState: {
    activeEntity: '包包',
    slots: { amount: '500' },
    corrections: [{ from: '苹果手机', to: '包包', at: 1730000000000 }],
    unresolved: ['确认用户当前要找的是包包'],
  },
  pendingConfirm: {
    action: 'claim_coupon',
    params: { couponId: 'c-1' },
    summary: { title: '新人券' },
  },
  messages: [
    {
      type: 'human',
      content: '我要领券',
      source: 'miniapp',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    { type: 'ai', content: '请确认领取新人券' },
  ],
};

function submitConversation(id = 'conv-1') {
  fireEvent.change(screen.getByPlaceholderText('conversationId'), {
    target: { value: id },
  });
  fireEvent.click(screen.getByRole('button', { name: '查询' }));
}

describe('AiContextPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCanReadContext.mockReturnValue(true);
    mockUseRequest.mockReturnValue(makeUseRequest(null));
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the no-query hint before a conversation is entered', () => {
    render(<AiContextPage />);
    expect(screen.getByText('输入 conversationId 查询')).toBeTruthy();
  });

  it('renders a readable business summary instead of raw JSON', () => {
    mockUseRequest.mockReturnValue(makeUseRequest(snapshot));
    render(<AiContextPage />);
    submitConversation();

    expect(screen.getByText('会话概览')).toBeTruthy();
    expect(screen.getByText('order_query')).toBeTruthy();
    expect(screen.getAllByText('WITHDRAWAL').length).toBeGreaterThan(0);
    expect(screen.getAllByText('CONFIRMING').length).toBeGreaterThan(0);
    expect(screen.getByText('包包')).toBeTruthy();
    expect(screen.getByText('用户')).toBeTruthy();
    expect(screen.getByText('AI')).toBeTruthy();
    expect(screen.getByText('来源 miniapp')).toBeTruthy();
    expect(screen.getAllByText('等待确认，未执行').length).toBeGreaterThan(0);
    expect(screen.getByText('claim_coupon')).toBeTruthy();
    expect(screen.getByText(/从「苹果手机」改为「包包」/)).toBeTruthy();
  });

  it('renders only flowState fields that exist and surfaces unknown keys', () => {
    mockUseRequest.mockReturnValue(
      makeUseRequest({
        ...snapshot,
        flowState: {
          activeFlow: 'BALANCE_QUERY',
          step: 'COMPLETED',
          data: {},
          customKey: 'x',
        },
      }),
    );
    render(<AiContextPage />);
    submitConversation();

    expect(screen.getAllByText('BALANCE_QUERY').length).toBeGreaterThan(0);
    expect(screen.getAllByText('COMPLETED').length).toBeGreaterThan(0);
    // 旧字段表里的幻影行不应再出现
    expect(screen.queryByText('流程类型')).toBeNull();
    expect(screen.queryByText('状态')).toBeNull();
    // 未知 key 自动补一行，不需要改白名单
    expect(screen.getByText('customKey')).toBeTruthy();
  });

  it('shows an empty state when flowState has no fields', () => {
    mockUseRequest.mockReturnValue(
      makeUseRequest({
        ...snapshot,
        flowState: { activeFlow: '', step: '', data: {} },
      }),
    );
    render(<AiContextPage />);
    submitConversation();

    expect(screen.getByText('该会话没有进行中的流程数据。')).toBeTruthy();
  });

  it('groups slots by backend-provided sources, read-only', () => {
    mockUseRequest.mockReturnValue(
      makeUseRequest({
        ...snapshot,
        contextState: {
          ...snapshot.contextState,
          slots: {
            codeword: '紫色小猫',
            walletBalance: '128.5',
            amount: '500',
          },
        },
        slotSources: {
          codeword: 'user',
          walletBalance: 'tool',
          amount: 'other',
        },
      }),
    );
    render(<AiContextPage />);
    submitConversation();

    expect(screen.getByText('只读 · 按来源分组')).toBeTruthy();
    expect(screen.getByText('会话事实（1）')).toBeTruthy();
    expect(screen.getByText('工具事实（1）')).toBeTruthy();
    expect(screen.getByText('其他（1）')).toBeTruthy();
    expect(screen.getByText('紫色小猫')).toBeTruthy();
    expect(screen.getByText('128.5')).toBeTruthy();
    // 只读：没有写入/编辑/保存控件
    expect(screen.queryByRole('button', { name: /保存|编辑|写入/ })).toBeNull();
  });

  it('falls back to 其他 for snapshots without slotSources', () => {
    mockUseRequest.mockReturnValue(makeUseRequest(snapshot));
    render(<AiContextPage />);
    submitConversation();

    expect(screen.getByText('其他（1）')).toBeTruthy();
    expect(screen.queryByText(/会话事实/)).toBeNull();
    expect(screen.queryByText(/工具事实/)).toBeNull();
  });

  it('keeps raw JSON inside a collapsed details section', () => {
    mockUseRequest.mockReturnValue(makeUseRequest(snapshot));
    render(<AiContextPage />);
    submitConversation();

    const summary = screen.getByText('原始 JSON（工程师）');
    const details = summary.closest('details');
    expect(details).toBeTruthy();
    expect(details?.open).toBe(false);
  });

  it('updates the URL when querying a conversation', () => {
    mockUseRequest.mockReturnValue(makeUseRequest(snapshot));
    render(<AiContextPage />);
    submitConversation('conv-url');

    expect(window.location.search).toBe('?conversationId=conv-url');
  });

  it('shows a readable permission message for a 403 response', () => {
    mockUseRequest.mockReturnValue({
      ...makeUseRequest(null),
      error: { response: { status: 403 } },
    });
    render(<AiContextPage />);
    submitConversation();

    expect(screen.getByText(/无权查看该会话上下文（403）/)).toBeTruthy();
  });

  it('denies access entirely for a viewer role', () => {
    mockCanReadContext.mockReturnValue(false);
    render(<AiContextPage />);

    expect(screen.getByText(/无权查看会话上下文/)).toBeTruthy();
    expect(screen.queryByPlaceholderText('conversationId')).toBeNull();
  });

  it('maps snapshot.error codes to readable messages', () => {
    mockUseRequest.mockReturnValue(
      makeUseRequest({ error: 'thread_not_found' }),
    );
    render(<AiContextPage />);
    submitConversation();

    expect(screen.getByText(/尚未产生对话/)).toBeTruthy();
    expect(screen.getByText('thread_not_found')).toBeTruthy();
  });

  it('explains a deleted conversation separately from an empty one', () => {
    mockUseRequest.mockReturnValue(
      makeUseRequest({ error: 'conversation_not_found' }),
    );
    render(<AiContextPage />);
    submitConversation();

    expect(screen.getByText(/会话记录已被删除/)).toBeTruthy();
    expect(screen.getByText('conversation_not_found')).toBeTruthy();
  });

  it('shows an explicit empty state when the snapshot has no data', () => {
    mockUseRequest.mockReturnValue(
      makeUseRequest({
        conversationId: 'conv-empty',
        threadId: 'thread-empty',
        checkpointId: null,
        previousIntent: '',
        flowState: {},
        contextState: {},
        pendingConfirm: null,
        messages: [],
      }),
    );
    render(<AiContextPage />);
    submitConversation('conv-empty');

    expect(
      screen.getByText('该会话暂时没有 flowState、contextState 或消息数据。'),
    ).toBeTruthy();
  });
});
