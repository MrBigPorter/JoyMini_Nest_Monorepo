import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  makeUseRequest,
  PageHeaderMock,
  repoUiMock,
} from '../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockQueue = vi.hoisted(() => vi.fn());
const mockSave = vi.hoisted(() => vi.fn());
const mockCalibration = vi.hoisted(() => vi.fn());

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  aiOpsApi: {
    getAnnotationQueue: (...args: unknown[]) => mockQueue(...args),
    saveAnnotation: (...args: unknown[]) => mockSave(...args),
    getConversationCalibration: (...args: unknown[]) =>
      mockCalibration(...args),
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
  source: 'sim',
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

function wireQueue(
  data = { rows: [row], total: 1, done: 0 },
  calibration: unknown = null,
) {
  const queue = makeUseRequest(data, false);
  const calibrationState = makeUseRequest(calibration, false);
  mockUseRequest.mockReturnValue(queue);
  // 模拟 ahooks 自动执行 service，才能断言默认筛选参数。
  mockUseRequest.mockImplementation(
    (service: unknown, options?: { manual?: boolean }) => {
      const source = typeof service === 'function' ? service.toString() : '';
      const isCalibration = source.includes('getConversationCalibration');
      if (typeof service === 'function' && !options?.manual) {
        void (service as () => unknown)();
      }
      return isCalibration ? calibrationState : queue;
    },
  );
  return queue;
}

describe('AiAnnotationsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQueue.mockResolvedValue({ rows: [row], total: 1, done: 0 });
    mockCalibration.mockResolvedValue(null);
    wireQueue();
  });

  it('默认打开待标注队列，而不是全部样本', () => {
    render(<AiAnnotationsPage />);

    expect(mockQueue).toHaveBeenCalledWith('pending', undefined);
    // 筛选按钮与行状态都叫「待标注」，两处都应存在。
    expect(screen.getAllByText('待标注').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/已完成 0 \/ 1/)).toBeTruthy();
  });

  it('展示每行流量来源，并支持显式筛选', async () => {
    render(<AiAnnotationsPage />);

    // 下拉选项与行内来源标签各一处。
    expect(screen.getAllByText('模拟流量').length).toBeGreaterThanOrEqual(2);

    const trafficSelect = screen.getAllByRole('combobox')[0];
    fireEvent.change(trafficSelect, { target: { value: 'real' } });

    await waitFor(() => {
      expect(mockQueue).toHaveBeenLastCalledWith('pending', {
        traffic: 'real',
      });
    });
  });

  it('保存冲突时显示可见的错误提示，并保留当前样本', async () => {
    mockSave.mockRejectedValue({ response: { status: 409 } });
    render(<AiAnnotationsPage />);

    fireEvent.click(screen.getByText('case-1#1'));

    const selects = screen.getAllByRole('combobox');
    // 第一个下拉是流量来源，第二个是判定结果。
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

  it('展示会话集校准：样本量、人工与判官通过率、一致率与来源', () => {
    wireQueue(undefined, {
      scope: 'conversation_set',
      status: 'ok',
      threshold: 20,
      n: 22,
      excluded: 1,
      unavailable: 2,
      humanPassRate: 77.3,
      judgePassRate: 86.4,
      agreements: 17,
      agreementRate: 77.3,
      conversations: 20,
      disagreements: [],
      note: '一致率只用于评估判官口径，不进入任何指标或发布证据。',
    });
    render(<AiAnnotationsPage />);

    const card = screen.getByTestId('conversation-calibration');
    expect(within(card).getByText(/一致率 77.3%/)).toBeTruthy();
    expect(within(card).getByText(/人工通过率 77.3%/)).toBeTruthy();
    expect(within(card).getByText(/判官通过率 86.4%/)).toBeTruthy();
    expect(within(card).getByText(/测评运行结果/)).toBeTruthy();
    expect(within(card).getByText(/覆盖会话 20 个/)).toBeTruthy();
    expect(within(card).getByText(/不可校准 2 条/)).toBeTruthy();
  });

  it('样本不足时明示不可校准且不渲染任何百分比', () => {
    wireQueue(undefined, {
      scope: 'conversation_set',
      status: 'insufficientSample',
      threshold: 20,
      n: 10,
      excluded: 0,
      unavailable: 3,
      humanPassRate: null,
      judgePassRate: null,
      conversations: 9,
      disagreements: [],
      note: '样本不足（10/20）：不下结论，仅列出分歧明细供人工判断。 另有 3 条标注缺少可配对的判官结论（无运行关联或判官失败），未计入校准。',
    });
    render(<AiAnnotationsPage />);

    const card = screen.getByTestId('conversation-calibration');
    expect(within(card).getByText(/需 ≥20 条/)).toBeTruthy();
    expect(within(card).getByText(/不可校准 3 条/)).toBeTruthy();
    expect(within(card).queryByText(/%/)).toBeNull();
  });
});
