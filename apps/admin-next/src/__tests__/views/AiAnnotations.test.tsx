import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  makeUseRequest,
  PageHeaderMock,
  repoUiMock,
} from '../mocks/view-helpers';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockQueue = vi.hoisted(() => vi.fn());
const mockSave = vi.hoisted(() => vi.fn());
const mockCalibration = vi.hoisted(() => vi.fn());
const mockPromote = vi.hoisted(() => vi.fn());
const mockSearchParams = vi.hoisted(() => ({
  current: new URLSearchParams(),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams.current,
}));

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  aiOpsApi: {
    getAnnotationQueue: (...args: unknown[]) => mockQueue(...args),
    saveAnnotation: (...args: unknown[]) => mockSave(...args),
    getConversationCalibration: (...args: unknown[]) =>
      mockCalibration(...args),
    promoteAnnotation: (...args: unknown[]) => mockPromote(...args),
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
import type { AiAnnotationRow } from '@/type/types';

const row: AiAnnotationRow = {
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
  runId: null,
  evalCaseId: null,
};

function wireQueue(
  data: {
    rows: AiAnnotationRow[];
    total: number;
    done: number;
    meta?: Record<string, unknown>;
  } = { rows: [row], total: 1, done: 0 },
  calibration: unknown = null,
  refreshedData?: {
    rows: AiAnnotationRow[];
    total: number;
    done: number;
    meta?: Record<string, unknown>;
  },
) {
  const queue = makeUseRequest(data, false) as ReturnType<
    typeof makeUseRequest
  > & { refreshAsync: ReturnType<typeof vi.fn> };
  queue.refreshAsync = vi.fn(async () => {
    if (refreshedData) queue.data = refreshedData;
    return refreshedData ?? data;
  });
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
    mockSearchParams.current = new URLSearchParams();
    mockQueue.mockResolvedValue({ rows: [row], total: 1, done: 0 });
    mockCalibration.mockResolvedValue(null);
    mockPromote.mockResolvedValue({
      created: true,
      datasetId: 'ds-cal',
      caseId: 'cal-case-1',
      externalKey: 'conv:conv-1:turn:1',
      sourceConversationId: 'conv-1',
      sourceTurn: 1,
      expect: { mustMention: ['退款时效'] },
      version: 1,
    });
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

  it('待标注保存后等刷新完成再选中下一条', async () => {
    mockSave.mockResolvedValue(undefined);
    const second: AiAnnotationRow = {
      ...row,
      caseId: 'case-2',
      conversationId: 'conv-2',
      question: '我的退款到哪了？',
    };
    const queue = wireQueue({ rows: [row, second], total: 2, done: 0 }, null, {
      rows: [second],
      total: 2,
      done: 1,
    });
    render(<AiAnnotationsPage />);

    fireEvent.click(screen.getByText('case-1#1'));
    fireEvent.change(screen.getAllByRole('combobox')[1], {
      target: { value: 'solved' },
    });
    fireEvent.click(screen.getByText('保存并下一条'));

    await waitFor(() => {
      expect(queue.refreshAsync).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByText('case-2#1 · order · 指南 v1')).toBeTruthy();
    });
    expect(screen.queryByText('case-1#1 · order · 指南 v1')).toBeNull();
    expect(screen.getByTestId('sample-position')).toHaveTextContent(
      '第 1 / 1 条',
    );
  });

  it('已完成列表保存后选中下一条，最后一条保存后不丢选中', async () => {
    mockSave.mockResolvedValue(undefined);
    const done1: AiAnnotationRow = {
      ...row,
      status: 'done',
      labels: { correctness: 'solved', comment: '已复核' },
      labelSource: 'human',
    };
    const done2: AiAnnotationRow = {
      ...done1,
      caseId: 'case-2',
      conversationId: 'conv-2',
      question: '第二个问题',
    };
    const queue = wireQueue({ rows: [done1, done2], total: 2, done: 2 });
    render(<AiAnnotationsPage />);

    fireEvent.click(screen.getByRole('button', { name: '已完成' }));
    fireEvent.click(screen.getByText('case-1#1'));
    expect(screen.getByTestId('sample-position')).toHaveTextContent(
      '第 1 / 2 条',
    );
    fireEvent.click(screen.getByText('保存并下一条'));

    await waitFor(() => {
      expect(screen.getByText('case-2#1 · order · 指南 v1')).toBeTruthy();
    });
    expect(screen.getByTestId('sample-position')).toHaveTextContent(
      '第 2 / 2 条',
    );

    fireEvent.click(screen.getByText('保存并下一条'));
    await waitFor(() => {
      expect(queue.refreshAsync).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText('case-2#1 · order · 指南 v1')).toBeTruthy();
    expect(screen.queryByText('从左侧选择一条样本开始标注。')).toBeNull();
  });

  it('保存成功但刷新队列失败时保留当前样本并提示', async () => {
    mockSave.mockResolvedValue(undefined);
    const queue = wireQueue();
    queue.refreshAsync.mockRejectedValueOnce(new Error('network'));
    render(<AiAnnotationsPage />);

    fireEvent.click(screen.getByText('case-1#1'));
    fireEvent.change(screen.getAllByRole('combobox')[1], {
      target: { value: 'solved' },
    });
    fireEvent.click(screen.getByText('保存并下一条'));

    await waitFor(() => {
      expect(
        screen.getByText('已保存，但刷新队列失败，请手动刷新。'),
      ).toBeTruthy();
    });
    expect(screen.getByText('case-1#1 · order · 指南 v1')).toBeTruthy();
  });

  it('显示当前位置并可用上一条/下一条切换', () => {
    const second: AiAnnotationRow = {
      ...row,
      caseId: 'case-2',
      conversationId: 'conv-2',
      question: '第二个问题',
    };
    wireQueue({ rows: [row, second], total: 2, done: 0 });
    render(<AiAnnotationsPage />);

    fireEvent.click(screen.getByText('case-1#1'));
    expect(screen.getByTestId('sample-position')).toHaveTextContent(
      '第 1 / 2 条',
    );
    expect(
      (screen.getByRole('button', { name: '上一条' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '下一条' }));
    expect(screen.getByTestId('sample-position')).toHaveTextContent(
      '第 2 / 2 条',
    );
    expect(
      (screen.getByRole('button', { name: '下一条' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByText('case-2#1 · order · 指南 v1')).toBeTruthy();
  });

  it('展示会话集校准：按指标族分组给出样本量、通过率与一致率', () => {
    wireQueue(undefined, {
      scope: 'conversation_set',
      threshold: 20,
      groups: [
        {
          metricFamily: 'verdict3',
          conversations: 20,
          status: 'ok',
          n: 22,
          excluded: 0,
          unavailable: 2,
          humanPassRate: 77.3,
          judgePassRate: 86.4,
          agreements: 17,
          agreementRate: 77.3,
          disagreements: [],
          note: '一致率只用于评估判官口径。',
        },
      ],
      unlinked: 1,
      excluded: 1,
      note: '1 条标注无法定位运行结果，未计入任何分组。',
    });
    render(<AiAnnotationsPage />);

    const card = screen.getByTestId('conversation-calibration');
    expect(within(card).getByText('内部解决度')).toBeTruthy();
    expect(within(card).getByText(/一致率 77.3%/)).toBeTruthy();
    expect(within(card).getByText(/人工通过率 77.3%/)).toBeTruthy();
    expect(within(card).getByText(/判官通过率 86.4%/)).toBeTruthy();
    expect(within(card).getByText(/覆盖会话 20 个/)).toBeTruthy();
    expect(within(card).getByText(/不可校准 2 条/)).toBeTruthy();
    expect(within(card).getByText(/无法定位运行 1 条/)).toBeTruthy();
  });

  it('混族校准渲染两张分组卡，不合并成一个一致率', () => {
    wireQueue(undefined, {
      scope: 'conversation_set',
      threshold: 20,
      groups: [
        {
          metricFamily: 'answer_accuracy-v3',
          conversations: 21,
          status: 'ok',
          n: 21,
          excluded: 0,
          unavailable: 0,
          humanPassRate: 90.5,
          judgePassRate: 95.2,
          agreements: 20,
          agreementRate: 95.2,
          disagreements: [],
          note: '外部族。',
        },
        {
          metricFamily: 'verdict3',
          conversations: 5,
          status: 'insufficientSample',
          n: 5,
          excluded: 0,
          unavailable: 0,
          humanPassRate: null,
          judgePassRate: null,
          disagreements: [],
          note: '样本不足（5/20）：不下结论。',
        },
      ],
      unlinked: 0,
      excluded: 0,
      note: '标注覆盖 2 个指标族，已按族分别计算，未合并一致率。',
    });
    render(<AiAnnotationsPage />);

    const card = screen.getByTestId('conversation-calibration');
    expect(within(card).getByText('外部答案正确性')).toBeTruthy();
    expect(within(card).getByText('内部解决度')).toBeTruthy();
    expect(within(card).getByText(/一致率 95.2%/)).toBeTruthy();
    // 样本不足的族只显示门槛提示，不出现该族百分比。
    const internal = screen.getByTestId('calibration-group-verdict3');
    expect(within(internal).getByText(/需 ≥20 条/)).toBeTruthy();
    expect(within(internal).queryByText(/%/)).toBeNull();
  });

  it('样本不足时明示不可校准且不渲染任何百分比', () => {
    wireQueue(undefined, {
      scope: 'conversation_set',
      threshold: 20,
      groups: [
        {
          metricFamily: 'verdict3',
          conversations: 9,
          status: 'insufficientSample',
          n: 10,
          excluded: 0,
          unavailable: 3,
          humanPassRate: null,
          judgePassRate: null,
          disagreements: [],
          note: '样本不足（10/20）：不下结论，仅列出分歧明细供人工判断。',
        },
      ],
      unlinked: 0,
      excluded: 0,
      note: '一致率只用于评估判官口径。',
    });
    render(<AiAnnotationsPage />);

    const card = screen.getByTestId('conversation-calibration');
    expect(within(card).getByText(/需 ≥20 条/)).toBeTruthy();
    expect(within(card).getByText(/不可校准 3 条/)).toBeTruthy();
    expect(within(card).queryByText(/%/)).toBeNull();
  });

  it('会话集校准分歧以结构化列表展示，中文结论并可按需展开', () => {
    wireQueue(undefined, {
      scope: 'conversation_set',
      threshold: 20,
      groups: [
        {
          metricFamily: 'verdict3',
          conversations: 1,
          status: 'insufficientSample',
          n: 1,
          excluded: 0,
          unavailable: 0,
          humanPassRate: null,
          judgePassRate: null,
          disagreements: [
            {
              caseId: 'case-x',
              conversationId: 'conv-x',
              question: '退款多久到账',
              judgeVerdict: 'partial',
              humanCorrectness: 'solved',
              judgeReason: '只答了部分',
              humanComment: '其实解决了',
              labelerId: 'admin-1',
            },
          ],
          note: '样本不足（1/20）：不下结论，仅列出分歧明细供人工判断。',
        },
      ],
      unlinked: 0,
      excluded: 0,
      note: '一致率只用于评估判官口径。',
    });
    render(<AiAnnotationsPage />);

    const card = screen.getByTestId('conversation-calibration');
    const list = within(card).getByTestId('calibration-disagreements');
    const rowEl = within(list).getByRole('listitem');
    expect(within(rowEl).getByText('判官偏严')).toBeTruthy();
    expect(within(rowEl).getByText('判官 部分解决 / 人工 解决')).toBeTruthy();
    expect(within(rowEl).getByText('conv-x')).toBeTruthy();
    expect(list.textContent).not.toContain('partial');
    expect(list.textContent).not.toContain('只答了部分');

    fireEvent.click(
      within(list).getByRole('button', { name: '分歧详情 conv-x' }),
    );
    expect(within(list).getByText(/只答了部分/)).toBeTruthy();
    expect(within(list).getByText(/其实解决了/)).toBeTruthy();
    expect(within(list).getByLabelText('按分歧方向筛选')).toBeTruthy();
    expect(within(list).getByLabelText('搜索分歧标识')).toBeTruthy();
  });

  it('填写期望要点后提升为校准样本，按行拆分 mustMention', async () => {
    render(<AiAnnotationsPage />);

    fireEvent.click(screen.getByText('case-1#1'));

    expect(screen.getByText('未提升')).toBeTruthy();
    fireEvent.change(screen.getByTestId('expect-input'), {
      target: { value: '退款时效 3-5 个工作日\n订单号必须出现' },
    });
    fireEvent.click(screen.getByText('提升为校准样本'));

    await waitFor(() => {
      expect(mockPromote).toHaveBeenCalledWith({
        conversationId: 'conv-1',
        turn: 1,
        expect: { mustMention: ['退款时效 3-5 个工作日', '订单号必须出现'] },
      });
    });
  });

  it('期望为空时提升按钮不可点，不发请求', () => {
    render(<AiAnnotationsPage />);

    fireEvent.click(screen.getByText('case-1#1'));

    const button = screen.getByText('提升为校准样本') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(mockPromote).not.toHaveBeenCalled();
  });

  it('已提升的行显示样本版本徽标，不再显示未提升', () => {
    const promoted = {
      ...row,
      sample: {
        caseId: 'cal-case-1',
        externalKey: 'conv:conv-1:turn:1',
        isDeleted: false,
        version: 2,
      },
    };
    wireQueue({ rows: [promoted], total: 1, done: 0 });
    render(<AiAnnotationsPage />);

    expect(screen.getByTestId('sample-badge')).toHaveTextContent('已提升 v2');
    fireEvent.click(screen.getByText('case-1#1'));
    expect(screen.queryByText('未提升')).toBeNull();
    expect(screen.getAllByText(/已提升 v2/).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByTestId('sample-expectation')).toBeNull();
  });

  it('已提升且填写了期望时显示冻结的期望要点', () => {
    const promoted = {
      ...row,
      sample: {
        caseId: 'cal-case-1',
        externalKey: 'conv:conv-1:turn:1',
        isDeleted: false,
        version: 1,
        expect: { mustMention: ['退款时效 3-5 个工作日', '订单号必须出现'] },
      },
    };
    wireQueue({ rows: [promoted], total: 1, done: 0 });
    render(<AiAnnotationsPage />);

    fireEvent.click(screen.getByText('case-1#1'));
    const block = screen.getByTestId('sample-expectation');
    expect(within(block).getByText('已冻结的期望要点')).toBeTruthy();
    expect(within(block).getByText('退款时效 3-5 个工作日')).toBeTruthy();
    expect(within(block).getByText('订单号必须出现')).toBeTruthy();
  });

  it('不同期望提升返回 409 时提示未覆盖原样本', async () => {
    mockPromote.mockRejectedValue({ response: { status: 409 } });
    render(<AiAnnotationsPage />);

    fireEvent.click(screen.getByText('case-1#1'));
    fireEvent.change(screen.getByTestId('expect-input'), {
      target: { value: '必须退款' },
    });
    fireEvent.click(screen.getByText('提升为校准样本'));

    await waitFor(() => {
      expect(
        screen.getByText('该轮次已提升为校准样本且期望不同，未覆盖原样本。'),
      ).toBeTruthy();
    });
  });

  it('带 runId 打开时只请求该运行并显示运行/用例徽标', async () => {
    mockSearchParams.current = new URLSearchParams('runId=run-1');
    mockQueue.mockResolvedValue({
      rows: [
        {
          ...row,
          runId: 'run-1',
          evalCaseId: 'case-a',
        },
      ],
      total: 1,
      done: 0,
      meta: { source: 'run', runId: 'run-1', sampledConversations: 1 },
    });
    wireQueue({
      rows: [{ ...row, runId: 'run-1', evalCaseId: 'case-a' }],
      total: 1,
      done: 0,
      meta: { source: 'run', runId: 'run-1', sampledConversations: 1 },
    });
    render(<AiAnnotationsPage />);

    await waitFor(() => {
      expect(mockQueue).toHaveBeenLastCalledWith('pending', {
        runId: 'run-1',
      });
    });
    expect(screen.getByText(/正在标注运行/)).toBeTruthy();
    expect(screen.getByText('清除运行筛选')).toBeTruthy();
    expect(screen.getByText(/运行 run-1/)).toBeTruthy();
    expect(screen.getByText(/用例 case-a/)).toBeTruthy();
    // 运行作用域忽略流量筛选：页面不再渲染流量下拉。
    expect(screen.queryByText('流量来源')).toBeNull();
    expect(screen.getByText(/运行作用域（忽略流量筛选）/)).toBeTruthy();
  });
});
