import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('ahooks', () => ({
  useRequest: vi.fn(),
}));

vi.mock('@repo/ui', () => ({
  ModalManager: { open: vi.fn(), close: vi.fn() },
}));

vi.mock('@/api', () => ({
  chatApi: {},
  aiOpsApi: {},
}));

import { ConversationList } from '@/components/customer-service/ConversationList';

function renderList(overrides: Record<string, unknown> = {}) {
  const props = {
    conversations: [],
    selectedConv: null,
    loading: false,
    error: null,
    total: 0,
    page: 1,
    keyword: '',
    statusFilter: undefined,
    queueFilter: undefined,
    lastSeenSeqId: {},
    onKeywordChangeAction: vi.fn(),
    onStatusFilterChangeAction: vi.fn(),
    onQueueFilterChangeAction: vi.fn(),
    onPageChangeAction: vi.fn(),
    onSelectConversationAction: vi.fn(),
    onRefreshAction: vi.fn(),
    onRetryAction: vi.fn(),
    ...overrides,
  };
  render(<ConversationList {...(props as any)} />);
  return props;
}

describe('ConversationList 加载失败态', () => {
  it('请求失败时显示失败面板与重试，不伪装成「暂无会话」', () => {
    const props = renderList({
      error: new Error('请求超时 500'),
    });

    expect(
      screen.getByText('Failed to load conversations'),
    ).toBeInTheDocument();
    expect(screen.getByText('请求超时 500')).toBeInTheDocument();
    expect(screen.queryByText('No conversations')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(props.onRetryAction).toHaveBeenCalledTimes(1);
  });

  it('没有错误且为空时才是「暂无会话」', () => {
    renderList();

    expect(screen.getByText('No conversations')).toBeInTheDocument();
    expect(screen.queryByText('Failed to load conversations')).toBeNull();
  });
});
