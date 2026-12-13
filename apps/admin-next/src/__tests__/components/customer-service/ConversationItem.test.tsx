import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ChatConversation } from '@/type/types';

import { ConversationItem } from '@/components/customer-service/ConversationItem';

function waitingConv(
  overrides: Partial<ChatConversation> = {},
): ChatConversation {
  return {
    id: 'conv-wait-1',
    type: 'SUPPORT',
    name: null,
    status: 1,
    handlerId: 'awaiting_human',
    handoffState: 'WAITING_HUMAN',
    handlerName: null,
    autoReturnAt: null,
    transferReason: 'ai_error',
    waitingSeconds: 360,
    waitingSince: Date.now() - 360_000,
    lastMsgContent: '在吗',
    lastMsgTime: Date.now(),
    lastMsgSeqId: 1,
    memberCount: 1,
    members: [
      { userId: 'u1', nickname: 'Alice', avatar: null, role: 'MEMBER' },
    ],
    ...overrides,
  };
}

function renderItem(
  conv: ChatConversation,
  slaThresholdMinutes?: number | null,
) {
  render(
    <ConversationItem
      conv={conv}
      isActive={false}
      slaThresholdMinutes={slaThresholdMinutes}
      onClickAction={vi.fn()}
    />,
  );
}

describe('ConversationItem 等待与 SLA 标识', () => {
  it('待接入超过阈值显示等待时长与「超 SLA」', () => {
    renderItem(waitingConv(), 5);

    expect(screen.getByText(/Waiting 6:0/)).toBeInTheDocument();
    expect(screen.getByText(/Over SLA/)).toBeInTheDocument();
  });

  it('未超过阈值只显示等待时长', () => {
    renderItem(
      waitingConv({
        waitingSeconds: 120,
        waitingSince: Date.now() - 120_000,
      }),
      5,
    );

    expect(screen.getByText(/Waiting 2:0/)).toBeInTheDocument();
    expect(screen.queryByText(/Over SLA/)).toBeNull();
  });

  it('阈值未加载时显示等待时长但不判断超时', () => {
    renderItem(waitingConv(), null);

    expect(screen.getByText(/Waiting 6:0/)).toBeInTheDocument();
    expect(screen.queryByText(/Over SLA/)).toBeNull();
  });

  it('人工处理中的会话不显示等待标识', () => {
    renderItem(
      waitingConv({
        handlerId: 'admin-1',
        handoffState: 'HUMAN_ACTIVE',
        handlerName: '客服小王',
      }),
      5,
    );

    expect(screen.queryByText(/Waiting/)).toBeNull();
    expect(screen.queryByText(/Over SLA/)).toBeNull();
  });
});
