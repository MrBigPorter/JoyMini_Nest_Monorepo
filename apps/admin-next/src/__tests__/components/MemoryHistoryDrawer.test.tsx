import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { repoUiMock } from '../mocks/view-helpers';
import type { AiMemoryRow } from '@/type/types';

const mockGetMemoryEvents = vi.hoisted(() => vi.fn());

vi.mock('@repo/ui', () => repoUiMock);
vi.mock('@/api', () => ({
  aiOpsApi: { getMemoryEvents: mockGetMemoryEvents },
}));

import {
  formatImportance,
  MemoryHistoryDrawer,
  memoryActionLabel,
} from '@/components/ai-ops/MemoryHistoryDrawer';

const MEMORY: AiMemoryRow = {
  id: 'm1',
  userId: 'u1',
  kind: 'preference',
  key: 'addressAs',
  value: '小红',
  confidence: 0.9,
  importance: 0.75,
  sourceConversationId: 'c1',
  sourceMessageId: 'msg-1',
  version: 3,
  status: 'ACTIVE',
  expiresAt: '2027-12-07T00:00:00Z',
  lastUsedAt: null,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-07T00:00:00Z',
};

beforeEach(() => {
  mockGetMemoryEvents.mockReset();
});

describe('MemoryHistoryDrawer', () => {
  it('无历史时展示空态', async () => {
    mockGetMemoryEvents.mockResolvedValue({
      memory: { id: 'm1', userId: 'u1', kind: 'preference', key: 'addressAs' },
      events: [],
    });

    render(<MemoryHistoryDrawer memory={MEMORY} onClose={() => undefined} />);

    await waitFor(() => {
      expect(screen.getByText('暂无变更历史')).toBeTruthy();
    });
    expect(mockGetMemoryEvents).toHaveBeenCalledWith('m1');
  });

  it('渲染动作、旧值/新值与来源', async () => {
    mockGetMemoryEvents.mockResolvedValue({
      memory: { id: 'm1', userId: 'u1', kind: 'preference', key: 'addressAs' },
      events: [
        {
          id: 'e1',
          userId: 'u1',
          kind: 'preference',
          key: 'addressAs',
          action: 'UPDATE',
          oldValue: '小明',
          newValue: '小红',
          confidence: 0.9,
          sourceConversationId: 'c1',
          sourceMessageId: 'msg-1',
          actor: 'system',
          createdAt: '2026-12-07T00:00:00Z',
        },
      ],
    });

    render(<MemoryHistoryDrawer memory={MEMORY} onClose={() => undefined} />);

    await waitFor(() => {
      expect(screen.getByText('更新')).toBeTruthy();
    });
    expect(screen.getByText('小明')).toBeTruthy();
    expect(screen.getByText('小红')).toBeTruthy();
    expect(screen.getByText(/conversation=c1/)).toBeTruthy();
    expect(screen.getByText(/message=msg-1/)).toBeTruthy();
    expect(screen.getByText(/v3/)).toBeTruthy();
  });

  it('展示辅助：动作文案与重要度百分比', () => {
    expect(memoryActionLabel('NO-OP')).toBe('未变更');
    expect(memoryActionLabel('ADD')).toBe('新增');
    expect(memoryActionLabel('DELETE')).toBe('删除');
    expect(memoryActionLabel('UNKNOWN')).toBe('UNKNOWN');
    expect(memoryActionLabel('')).toBe('未知');
    expect(formatImportance(0.75)).toBe('75%');
    expect(formatImportance(Number.NaN)).toBe('—');
  });

  it('渲染 DELETE 与 NO-OP：无值变化时给出说明', async () => {
    mockGetMemoryEvents.mockResolvedValue({
      memory: { id: 'm1', userId: 'u1', kind: 'preference', key: 'addressAs' },
      events: [
        {
          id: 'e-del',
          userId: 'u1',
          kind: 'preference',
          key: 'addressAs',
          action: 'DELETE',
          oldValue: '小明',
          newValue: null,
          confidence: 0.9,
          sourceConversationId: null,
          sourceMessageId: null,
          actor: 'system',
          createdAt: '2026-12-07T00:00:00Z',
        },
        {
          id: 'e-noop',
          userId: 'u1',
          kind: 'preference',
          key: 'addressAs',
          action: 'NO-OP',
          oldValue: null,
          newValue: null,
          confidence: 0.9,
          sourceConversationId: null,
          sourceMessageId: null,
          actor: 'system',
          createdAt: '2026-12-06T00:00:00Z',
        },
      ],
    });

    render(<MemoryHistoryDrawer memory={MEMORY} onClose={() => undefined} />);

    await waitFor(() => {
      expect(screen.getByText('删除')).toBeTruthy();
    });
    expect(screen.getByText('未变更')).toBeTruthy();
    expect(screen.getByText('小明')).toBeTruthy();
    expect(screen.getByText('（无值变化）')).toBeTruthy();
  });

  it('未知动作按原值兜底展示', async () => {
    mockGetMemoryEvents.mockResolvedValue({
      memory: { id: 'm1', userId: 'u1', kind: 'preference', key: 'addressAs' },
      events: [
        {
          id: 'e-unknown',
          userId: 'u1',
          kind: 'preference',
          key: 'addressAs',
          action: 'ARCHIVE',
          oldValue: null,
          newValue: '归档值',
          confidence: null,
          sourceConversationId: null,
          sourceMessageId: null,
          actor: 'admin',
          createdAt: '2026-12-07T00:00:00Z',
        },
      ],
    });

    render(<MemoryHistoryDrawer memory={MEMORY} onClose={() => undefined} />);

    await waitFor(() => {
      expect(screen.getByText('ARCHIVE')).toBeTruthy();
    });
    expect(screen.getByText('归档值')).toBeTruthy();
  });

  it('纠正事件显示「用户纠正」，普通事件不显示', async () => {
    mockGetMemoryEvents.mockResolvedValue({
      memory: { id: 'm1', userId: 'u1', kind: 'preference', key: 'addressAs' },
      events: [
        {
          id: 'e-correction',
          userId: 'u1',
          kind: 'preference',
          key: 'addressAs',
          action: 'UPDATE',
          oldValue: '小明',
          newValue: '小红',
          confidence: 0.9,
          sourceConversationId: null,
          sourceMessageId: null,
          actor: 'system',
          reason: 'correction',
          createdAt: '2026-12-07T00:00:00Z',
        },
        {
          id: 'e-normal',
          userId: 'u1',
          kind: 'preference',
          key: 'addressAs',
          action: 'ADD',
          oldValue: null,
          newValue: '小明',
          confidence: 0.9,
          sourceConversationId: null,
          sourceMessageId: null,
          actor: 'system',
          reason: null,
          createdAt: '2026-12-06T00:00:00Z',
        },
      ],
    });

    render(<MemoryHistoryDrawer memory={MEMORY} onClose={() => undefined} />);

    await waitFor(() => {
      expect(screen.getByText('更新')).toBeTruthy();
    });
    // 只有纠正事件带标签。
    expect(screen.getAllByText('用户纠正')).toHaveLength(1);
    expect(screen.getByText('新增')).toBeTruthy();
  });

  it('读取失败展示错误 banner，点击重试重新请求', async () => {
    mockGetMemoryEvents.mockRejectedValueOnce(new Error('history 500'));

    render(<MemoryHistoryDrawer memory={MEMORY} onClose={() => undefined} />);

    await waitFor(() => {
      expect(
        screen.getByText('读取记忆变更历史失败，请稍后重试。'),
      ).toBeTruthy();
    });
    expect(mockGetMemoryEvents).toHaveBeenCalledTimes(1);

    mockGetMemoryEvents.mockResolvedValueOnce({
      memory: { id: 'm1', userId: 'u1', kind: 'preference', key: 'addressAs' },
      events: [],
    });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    await waitFor(() => {
      expect(mockGetMemoryEvents).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText('暂无变更历史')).toBeTruthy();
  });

  it('关闭按钮与遮罩都会触发 onClose', async () => {
    mockGetMemoryEvents.mockResolvedValue({
      memory: { id: 'm1', userId: 'u1', kind: 'preference', key: 'addressAs' },
      events: [],
    });
    const onClose = vi.fn();

    render(<MemoryHistoryDrawer memory={MEMORY} onClose={onClose} />);

    await waitFor(() => expect(screen.getByText('暂无变更历史')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('presentation'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
