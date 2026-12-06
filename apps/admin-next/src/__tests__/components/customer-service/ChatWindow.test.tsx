import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ChatConversation } from '@/type/types';
import { makeUseRequest } from '../../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockReply = vi.hoisted(() => vi.fn());
const mockClose = vi.hoisted(() => vi.fn());
const mockClaim = vi.hoisted(() => vi.fn());
const mockGetUploadToken = vi.hoisted(() => vi.fn());

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  chatApi: {
    getMessages: vi.fn().mockResolvedValue({ list: [], nextCursor: null }),
    reply: (...args: unknown[]) => mockReply(...args),
    getUploadToken: (...args: unknown[]) => mockGetUploadToken(...args),
    closeConversation: (...args: unknown[]) => mockClose(...args),
    claim: (...args: unknown[]) => mockClaim(...args),
    switchHandler: vi.fn(),
    forceRecall: vi.fn(),
  },
  aiOpsApi: {
    getFeatures: vi.fn().mockResolvedValue({ feedbackUiEnabled: false }),
  },
}));

vi.mock('@repo/ui', () => ({
  ModalManager: { open: vi.fn(), close: vi.fn() },
}));

import { ChatWindow } from '@/components/customer-service/ChatWindow';
import { useToastStore } from '@/store/useToastStore';

function makeConv(overrides: Partial<ChatConversation> = {}): ChatConversation {
  return {
    id: 'conv-1',
    type: 'SUPPORT',
    name: null,
    status: 1,
    handlerId: 'admin-1',
    handoffState: 'HUMAN_ACTIVE',
    handlerName: '客服小王',
    autoReturnAt: null,
    transferReason: null,
    waitingSeconds: null,
    waitingSince: null,
    lastMsgContent: '你好',
    lastMsgTime: Date.now(),
    lastMsgSeqId: 1,
    memberCount: 1,
    members: [
      { userId: 'u1', nickname: 'Alice', avatar: null, role: 'MEMBER' },
    ],
    ...overrides,
  };
}

function renderWindow(conv: ChatConversation, onMessageSentAction = vi.fn()) {
  const view = render(
    <ChatWindow
      conversation={conv}
      onMessageSentAction={onMessageSentAction}
    />,
  );
  return { ...view, onMessageSentAction };
}

describe('ChatWindow 写操作失败反馈', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useToastStore.setState({ toasts: [] });
    // jsdom 没有 scrollTo；聊天窗口挂载后会尝试滚动到底部。
    Element.prototype.scrollTo =
      vi.fn() as unknown as typeof Element.prototype.scrollTo;
    mockUseRequest.mockImplementation(() => makeUseRequest({}, false));
  });

  it('发送失败：提示错误、保留输入，并可重试成功', async () => {
    mockReply
      .mockRejectedValueOnce(new Error('网络已断开'))
      .mockResolvedValueOnce({});
    const { onMessageSentAction } = renderWindow(makeConv());

    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: '你好，在吗' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('网络已断开');
    // 失败时输入不清空
    expect((textarea as HTMLTextAreaElement).value).toBe('你好，在吗');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(mockReply).toHaveBeenCalledTimes(2);
    });
    expect(mockReply).toHaveBeenLastCalledWith('conv-1', {
      content: '你好，在吗',
      type: 0,
    });
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
    });
    expect((textarea as HTMLTextAreaElement).value).toBe('');
    expect(onMessageSentAction).toHaveBeenCalled();
  });

  it('上传失败：提示错误并保留可重试的附件', async () => {
    mockGetUploadToken.mockRejectedValueOnce(new Error('存储服务不可用'));
    const { container } = renderWindow(makeConv());

    const imageInput = container.querySelector(
      'input[type="file"][accept="image/*"]',
    ) as HTMLInputElement;
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    fireEvent.change(imageInput, { target: { files: [file] } });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('存储服务不可用');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(mockGetUploadToken).toHaveBeenCalledTimes(2);
    });
    expect(mockGetUploadToken).toHaveBeenLastCalledWith('a.png', 'image/png');
  });

  it('关闭会话失败：提示错误并可重试', async () => {
    mockClose.mockRejectedValueOnce(new Error('关闭失败'));
    renderWindow(makeConv());

    fireEvent.click(screen.getByRole('button', { name: /Close Ticket/ }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('关闭失败');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(mockClose).toHaveBeenCalledTimes(2);
    });
  });

  it('认领 409：提示已被其他客服认领并刷新列表', async () => {
    mockClaim.mockRejectedValueOnce(
      Object.assign(new Error('conflict'), { response: { status: 409 } }),
    );
    const { onMessageSentAction } = renderWindow(
      makeConv({ handlerId: null, handoffState: 'WAITING_HUMAN' }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Claim' }));

    await waitFor(() => {
      const messages = useToastStore.getState().toasts.map((t) => t.message);
      expect(messages).toContain('会话已被其他客服认领，列表已刷新');
    });
    expect(onMessageSentAction).toHaveBeenCalled();
  });
});
