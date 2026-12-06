import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  makeUseRequest,
  PageHeaderMock,
  repoUiMock,
} from '../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockQueue = vi.hoisted(() => vi.fn());
const mockWorksheets = vi.hoisted(() => vi.fn());
const mockSave = vi.hoisted(() => vi.fn());

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  aiOpsApi: {
    getAnnotationQueue: (...args: unknown[]) => mockQueue(...args),
    getAnnotationWorksheets: (...args: unknown[]) => mockWorksheets(...args),
    saveAnnotation: (...args: unknown[]) => mockSave(...args),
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

import AiAnnotationsPage from '@/app/(dashboard)/ai-ops/annotations/page';

const row = {
  caseId: 'case-1',
  turn: 1,
  conversationId: 'conv-1',
  source: 'eval',
  language: 'zh',
  intent: 'order',
  question: '我的订单到哪了？',
  answer: '正在为您查询。',
  status: 'pending' as const,
  labels: { correctness: null, comment: '' },
  labelerId: 'admin-1',
  labelSource: null,
  confidence: null,
  guidelineVersion: 'v1',
  prelabel: null,
  updatedAt: null,
};

function wireQueue(data = { rows: [row], total: 1, done: 0 }) {
  const worksheets = makeUseRequest({ worksheets: ['2026-12-06'] }, false);
  const queue = makeUseRequest(data, false);
  const results = [worksheets, queue];
  let index = 0;
  mockUseRequest.mockImplementation(
    (service: unknown, options?: { manual?: boolean }) => {
      const result = results[index % results.length];
      index += 1;
      // 模拟 ahooks 自动执行 service，才能断言默认筛选参数。
      if (typeof service === 'function' && !options?.manual) {
        void (service as () => unknown)();
      }
      return result;
    },
  );
  return queue;
}

describe('AiAnnotationsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQueue.mockResolvedValue({ rows: [row], total: 1, done: 0 });
    mockWorksheets.mockResolvedValue({ worksheets: ['2026-12-06'] });
    wireQueue();
  });

  it('默认打开待标注队列，而不是全部样本', () => {
    render(<AiAnnotationsPage />);

    expect(mockQueue).toHaveBeenCalledWith('pending', undefined);
    // 筛选按钮与行状态都叫「待标注」，两处都应存在。
    expect(screen.getAllByText('待标注').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('已完成 0 / 1')).toBeTruthy();
  });

  it('保存冲突时显示可见的错误提示，并保留当前样本', async () => {
    mockSave.mockRejectedValue({ response: { status: 409 } });
    render(<AiAnnotationsPage />);

    fireEvent.click(screen.getByText('case-1#1'));

    const selects = screen.getAllByRole('combobox');
    // 第一个下拉是工作表，第二个是判定结果。
    fireEvent.change(selects[1], { target: { value: 'solved' } });
    fireEvent.click(screen.getByText('保存并下一条'));

    await waitFor(() => {
      expect(
        screen.getByText('该样本已被其他管理员修改，请刷新队列后重试。'),
      ).toBeTruthy();
    });
    expect(screen.getByRole('alert')).toBeTruthy();
    // 冲突后不能跳到下一条，否则运营会以为已保存。
    expect(screen.getByText('case-1#1 · order · 指南 v1')).toBeTruthy();
  });
});
