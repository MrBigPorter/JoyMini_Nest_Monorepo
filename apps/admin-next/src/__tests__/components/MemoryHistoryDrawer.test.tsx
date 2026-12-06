import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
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
    expect(memoryActionLabel('UNKNOWN')).toBe('UNKNOWN');
    expect(formatImportance(0.75)).toBe('75%');
    expect(formatImportance(Number.NaN)).toBe('—');
  });
});
