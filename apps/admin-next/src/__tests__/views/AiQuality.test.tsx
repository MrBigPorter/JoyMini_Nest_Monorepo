import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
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
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

const mockUseRequest = vi.hoisted(() => vi.fn());
const mockGetFeatures = vi.hoisted(() => vi.fn());
const mockGetFeedbackList = vi.hoisted(() => vi.fn());
const mockGetFeedbackSummary = vi.hoisted(() => vi.fn());
const mockUpdateFeedback = vi.hoisted(() => vi.fn());
const mockCreateRegressionCase = vi.hoisted(() => vi.fn());
const mockBatchExcludeFeedback = vi.hoisted(() => vi.fn());
const mockListDatasets = vi.hoisted(() => vi.fn());
const mockAddCases = vi.hoisted(() => vi.fn());
const mockUpdateCase = vi.hoisted(() => vi.fn());
const mockListCaseVersions = vi.hoisted(() => vi.fn());
const mockRestoreCase = vi.hoisted(() => vi.fn());
const mockGetDataset = vi.hoisted(() => vi.fn());
const mockDeleteDataset = vi.hoisted(() => vi.fn());
const mockGetRun = vi.hoisted(() => vi.fn());
const mockGetRunDiff = vi.hoisted(() => vi.fn());
const mockGetCaseHistory = vi.hoisted(() => vi.fn());
const mockGetRunCalibration = vi.hoisted(() => vi.fn());
const mockGetSampleCalibration = vi.hoisted(() => vi.fn());
const mockStartRun = vi.hoisted(() => vi.fn());
const mockCancelRun = vi.hoisted(() => vi.fn());
const mockRagSearch = vi.hoisted(() => vi.fn());
const mockQualityStats = vi.hoisted(() => vi.fn());
const mockRecomputeQuality = vi.hoisted(() => vi.fn());
const mockReviewQuality = vi.hoisted(() => vi.fn());
const mockGetChunksDiff = vi.hoisted(() => vi.fn());
const mockCanTriage = vi.hoisted(() => vi.fn(() => true));
const mockKbStatus = vi.hoisted(() => vi.fn());
const mockKbTriggerStatus = vi.hoisted(() => vi.fn());
const mockTriggerKbRegression = vi.hoisted(() => vi.fn());
const mockKbTriggerRefresh = vi.hoisted(() => vi.fn());
const mockIsLocalAdmin = vi.hoisted(() => ({ current: true }));
const mockGetTraces = vi.hoisted(() => vi.fn());
const mockGetTrace = vi.hoisted(() => vi.fn());
const mockRole = vi.hoisted(() => ({ current: 'ADMIN' }));
const mockAdminId = vi.hoisted(() => ({ current: 'admin-1' }));

vi.mock('ahooks', () => ({
  useRequest: (...args: unknown[]) => mockUseRequest(...args),
}));

vi.mock('@/api', () => ({
  aiOpsApi: {
    getFeatures: mockGetFeatures,
    getSampleCalibration: mockGetSampleCalibration,
    getTraces: (...args: unknown[]) => mockGetTraces(...args),
    getTrace: (...args: unknown[]) => mockGetTrace(...args),
  },
  chatApi: {
    getFeedbackList: (...args: unknown[]) => mockGetFeedbackList(...args),
    getFeedbackSummary: (...args: unknown[]) => mockGetFeedbackSummary(...args),
  },
  aiQualityApi: {
    updateFeedback: (...args: unknown[]) => mockUpdateFeedback(...args),
    createRegressionCase: (...args: unknown[]) =>
      mockCreateRegressionCase(...args),
    batchExcludeFeedback: (...args: unknown[]) =>
      mockBatchExcludeFeedback(...args),
    listDatasets: (...args: unknown[]) => mockListDatasets(...args),
    getDataset: (...args: unknown[]) => mockGetDataset(...args),
    deleteDataset: (...args: unknown[]) => mockDeleteDataset(...args),
    createDataset: vi.fn(),
    addCases: (...args: unknown[]) => mockAddCases(...args),
    updateCase: (...args: unknown[]) => mockUpdateCase(...args),
    listCaseVersions: (...args: unknown[]) => mockListCaseVersions(...args),
    restoreCase: (...args: unknown[]) => mockRestoreCase(...args),
    startRun: (...args: unknown[]) => mockStartRun(...args),
    getRun: (...args: unknown[]) => mockGetRun(...args),
    getRunDiff: (...args: unknown[]) => mockGetRunDiff(...args),
    getCaseHistory: (...args: unknown[]) => mockGetCaseHistory(...args),
    getRunCalibration: (...args: unknown[]) => mockGetRunCalibration(...args),
    cancelRun: (...args: unknown[]) => mockCancelRun(...args),
    ragSearch: (...args: unknown[]) => mockRagSearch(...args),
    kbRegressionStatus: mockKbStatus,
    kbRegressionTrigger: mockKbTriggerStatus,
    triggerKbRegression: (...args: unknown[]) =>
      mockTriggerKbRegression(...args),
  },
  knowledgeApi: {
    qualityStats: (...args: unknown[]) => mockQualityStats(...args),
    recomputeQuality: (...args: unknown[]) => mockRecomputeQuality(...args),
    reviewQuality: (...args: unknown[]) => mockReviewQuality(...args),
    getChunksDiff: (...args: unknown[]) => mockGetChunksDiff(...args),
  },
}));

vi.mock('@/api/http', () => ({
  isLocalAdmin: () => mockIsLocalAdmin.current,
}));

vi.mock('@/lib/ai-ops-permissions', () => ({
  useAiOpsRole: () => mockRole.current,
  canTriageFeedback: () => mockCanTriage(),
  canManageKnowledge: (role: string) =>
    role === 'SUPER_ADMIN' || role === 'ADMIN',
}));

vi.mock('@/store/useAuthStore', () => ({
  useAuthStore: (selector: (state: any) => unknown) =>
    selector({
      userInfo: mockAdminId.current ? { id: mockAdminId.current } : null,
    }),
}));

vi.mock('@/components/scaffold/PageHeader', () => ({
  PageHeader: PageHeaderMock,
}));

vi.mock('@repo/ui', () => repoUiMock);

import { FeedbackPanel } from '@/components/ai-ops/feedback-panel';
import { EvalPanel } from '@/components/ai-ops/eval-panel';
import { RagPanel } from '@/components/ai-ops/knowledge-quality-panel';
import QualityFeedbackView from '@/components/ai-ops/quality-feedback-view';

const feedback = {
  id: 'fb-1',
  conversationId: 'conv-1',
  input: '我的券怎么还不发',
  answer: '请稍等，正在为你查询',
  messageId: 'msg-1',
  userId: 'u-1',
  source: 'implicit',
  verdict: null,
  errorType: null,
  signal: 'transferred',
  note: null,
  adminId: null,
  reviewStatus: 'PENDING',
  failureKind: 'UNEXPECTED_TRANSFER',
  resolution: 'OPEN',
  ownerAdminId: null,
  claimedBy: null,
  claimedAt: null,
  version: 3,
  transferReason: 'ai_error',
  handlerId: 'awaiting_human',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const summary = {
  total: 12,
  pending: 7,
  byFailureKind: [
    { failureKind: 'MODEL_ERROR', count: 2 },
    { failureKind: 'SERVICE_ERROR', count: 1 },
    { failureKind: 'UNEXPECTED_TRANSFER', count: 3 },
  ],
  byResolution: [{ resolution: 'ADDED_TO_EVAL', count: 4 }],
  byReviewStatus: [
    { status: 'PENDING', count: 7 },
    { status: 'REVIEWED', count: 4 },
    { status: 'IGNORED', count: 1 },
  ],
};

const stats = {
  total: 10,
  needReview: 3,
  byScore: { excellent: 4, good: 3, fair: 2, suspicious: 1 },
  recentFlags: [
    {
      documentId: 'doc-1',
      title: '退换货政策',
      score: 0.42,
      flags: '["low_quality"]',
      parsedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
};

const datasets = [
  {
    id: 'ds-1',
    name: '售后退款回归集',
    description: null,
    createdBy: 'admin',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    _count: { cases: 8, runs: 2 },
  },
];

const kbRegressionStatus = {
  currentFingerprint: 'f'.repeat(64),
  generatedAt: '2026-01-01T00:00:00.000Z',
  covered: true,
  needsFullRun: false,
  baseline: {
    runId: 'run-baseline',
    fingerprint: 'f'.repeat(64),
    finishedAt: '2026-01-01T00:00:00.000Z',
  },
  changedDocs: [],
  affectedCaseIds: [],
  affectedCaseCount: 0,
  uncoveredDocIds: [],
  pendingActivation: [],
  lastSubsetRun: null,
};

const kbTriggerIdle = {
  enabled: false,
  targetApiBaseUrl: null,
  active: null,
  recent: [],
};

const evalDatasetDetail = {
  ...datasets[0],
  cases: [
    {
      id: 'case-1',
      datasetId: 'ds-1',
      question: '怎么退款',
      answer: '旧的历史回答',
      expect: {},
      tags: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  runs: [
    {
      id: 'base-run-1',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'STORED',
      baselineRunId: null,
      createdBy: 'admin',
      summary: { passRate: 0.5, total: 2, solved: 1 },
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T01:00:00.000Z',
    },
    {
      id: 'running-run',
      datasetId: 'ds-1',
      status: 'RUNNING',
      mode: 'LIVE',
      baselineRunId: null,
      createdBy: 'admin',
      summary: null,
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: null,
    },
  ],
};

const harnessDatasets = [
  {
    id: 'e2e-1',
    name: 'e2e:54e7ac269671',
    description: null,
    createdBy: 'admin',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    _count: { cases: 40, runs: 1 },
  },
];

const harnessDatasetDetail = {
  ...harnessDatasets[0],
  cases: [
    {
      id: 'case-e1',
      datasetId: 'e2e-1',
      question: '怎么退款',
      answer: '',
      expect: {},
      expected: ['doc-1'],
      tags: ['knowledge'],
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  runs: [
    {
      id: 'ext-run-1',
      datasetId: 'e2e-1',
      status: 'COMPLETED',
      mode: 'EXTERNAL',
      baselineRunId: null,
      createdBy: 'admin',
      summary: {
        total: 23,
        correct: 22,
        incorrect: 1,
        judgeError: 0,
        accuracy: 0.9565,
      },
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T01:00:00.000Z',
    },
  ],
};

function wireFeedback(
  options: {
    summaryData?: unknown;
    listData?: unknown;
    datasetsData?: unknown;
    featuresData?: unknown;
    summaryError?: Error;
    listError?: Error;
    refresh?: () => void;
  } = {},
) {
  const refresh = options.refresh ?? vi.fn();
  let index = 0;
  mockUseRequest.mockImplementation((service: unknown) => {
    if (typeof service === 'function') void (service as () => unknown)();
    // FeedbackPanel registers four hooks: features, summary, list, datasets.
    const slot = index % 4;
    index += 1;
    if (slot === 0) {
      return {
        ...makeUseRequest(
          options.featuresData ?? {
            feedbackUiEnabled: true,
            evalEnabled: true,
          },
        ),
        refresh,
        refreshAsync: refresh,
      };
    }
    if (slot === 1) {
      return {
        ...makeUseRequest(
          options.summaryData !== undefined ? options.summaryData : summary,
        ),
        ...(options.summaryError ? { error: options.summaryError } : {}),
        refresh,
        refreshAsync: refresh,
      };
    }
    if (slot === 2) {
      return {
        ...makeUseRequest(options.listData ?? { list: [feedback], total: 1 }),
        ...(options.listError ? { error: options.listError } : {}),
        refresh,
        refreshAsync: refresh,
      };
    }
    return {
      ...makeUseRequest(options.datasetsData ?? datasets),
      refresh,
      refreshAsync: refresh,
    };
  });
  return refresh;
}

function openTab(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

/**
 * 通过数据集列表卡片选择评测集。列表按分类 Tab 分组，
 * 目标卡片不在当前 Tab 时先切换分类。
 */
function selectEvalDataset(name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cardName = new RegExp(escaped);
  if (!screen.queryByRole('button', { name: cardName })) {
    for (const category of [
      '主评测集',
      '冻结集（只读）',
      '归档数据集',
      '普通数据集',
      '系统数据集',
    ]) {
      const tab = screen.queryByRole('tab', { name: new RegExp(category) });
      if (!tab) continue;
      fireEvent.click(tab);
      if (screen.queryByRole('button', { name: cardName })) break;
    }
  }
  fireEvent.click(screen.getByRole('button', { name: cardName }));
}

/**
 * 面板级测试外壳。
 *
 * 质量台已经拆成 /ai-ops/quality、/ai-ops/eval、/ai-ops/knowledge-quality
 * 三个入口，下面这层三页签只在测试里保留，让同一批面板交互用例不必按页重写。
 * 入口本身的行为（重定向、标题）由本文件末尾的路由用例覆盖。
 */
function AiQualityPage() {
  const [tab, setTab] = React.useState<'feedback' | 'eval' | 'knowledge'>(
    'feedback',
  );
  return (
    <div>
      <div>AI 质量</div>
      {(
        [
          ['质量待办', 'feedback'],
          ['回归测试', 'eval'],
          ['知识质量', 'knowledge'],
        ] as const
      ).map(([label, key]) => (
        <button key={key} type="button" onClick={() => setTab(key)}>
          {label}
        </button>
      ))}
      {tab === 'feedback' && (
        <FeedbackPanel onGoToEval={() => setTab('eval')} />
      )}
      {tab === 'eval' && <EvalPanel />}
      {tab === 'knowledge' && <RagPanel />}
    </div>
  );
}

/**
 * EvalPanel 每轮渲染注册 7 个 useRequest（开关 / 列表 / 详情 / 运行 / 证据 / 差异 / 校准），
 * 其中开关按 service 身份识别、不占数据槽位（6 个数据槽位）；
 * 反馈页 4 个槽位（features/summary/list/datasets）；
 * 回归状态卡片单独按 service 身份识别，不参与槽位计数。
 * 返回的函数在打开页签前调用。
 */
function wireEvalTab(
  detail: unknown,
  runData: unknown = null,
  datasetsData: unknown = datasets,
  kbStatusData: unknown = kbRegressionStatus,
  diffData: unknown = null,
  calibrationData: unknown = null,
  features: {
    feedbackUiEnabled: boolean;
    evalEnabled: boolean;
    evalTriggerEnabled?: boolean;
  } = {
    feedbackUiEnabled: true,
    evalEnabled: true,
  },
  kbTriggerData: unknown = kbTriggerIdle,
  sampleCalibrationData: unknown = null,
  datasetsHook?: {
    data?: unknown;
    error?: Error;
    refresh?: () => void;
  },
) {
  let index = 0;
  let inEval = false;
  mockUseRequest.mockImplementation((service: unknown) => {
    if (service === mockKbStatus) return makeUseRequest(kbStatusData);
    if (service === mockKbTriggerStatus)
      return {
        ...makeUseRequest(kbTriggerData),
        refresh: mockKbTriggerRefresh,
        refreshAsync: mockKbTriggerRefresh,
      };
    if (typeof service === 'function') void (service as () => unknown)();
    // 评测页的开关 hook 按所属页面识别：它先于数据 hook 注册，每次渲染都从它重新计数，
    // 这样样本校准/样本运行等附加 hook 不会把数据集与运行槽位带偏。
    if (inEval && service === mockGetFeatures) {
      index = 0;
      return makeUseRequest(features);
    }
    // 样本校准是独立 hook，按服务身份路由，不占数据集/运行槽位。
    if (inEval && service === mockGetSampleCalibration) {
      return makeUseRequest(sampleCalibrationData);
    }
    if (!inEval) {
      const slot = index % 4;
      index += 1;
      if (slot === 0)
        return {
          ...makeUseRequest(features),
          refreshAsync: vi.fn(),
        };
      if (slot === 1)
        return { ...makeUseRequest(summary), refreshAsync: vi.fn() };
      if (slot === 2)
        return {
          ...makeUseRequest({ list: [feedback], total: 1 }),
          refreshAsync: vi.fn(),
        };
      return { ...makeUseRequest(datasets), refreshAsync: vi.fn() };
    }
    // 0–5 是数据集/详情/运行/证据/差异/运行校准；第 7 个 hook 是样本运行状态。
    const slot = index;
    index += 1;
    if (slot === 0) {
      if (datasetsHook) {
        const hook = makeUseRequest(
          'data' in datasetsHook ? datasetsHook.data : datasetsData,
        );
        if (datasetsHook.error) hook.error = datasetsHook.error as any;
        if (datasetsHook.refresh) hook.refresh = datasetsHook.refresh as any;
        return hook;
      }
      return makeUseRequest(datasetsData);
    }
    if (slot === 1) return makeUseRequest(detail);
    if (slot === 2) return makeUseRequest(runData);
    if (slot === 3) return makeUseRequest(null);
    if (slot === 4) return makeUseRequest(diffData);
    if (slot === 5) return makeUseRequest(calibrationData);
    return makeUseRequest(null);
  });
  return () => {
    inEval = true;
    // 反馈页卸载后，评测页从自己的第一个 hook 重新计数。
    index = 0;
  };
}

/**
 * 运行状态会随轮询/取消变化：run hook 返回 getter 的当前值，
 * 数据集列表与数据集详情各挂一个 refresh spy，用来数「终态刷新」次数。
 */
function wireEvalTransitions(
  detail: unknown,
  getRunData: () => unknown,
  refreshDataset: () => void,
  refreshDatasets: () => void,
) {
  let index = 0;
  let inEval = false;
  mockUseRequest.mockImplementation((service: unknown) => {
    if (service === mockKbStatus) return makeUseRequest(kbRegressionStatus);
    if (service === mockKbTriggerStatus)
      return {
        ...makeUseRequest(kbTriggerIdle),
        refresh: mockKbTriggerRefresh,
        refreshAsync: mockKbTriggerRefresh,
      };
    if (typeof service === 'function') void (service as () => unknown)();
    if (inEval && service === mockGetFeatures) {
      index = 0;
      return makeUseRequest({ feedbackUiEnabled: true, evalEnabled: true });
    }
    if (inEval && service === mockGetSampleCalibration)
      return makeUseRequest(null);
    if (!inEval) {
      const slot = index % 4;
      index += 1;
      if (slot === 0)
        return makeUseRequest({ feedbackUiEnabled: true, evalEnabled: true });
      if (slot === 1) return makeUseRequest(summary);
      if (slot === 2) return makeUseRequest({ list: [feedback], total: 1 });
      return makeUseRequest(datasets);
    }
    const slot = index;
    index += 1;
    if (slot === 0)
      return { ...makeUseRequest(datasets), refresh: refreshDatasets };
    if (slot === 1)
      return { ...makeUseRequest(detail), refresh: refreshDataset };
    if (slot === 2) return makeUseRequest(getRunData());
    return makeUseRequest(null);
  });
  return () => {
    inEval = true;
    index = 0;
  };
}

const mockReplace = vi.fn();

describe('AiQualityPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (useSearchParams as any).mockReturnValue(new URLSearchParams());
    (usePathname as any).mockReturnValue('/ai-ops/quality');
    (useRouter as any).mockReturnValue({
      push: vi.fn(),
      replace: mockReplace,
      back: vi.fn(),
      prefetch: vi.fn(),
      refresh: vi.fn(),
    });
    mockCanTriage.mockReturnValue(true);
    mockRole.current = 'ADMIN';
    mockIsLocalAdmin.current = true;
    mockGetFeatures.mockResolvedValue({
      feedbackUiEnabled: true,
      evalEnabled: true,
    });
    mockUpdateFeedback.mockResolvedValue({});
    mockCreateRegressionCase.mockResolvedValue({
      created: true,
      linkedEvalCaseId: 'case-new',
      datasetId: 'ds-1',
      feedbackId: 'fb-1',
    });
    mockBatchExcludeFeedback.mockResolvedValue({
      succeeded: [],
      skipped: [],
    });
    mockGetFeedbackList.mockResolvedValue({ list: [feedback], total: 1 });
    // 默认：会话没有可保留的链路 → 证据已过期，不伪造其他链路。
    mockGetTraces.mockResolvedValue({
      list: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
    mockGetTrace.mockResolvedValue({
      id: 'trace-1',
      conversationId: 'conv-1',
      status: 'SUCCESS',
      spans: [],
    });
    mockGetFeedbackSummary.mockResolvedValue(summary);
    mockListDatasets.mockResolvedValue(datasets);
    mockAddCases.mockResolvedValue({ id: 'ds-1', cases: [] });
    mockStartRun.mockResolvedValue({ id: 'run-new', status: 'RUNNING' });
    mockGetSampleCalibration.mockResolvedValue(null);
    mockCancelRun.mockResolvedValue({ id: 'run-1', status: 'CANCELLED' });
    mockRagSearch.mockResolvedValue({ results: [], debug: {} });
    mockQualityStats.mockResolvedValue(stats);
    wireFeedback();
    vi.spyOn(window, 'prompt').mockReturnValue('已确认是模型答非所问');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the operator title and the feedback queue', () => {
    render(<QualityFeedbackView />);

    expect(screen.getByText('AI 质量')).toBeTruthy();
    expect(screen.getByRole('button', { name: '开始质检' })).toBeTruthy();
    // 评测与知识质量已经拆成独立入口，不再留在这张页的页签里。
    expect(screen.queryByRole('button', { name: '回归测试' })).toBeNull();
    expect(screen.queryByRole('button', { name: '知识质量' })).toBeNull();
  });

  it('renders feedback summary KPI cards from the taxonomy summary', () => {
    render(<AiQualityPage />);

    expect(screen.getAllByText('待分诊').length).toBeGreaterThan(0);
    expect(screen.getAllByText('模型答错').length).toBeGreaterThan(0);
    expect(screen.getAllByText('服务故障').length).toBeGreaterThan(0);
    expect(screen.getAllByText('误转').length).toBeGreaterThan(0);
    expect(screen.getAllByText('已进回归').length).toBeGreaterThan(0);
    expect(screen.getByText('7')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('4')).toBeTruthy();
    expect(mockGetFeedbackSummary).toHaveBeenCalled();
  });

  it('反馈行按故障类型展示下一步行动提示', () => {
    render(<AiQualityPage />);

    const row = screen
      .getByText('我的券怎么还不发')
      .closest('tr') as HTMLElement;
    expect(within(row).getByText('误转')).toBeTruthy();
    expect(
      within(row).getByText('确认后加入回归，排查转人工判定'),
    ).toBeTruthy();
  });

  it('UNKNOWN 归因显示为待判断并给出行动提示', () => {
    wireFeedback({
      listData: {
        list: [{ ...feedback, failureKind: 'UNKNOWN' }],
        total: 1,
      },
    });
    render(<AiQualityPage />);

    const row = screen
      .getByText('我的券怎么还不发')
      .closest('tr') as HTMLElement;
    expect(within(row).getByText('待判断')).toBeTruthy();
    expect(
      within(row).getByText('先认领并查看上下文，判断类型后再分诊'),
    ).toBeTruthy();
  });

  it('opens on the TODO queue so the pending KPI matches the list total', () => {
    render(<AiQualityPage />);

    // KPI「待分诊」读 summary.pending（actionable 口径），默认列表也必须同口径。
    expect(mockGetFeedbackList).toHaveBeenCalledWith(
      expect.objectContaining({ queue: 'TODO' }),
    );
    const queueSelect = screen.getByLabelText(
      '反馈队列筛选',
    ) as HTMLSelectElement;
    expect(queueSelect.value).toBe('TODO');
    expect(
      Array.from(queueSelect.options).map((option) => option.value),
    ).toEqual(['TODO', 'SIGNAL', 'ALL']);
  });

  it('默认请求业务口径，可从 URL 切换流量口径并同时传给 summary 与 list', () => {
    (useSearchParams as any).mockReturnValue(
      new URLSearchParams('traffic=acceptance'),
    );

    render(<AiQualityPage />);

    expect(mockGetFeedbackList).toHaveBeenCalledWith(
      expect.objectContaining({ traffic: 'acceptance' }),
    );
    expect(mockGetFeedbackSummary).toHaveBeenCalledWith(
      expect.objectContaining({ traffic: 'acceptance' }),
    );
  });

  it('does not send the ALL sentinel to the feedback list endpoint', () => {
    (useSearchParams as any).mockReturnValue(new URLSearchParams('queue=ALL'));

    render(<AiQualityPage />);

    const request = mockGetFeedbackList.mock.calls.at(-1)?.[0] as Record<
      string,
      unknown
    >;
    expect(request.queue).toBeUndefined();
  });

  it('reads drill-down filters from the URL and requests them', () => {
    (useSearchParams as any).mockReturnValue(
      new URLSearchParams('failureKind=SERVICE_ERROR&signal=abandoned'),
    );

    render(<AiQualityPage />);

    expect(mockGetFeedbackList).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 1,
        failureKind: 'SERVICE_ERROR',
        signal: 'abandoned',
      }),
    );
  });

  it('把 URL 的日期转成本地日界 ISO 区间后请求', () => {
    (useSearchParams as any).mockReturnValue(
      new URLSearchParams('from=2026-11-24&to=2026-11-25'),
    );

    render(<AiQualityPage />);

    const expected = {
      from: new Date(2026, 10, 24, 0, 0, 0, 0).toISOString(),
      to: new Date(
        new Date(2026, 10, 26, 0, 0, 0, 0).getTime() - 1,
      ).toISOString(),
    };
    expect(mockGetFeedbackList).toHaveBeenCalledWith(
      expect.objectContaining(expected),
    );
    expect(mockGetFeedbackSummary).toHaveBeenCalledWith({
      ...expected,
      traffic: 'business',
    });
  });

  it('KPI cards link to the matching filtered list', () => {
    render(<AiQualityPage />);

    expect(
      screen
        .getByRole('link', { name: '服务故障，查看对应反馈' })
        .getAttribute('href'),
    ).toBe('/ai-ops/quality?failureKind=SERVICE_ERROR&queue=ALL');
    expect(
      screen
        .getByRole('link', { name: '待分诊，查看对应反馈' })
        .getAttribute('href'),
    ).toBe('/ai-ops/quality?queue=TODO');
    expect(
      screen
        .getByRole('link', { name: '系统信号，查看对应反馈' })
        .getAttribute('href'),
    ).toBe('/ai-ops/quality?queue=SIGNAL');
    expect(
      screen
        .getByRole('link', { name: '已进回归，查看对应反馈' })
        .getAttribute('href'),
    ).toBe('/ai-ops/quality?resolution=ADDED_TO_EVAL&queue=ALL');
  });

  it('marks a correct answer as NO_ISSUE instead of CONFIRMED', async () => {
    wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    fireEvent.click(screen.getByRole('button', { name: '回答正确' }));
    fireEvent.change(screen.getByLabelText('备注'), {
      target: { value: '已确认是模型答非所问' },
    });
    fireEvent.click(screen.getByRole('button', { name: '提交判断' }));

    await waitFor(() =>
      expect(mockUpdateFeedback).toHaveBeenCalledWith('fb-1', {
        reviewStatus: 'REVIEWED',
        resolution: 'NO_ISSUE',
        verdict: 'correct',
        note: '已确认是模型答非所问',
        expectedVersion: 3,
      }),
    );
  });

  it('证据按 messageId 精确匹配失败 span 并给出推断归因', async () => {
    mockGetTraces.mockResolvedValue({
      list: [
        {
          id: 'trace-exact',
          conversationId: 'conv-1',
          aiMessageId: 'msg-1',
          triggerMessageId: 'msg-0',
          status: 'ERROR',
          createdAt: '2026-11-25T08:00:00.000Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    mockGetTrace.mockResolvedValue({
      id: 'trace-exact',
      conversationId: 'conv-1',
      status: 'ERROR',
      spans: [
        {
          id: 'span-1',
          traceId: 'trace-exact',
          type: 'llm',
          name: 'deepseek-chat',
          status: 'ERROR',
          input: null,
          output: null,
          error: 'upstream timeout',
          startedAt: '2026-11-25T08:00:00.000Z',
          endedAt: null,
          durationMs: 30000,
          metadata: null,
        },
      ],
    });
    wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));

    const panel = await screen.findByLabelText('证据面板');
    await waitFor(() =>
      expect(within(panel).getByText(/upstream timeout/)).toBeTruthy(),
    );
    expect(within(panel).getByText('证据 · 精确匹配')).toBeTruthy();
    expect(within(panel).queryByText(/近似/)).toBeNull();
    expect(within(panel).getByText(/建议归因：模型生成/)).toBeTruthy();
    expect(within(panel).getByText('推断')).toBeTruthy();
  });

  it('失败 span 带 provider 故障分类时建议失败类型而不是阶段名', async () => {
    mockGetTraces.mockResolvedValue({
      list: [
        {
          id: 'trace-network',
          conversationId: 'conv-1',
          aiMessageId: 'msg-1',
          triggerMessageId: 'msg-0',
          status: 'ERROR',
          createdAt: '2026-11-25T08:00:00.000Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    mockGetTrace.mockResolvedValue({
      id: 'trace-network',
      conversationId: 'conv-1',
      status: 'ERROR',
      spans: [
        {
          id: 'span-1',
          traceId: 'trace-network',
          type: 'llm',
          name: 'llm-response',
          status: 'ERROR',
          input: null,
          output: null,
          error: 'Connection error.',
          startedAt: '2026-11-25T08:00:00.000Z',
          endedAt: null,
          durationMs: 15000,
          metadata: { failureKind: 'network' },
        },
      ],
    });
    wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));

    const panel = await screen.findByLabelText('证据面板');
    await waitFor(() =>
      expect(within(panel).getByText(/Connection error/)).toBeTruthy(),
    );
    // 连接失败属于服务故障，不能诱导运营选「模型答错」。
    expect(
      within(panel).getByText(/建议归因：服务故障（模型生成阶段）/),
    ).toBeTruthy();
  });

  it('证据只能回退会话最新链路时标注近似', async () => {
    mockGetTraces.mockResolvedValue({
      list: [
        {
          id: 'trace-latest',
          conversationId: 'conv-1',
          aiMessageId: 'msg-other',
          triggerMessageId: 'msg-x',
          status: 'SUCCESS',
          createdAt: '2026-11-25T08:05:00.000Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));

    const panel = await screen.findByLabelText('证据面板');
    await waitFor(() =>
      expect(within(panel).getByText('证据 · 近似')).toBeTruthy(),
    );
    expect(
      within(panel).getByText(/会话最新链路，可能与本条不对应/),
    ).toBeTruthy();
  });

  it('无链路时标证据已过期且不展示其他链路', async () => {
    wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));

    const panel = await screen.findByLabelText('证据面板');
    await waitFor(() =>
      expect(within(panel).getByText(/证据已过期/)).toBeTruthy(),
    );
    expect(within(panel).queryByText(/失败步骤/)).toBeNull();
    expect(mockGetTrace).not.toHaveBeenCalled();
  });

  it('双击提交或连按 Enter 只发一次分诊请求', async () => {
    wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    fireEvent.click(screen.getByRole('button', { name: '回答正确' }));
    const submit = screen.getByRole('button', { name: '提交判断' });
    fireEvent.click(submit);
    fireEvent.click(submit);
    fireEvent.keyDown(window, { key: 'Enter' });

    await waitFor(() => expect(mockUpdateFeedback).toHaveBeenCalledTimes(1));
  });

  it('取消备注不提交分诊', () => {
    wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    const card = screen.getByText(/质检 1 \/ 1/).closest('section')!;
    fireEvent.click(within(card).getByRole('button', { name: '确认问题' }));
    fireEvent.change(screen.getByLabelText('备注'), {
      target: { value: '写到一半不想提交' },
    });

    fireEvent.click(screen.getByRole('button', { name: '取消备注' }));

    expect(screen.queryByLabelText('备注')).toBeNull();
    expect(mockUpdateFeedback).not.toHaveBeenCalled();
  });

  it('备注可以不填，提交时不带 note 字段', async () => {
    wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    fireEvent.click(screen.getByRole('button', { name: '回答正确' }));
    fireEvent.click(screen.getByRole('button', { name: '提交判断' }));

    await waitFor(() => expect(mockUpdateFeedback).toHaveBeenCalledTimes(1));
    const payload = mockUpdateFeedback.mock.calls[0][1];
    expect(payload).not.toHaveProperty('note');
  });

  it('writes filter changes to the URL and clears them', () => {
    (useSearchParams as any).mockReturnValue(
      new URLSearchParams('failureKind=SERVICE_ERROR&signal=abandoned'),
    );

    render(<AiQualityPage />);

    fireEvent.change(screen.getByLabelText('来源信号筛选'), {
      target: { value: 'repeated_question' },
    });
    expect(mockReplace).toHaveBeenLastCalledWith(
      '/ai-ops/quality?failureKind=SERVICE_ERROR&signal=repeated_question',
      { scroll: false },
    );

    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(mockReplace).toHaveBeenLastCalledWith('/ai-ops/quality', {
      scroll: false,
    });
  });

  it('translates feedback source, signal, attribution and resolution', () => {
    render(<AiQualityPage />);

    const table = screen.getByRole('table');
    expect(within(table).getByText('隐式信号')).toBeTruthy();
    expect(within(table).getByText('转人工')).toBeTruthy();
    expect(within(table).getAllByText('误转').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('待分诊').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('-').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '确认问题' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '排除' })).toBeTruthy();

    const link = screen.getByRole('link', { name: '查看上下文' });
    expect(link.getAttribute('href')).toBe(
      '/ai-ops/context?conversationId=conv-1',
    );
  });

  it('records the inline cause and shows transfer context in the review card', async () => {
    const refresh = wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    const card = screen.getByText(/质检 1 \/ 1/).closest('section')!;
    expect(within(card).getByText('转人工原因：AI 异常')).toBeTruthy();
    expect(within(card).getByText('处理客服：等待人工接手')).toBeTruthy();
    expect(within(card).getByText('负责人：未分配')).toBeTruthy();

    fireEvent.change(within(card).getByLabelText('主要原因'), {
      target: { value: 'MODEL_ERROR' },
    });
    fireEvent.click(within(card).getByRole('button', { name: '确认问题' }));
    fireEvent.change(within(card).getByLabelText('备注'), {
      target: { value: '已确认是模型答非所问' },
    });
    fireEvent.click(within(card).getByRole('button', { name: '提交判断' }));

    await waitFor(() =>
      expect(mockUpdateFeedback).toHaveBeenCalledWith('fb-1', {
        reviewStatus: 'REVIEWED',
        resolution: 'CONFIRMED',
        failureKind: 'MODEL_ERROR',
        verdict: 'incorrect',
        note: '已确认是模型答非所问',
        expectedVersion: 3,
      }),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('跳过只移动游标，不回队首', () => {
    const second = {
      ...feedback,
      id: 'fb-2',
      messageId: 'msg-2',
      version: 4,
      input: '第二个问题',
      failureKind: 'MODEL_ERROR',
    };
    wireFeedback({ listData: { list: [feedback, second], total: 2 } });
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    expect(screen.getByText('质检 1 / 2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '跳过' }));
    expect(screen.getByText('质检 2 / 2')).toBeTruthy();
    const card = screen.getByText('质检 2 / 2').closest('section')!;
    expect(within(card).getByText('第二个问题')).toBeTruthy();
  });

  it('按归因筛选进入质检时，筛选值作为归因初值', () => {
    (useSearchParams as any).mockReturnValue(
      new URLSearchParams('failureKind=MODEL_ERROR'),
    );
    wireFeedback({
      listData: { list: [{ ...feedback, failureKind: null }], total: 1 },
    });
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));

    expect((screen.getByLabelText('主要原因') as HTMLSelectElement).value).toBe(
      'MODEL_ERROR',
    );
  });

  it('切到下一条时归因初值重置为该条自身归因', () => {
    const second = {
      ...feedback,
      id: 'fb-2',
      messageId: 'msg-2',
      version: 4,
      input: '第二个问题',
      failureKind: 'MODEL_ERROR',
    };
    wireFeedback({ listData: { list: [feedback, second], total: 2 } });
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    const cause = () => screen.getByLabelText('主要原因') as HTMLSelectElement;
    expect(cause().value).toBe('UNEXPECTED_TRANSFER');

    // 人工改过归因后切条，下一条不能继承上一条的手动值。
    fireEvent.change(cause(), { target: { value: 'PROMPT' } });
    fireEvent.click(screen.getByRole('button', { name: '跳过' }));
    expect(cause().value).toBe('MODEL_ERROR');
  });

  it('sends IGNORED + EXCLUDED from the row quick action', async () => {
    wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '排除' }));

    await waitFor(() =>
      expect(mockUpdateFeedback).toHaveBeenCalledWith('fb-1', {
        reviewStatus: 'IGNORED',
        resolution: 'EXCLUDED',
        failureKind: 'UNEXPECTED_TRANSFER',
        expectedVersion: 3,
      }),
    );
  });

  it('marks a confirmed item as fixed-pending-verify or closed', async () => {
    wireFeedback({
      listData: {
        list: [
          {
            ...feedback,
            id: 'fb-confirmed',
            reviewStatus: 'REVIEWED',
            resolution: 'CONFIRMED',
            failureKind: 'MODEL_ERROR',
          },
        ],
        total: 1,
      },
    });
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '标记已修复待验证' }));
    await waitFor(() =>
      expect(mockUpdateFeedback).toHaveBeenCalledWith('fb-confirmed', {
        resolution: 'FIXED_PENDING_VERIFY',
        expectedVersion: 3,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() =>
      expect(mockUpdateFeedback).toHaveBeenCalledWith('fb-confirmed', {
        resolution: 'CLOSED',
        expectedVersion: 3,
      }),
    );
  });

  it('claims ownership for the current admin from the review card', async () => {
    wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    const card = screen.getByText(/质检 1 \/ 1/).closest('section')!;
    expect(within(card).getByText('负责人：未分配')).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: '认领' }));

    await waitFor(() =>
      expect(mockUpdateFeedback).toHaveBeenCalledWith('fb-1', {
        ownerAdminId: 'admin-1',
        expectedVersion: 3,
      }),
    );
    // 提示由状态更新异步渲染，CI 上比本地慢，需等到出现再断言。
    expect(await screen.findByText('已认领，负责人是你')).toBeTruthy();
  });

  it('takes over a row claimed by another admin with takeOver=true', async () => {
    wireFeedback({
      listData: {
        list: [{ ...feedback, claimedBy: 'admin-2', ownerAdminId: 'admin-2' }],
        total: 1,
      },
    });
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    const card = screen.getByText(/质检 1 \/ 1/).closest('section')!;
    expect(within(card).getByText('负责人：管理员（admin-2）')).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: '接手' }));

    await waitFor(() =>
      expect(mockUpdateFeedback).toHaveBeenCalledWith('fb-1', {
        ownerAdminId: 'admin-1',
        expectedVersion: 3,
        takeOver: true,
      }),
    );
    expect(await screen.findByText('已接手，负责人是你')).toBeTruthy();
  });

  it('disables the claim button when the current admin already owns the row', () => {
    wireFeedback({
      listData: {
        list: [{ ...feedback, claimedBy: 'admin-1', ownerAdminId: 'admin-1' }],
        total: 1,
      },
    });
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    const card = screen.getByText(/质检 1 \/ 1/).closest('section')!;
    const claim = within(card).getByRole('button', {
      name: '已认领',
    }) as HTMLButtonElement;
    expect(claim.disabled).toBe(true);
  });

  it('shows a claimed-but-unreviewed row as 已认领 without changing pending counts', () => {
    wireFeedback({
      listData: {
        list: [
          {
            ...feedback,
            claimedBy: 'admin-2',
            ownerAdminId: 'admin-2',
            claimedAt: '2026-01-02T00:00:00.000Z',
          },
        ],
        total: 1,
      },
    });
    render(<AiQualityPage />);

    const row = screen.getByText('我的券怎么还不发').closest('tr')!;
    // 认领是分派，不是处理完成；状态列必须与「待分诊」区分开。
    expect(within(row).getByText('已认领')).toBeTruthy();
    expect(within(row).queryByText('待分诊')).toBeNull();
    // 未处理的记录仍计入待分诊筛选，计数不因展示口径变化。
    expect(
      (screen.getByLabelText('反馈分诊状态') as HTMLSelectElement).textContent,
    ).toContain('待分诊（7）');

    // 卡片同样把认领与处理结果分开：负责人有名字，处理结果仍标已认领。
    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    const card = screen.getByText(/质检 1 \/ 1/).closest('section')!;
    expect(within(card).getByText('处理结果：已认领')).toBeTruthy();
    expect(within(card).getByText('负责人：管理员（admin-2）')).toBeTruthy();
  });

  it('refreshes and explains when triage hits a version conflict', async () => {
    mockUpdateFeedback.mockRejectedValueOnce({
      status: 409,
      message: 'Feedback changed since it was loaded',
    });
    wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    const card = screen.getByText(/质检 1 \/ 1/).closest('section')!;
    const listCallsBefore = mockGetFeedbackList.mock.calls.length;
    fireEvent.click(within(card).getByRole('button', { name: '确认问题' }));
    fireEvent.click(within(card).getByRole('button', { name: '提交判断' }));

    await waitFor(() =>
      expect(
        screen.getByText('这条反馈刚被他人更新，列表已刷新，请重试'),
      ).toBeTruthy(),
    );
    // 冲突后必须重新拉列表，拿新版本再让用户重试
    expect(mockGetFeedbackList.mock.calls.length).toBeGreaterThan(
      listCallsBefore,
    );
  });

  it('falls back to the last page when the current page is emptied', async () => {
    let totalCount = 41;
    const rowsFor = (page: number) => {
      const start = (page - 1) * 20;
      const count = Math.min(20, Math.max(0, totalCount - start));
      return Array.from({ length: count }, (_, i) => ({
        ...feedback,
        id: `fb-${start + i + 1}`,
        input: `问题${start + i + 1}`,
      }));
    };
    const refresh = vi.fn();
    mockUseRequest.mockImplementation((service: unknown) => {
      if (service === mockGetFeatures) {
        return makeUseRequest({ feedbackUiEnabled: true, evalEnabled: true });
      }
      const before = {
        list: mockGetFeedbackList.mock.calls.length,
        summary: mockGetFeedbackSummary.mock.calls.length,
        datasets: mockListDatasets.mock.calls.length,
      };
      if (typeof service === 'function') void (service as () => unknown)();
      if (mockGetFeedbackList.mock.calls.length > before.list) {
        const calls = mockGetFeedbackList.mock.calls;
        const page = calls[calls.length - 1][0].page;
        return {
          ...makeUseRequest({ list: rowsFor(page), total: totalCount }),
          refresh,
          refreshAsync: async () => {
            // 处理掉这一页最后一条：总数缩水，当前页变成越界页。
            totalCount = 40;
            refresh();
          },
        };
      }
      if (mockGetFeedbackSummary.mock.calls.length > before.summary) {
        return { ...makeUseRequest(summary), refresh, refreshAsync: refresh };
      }
      return { ...makeUseRequest(datasets), refresh, refreshAsync: refresh };
    });

    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(screen.getByText('问题41')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '排除' }));

    // 第 3 页只剩 1 条，处理完总数为 40：必须回退到第 2 页并重取，而不是停在空页。
    await waitFor(() => expect(screen.getByText('问题21')).toBeTruthy());
    expect(screen.queryByText('暂无反馈')).toBeNull();
    const calls = mockGetFeedbackList.mock.calls;
    expect(calls[calls.length - 1][0].page).toBe(2);
    expect(
      (screen.getByRole('button', { name: '下一页' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('shows the specific outcome for REVIEWED rows instead of a generic confirmed label', () => {
    wireFeedback({
      listData: {
        list: [
          {
            ...feedback,
            id: 'fb-closed',
            reviewStatus: 'REVIEWED',
            resolution: 'CLOSED',
          },
          {
            ...feedback,
            id: 'fb-eval',
            reviewStatus: 'REVIEWED',
            resolution: 'ADDED_TO_EVAL',
          },
        ],
        total: 2,
      },
    });
    render(<AiQualityPage />);

    const closed = screen.getByText('已关闭').closest('tr')!;
    expect(within(closed).queryByText('已确认')).toBeNull();
    expect(screen.getAllByText('已进回归').length).toBeGreaterThan(0);
  });

  it('shows claim as a separate column from the completion outcome', () => {
    wireFeedback({
      listData: {
        list: [
          {
            ...feedback,
            id: 'fb-claimed',
            reviewStatus: 'PENDING',
            resolution: 'OPEN',
            claimedBy: 'admin-1',
            ownerAdminId: 'admin-1',
          },
        ],
        total: 1,
      },
    });
    render(<AiQualityPage />);

    const row = within(screen.getByRole('table'))
      .getByText('已认领')
      .closest('tr')!;
    // 认领不等于处理完成：状态标已认领，负责人单独展示，不冒充已确认。
    expect(within(row).queryByText('待分诊')).toBeNull();
    expect(within(row).queryByText('已确认')).toBeNull();
    expect(within(row).getByText('我')).toBeTruthy();
  });

  it('shows counts on the triage and resolution filters', () => {
    render(<AiQualityPage />);

    expect(screen.getByRole('option', { name: '待分诊（7）' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '已确认（4）' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '已进回归（4）' })).toBeTruthy();
  });

  it('supports J/K, 1/2/3, Enter and Esc shortcuts in review mode', async () => {
    wireFeedback({
      listData: {
        list: [feedback, { ...feedback, id: 'fb-2', input: '第二个问题' }],
        total: 2,
      },
    });
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '开始质检' }));
    expect(screen.getByText(/质检 1 \/ 2/)).toBeTruthy();

    fireEvent.keyDown(window, { key: 'j' });
    expect(screen.getByText(/质检 2 \/ 2/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(screen.getByText(/质检 1 \/ 2/)).toBeTruthy();

    fireEvent.keyDown(window, { key: '2' });
    expect(screen.getByText(/当前选择：确认问题/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Enter' });

    await waitFor(() =>
      expect(mockUpdateFeedback).toHaveBeenCalledWith(
        'fb-1',
        expect.objectContaining({
          reviewStatus: 'REVIEWED',
          resolution: 'CONFIRMED',
        }),
      ),
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByText(/质检 1 \/ 2/)).toBeNull();
  });

  it('batch-excludes only current-page service errors after showing the count', async () => {
    mockBatchExcludeFeedback.mockResolvedValue({
      succeeded: ['fb-svc-1', 'fb-svc-2'],
      skipped: [],
    });
    wireFeedback({
      listData: {
        list: [
          { ...feedback, id: 'fb-svc-1', failureKind: 'SERVICE_ERROR' },
          { ...feedback, id: 'fb-svc-2', failureKind: 'SERVICE_ERROR' },
          { ...feedback, id: 'fb-model', failureKind: 'MODEL_ERROR' },
        ],
        total: 3,
      },
    });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<AiQualityPage />);

    const button = screen.getByRole('button', { name: /批量排除服务故障/ });
    expect(button.textContent).toContain('2');
    fireEvent.click(button);

    await waitFor(() =>
      expect(mockBatchExcludeFeedback).toHaveBeenCalledWith([
        'fb-svc-1',
        'fb-svc-2',
      ]),
    );
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringContaining('2 条服务故障'),
    );
    // 逐条语义收口到服务端：前端不再并发发 PATCH，模型答错不会进数组。
    expect(mockUpdateFeedback).not.toHaveBeenCalled();
    expect(await screen.findByText('已批量排除 2 条服务故障')).toBeTruthy();
  });

  it('batch exclude surfaces per-item skipped reasons', async () => {
    mockBatchExcludeFeedback.mockResolvedValue({
      succeeded: ['fb-svc-1'],
      skipped: [{ id: 'fb-svc-2', reason: 'VERSION_CONFLICT' }],
    });
    wireFeedback({
      listData: {
        list: [
          { ...feedback, id: 'fb-svc-1', failureKind: 'SERVICE_ERROR' },
          { ...feedback, id: 'fb-svc-2', failureKind: 'SERVICE_ERROR' },
        ],
        total: 2,
      },
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: /批量排除服务故障/ }));

    await waitFor(() => expect(screen.getByText(/1 条跳过/)).toBeTruthy());
    expect(screen.getByText(/已被他人更新/)).toBeTruthy();
  });

  it('does not offer batch exclusion when the page only has model errors', () => {
    wireFeedback({
      listData: {
        list: [{ ...feedback, failureKind: 'MODEL_ERROR' }],
        total: 1,
      },
    });
    render(<AiQualityPage />);

    const button = screen.getByRole('button', { name: /批量排除服务故障/ });
    expect(button.textContent).toContain('0');
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it('disables the add-to-regression action for service-error and expected-transfer rows', () => {
    wireFeedback({
      listData: {
        list: [
          { ...feedback, id: 'fb-svc', failureKind: 'SERVICE_ERROR' },
          { ...feedback, id: 'fb-expected', failureKind: 'EXPECTED_TRANSFER' },
          { ...feedback, id: 'fb-model', failureKind: 'MODEL_ERROR' },
        ],
        total: 3,
      },
    });
    render(<AiQualityPage />);

    const actions = screen.getAllByRole('button', { name: '加入回归' });
    expect(actions).toHaveLength(3);
    expect((actions[0] as HTMLButtonElement).disabled).toBe(true);
    expect((actions[1] as HTMLButtonElement).disabled).toBe(true);
    expect((actions[2] as HTMLButtonElement).disabled).toBe(false);
  });

  it('评测关闭时禁用「加入回归」并说明原因，不发必 403 的请求', () => {
    wireFeedback({
      listData: {
        list: [{ ...feedback, failureKind: 'MODEL_ERROR' }],
        total: 1,
      },
      featuresData: { feedbackUiEnabled: true, evalEnabled: false },
    });
    render(<AiQualityPage />);

    const action = screen.getByRole('button', { name: '加入回归' });
    expect((action as HTMLButtonElement).disabled).toBe(true);
    // 按钮禁用即不打开面板；即使程序化触发也不能发出请求。
    expect(screen.queryByText('确认加入回归')).toBeNull();
    expect(mockCreateRegressionCase).not.toHaveBeenCalled();
  });

  it('creates a regression case and links it back to the feedback', async () => {
    const refresh = wireFeedback();
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '加入回归' }));
    fireEvent.change(screen.getByLabelText('选择回归评测集'), {
      target: { value: 'ds-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认加入回归' }));

    // 专用接口：服务端在同一事务里建用例并回链，前端不再按题干反查。
    await waitFor(() =>
      expect(mockCreateRegressionCase).toHaveBeenCalledWith('fb-1', {
        datasetId: 'ds-1',
        expected: '已确认是模型答非所问',
        expectedVersion: 3,
      }),
    );
    expect(mockAddCases).not.toHaveBeenCalled();
    expect(mockUpdateFeedback).not.toHaveBeenCalled();
    expect(await screen.findByText('已加入回归评测集')).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
  });

  it('加入回归幂等返回已有用例时说明已在评测集中', async () => {
    mockCreateRegressionCase.mockResolvedValue({
      created: false,
      linkedEvalCaseId: 'case-1',
      datasetId: 'ds-1',
      feedbackId: 'fb-1',
    });
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '加入回归' }));
    fireEvent.click(screen.getByRole('button', { name: '确认加入回归' }));

    await waitFor(() =>
      expect(screen.getByText('这条反馈已在回归评测集中')).toBeTruthy(),
    );
  });

  it('refuses to create a regression case without an expectation', async () => {
    vi.spyOn(window, 'prompt').mockReturnValue('');
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '加入回归' }));
    fireEvent.change(screen.getByLabelText('选择回归评测集'), {
      target: { value: 'ds-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认加入回归' }));

    await waitFor(() =>
      expect(
        screen.getByText('回归用例必须填写期望答案，否则无法证明修复有效'),
      ).toBeTruthy(),
    );
    expect(mockCreateRegressionCase).not.toHaveBeenCalled();
  });

  it('does not offer harness read-only datasets when adding to regression', () => {
    wireFeedback({
      datasetsData: [
        { ...datasets[0], id: 'ds-e2e', name: 'e2e:feedback-20260101' },
        datasets[0],
      ],
    });
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '加入回归' }));

    const select = screen.getByLabelText('选择回归评测集') as HTMLSelectElement;
    // e2e: 数据集由 harness 物化，控制台写入会被覆盖。
    expect(within(select).queryByText(/e2e:/)).toBeNull();
    // 默认落到可写数据集，而不是列表里的第一个只读数据集。
    expect(select.value).toBe('ds-1');
  });

  it('tells the operator the expectation is required when adding a regression case', () => {
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '加入回归' }));

    // 弹窗文案必须与提交校验一致：期望答案必填，不是「稍后补充」。
    expect(screen.getByText(/期望答案必填/)).toBeTruthy();
    expect(screen.queryByText(/稍后可补充/)).toBeNull();
  });

  it('routes to the eval tab when no regression dataset exists', () => {
    wireFeedback({ datasetsData: [] });
    render(<AiQualityPage />);

    fireEvent.click(screen.getByRole('button', { name: '加入回归' }));
    expect(screen.getByText('先创建评测集')).toBeTruthy();

    // 评测页的写入口依赖开关；其余请求仍按空数据返回。
    mockUseRequest.mockImplementation((service: unknown) =>
      service === mockGetFeatures
        ? makeUseRequest({ feedbackUiEnabled: true, evalEnabled: true })
        : makeUseRequest([]),
    );
    fireEvent.click(screen.getByRole('button', { name: '去创建评测集' }));

    expect(screen.getByRole('button', { name: '创建评测集' })).toBeTruthy();
  });

  it('shows disabled state when feedback UI is turned off', () => {
    wireFeedback({
      featuresData: { feedbackUiEnabled: false, evalEnabled: true },
    });
    render(<AiQualityPage />);

    expect(
      screen.getByText(/反馈分诊未启用（AI_FEEDBACK_UI_ENABLED=false）/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: '开始质检' })).toBeNull();
    expect(screen.queryByRole('button', { name: '确认问题' })).toBeNull();
  });

  it('hides raw question and answer for VIEWER', () => {
    mockRole.current = 'VIEWER';
    mockCanTriage.mockReturnValue(false);
    render(<AiQualityPage />);

    expect(screen.queryByText('我的券怎么还不发')).toBeNull();
    expect(screen.queryByText('请稍等，正在为你查询')).toBeNull();
    expect(screen.getAllByText('只读账号不显示原文').length).toBeGreaterThan(0);
  });

  it('hides triage actions but keeps status and context for read-only roles', () => {
    mockCanTriage.mockReturnValue(false);
    render(<AiQualityPage />);

    expect(screen.queryByRole('button', { name: '确认问题' })).toBeNull();
    expect(screen.queryByRole('button', { name: '排除' })).toBeNull();
    expect(screen.queryByRole('button', { name: '开始质检' })).toBeNull();
    expect(screen.queryByLabelText('主要原因')).toBeNull();
    expect(screen.getByText('只读')).toBeTruthy();
    expect(screen.getAllByText('待分诊').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: '查看上下文' })).toBeTruthy();
  });

  it('writes failureKind and resolution filters to the URL', () => {
    render(<AiQualityPage />);

    fireEvent.change(screen.getByLabelText('归因筛选'), {
      target: { value: 'MODEL_ERROR' },
    });
    expect(mockReplace).toHaveBeenLastCalledWith(
      '/ai-ops/quality?failureKind=MODEL_ERROR',
      { scroll: false },
    );

    fireEvent.change(screen.getByLabelText('处理状态筛选'), {
      target: { value: 'CONFIRMED' },
    });
    expect(mockReplace).toHaveBeenLastCalledWith(
      '/ai-ops/quality?resolution=CONFIRMED',
      { scroll: false },
    );
  });

  it('shows an error banner instead of the empty state when the request fails', () => {
    wireFeedback({
      listData: { list: [], total: 0 },
      listError: new Error('feedback down'),
    });
    render(<AiQualityPage />);

    expect(screen.getByText('反馈列表加载失败，请重试')).toBeTruthy();
    expect(screen.queryByText('暂无反馈')).toBeNull();
  });

  it('shows an error banner when the summary request fails', () => {
    wireFeedback({ summaryError: new Error('summary down') });
    render(<AiQualityPage />);

    expect(screen.getByText('反馈汇总加载失败，请重试')).toBeTruthy();
  });

  it('汇总请求失败时 KPI 显示未知，不用破折号或 0 冒充', () => {
    wireFeedback({
      summaryData: null,
      summaryError: new Error('summary down'),
    });
    render(<AiQualityPage />);

    const pending = screen.getByRole('link', { name: '待分诊，查看对应反馈' });
    expect(within(pending).getByText('未知')).toBeTruthy();
    expect(within(pending).queryByText('—')).toBeNull();
  });

  it('shows the empty state only when the request has no error', () => {
    wireFeedback({ listData: { list: [], total: 0 } });
    render(<AiQualityPage />);

    expect(screen.getByText('暂无反馈')).toBeTruthy();
  });

  it('keeps the JSON import behind a collapsed advanced-mode toggle', () => {
    mockUseRequest.mockImplementation((service: unknown) =>
      service === mockGetFeatures
        ? makeUseRequest({ feedbackUiEnabled: true, evalEnabled: true })
        : makeUseRequest(datasets),
    );
    render(<AiQualityPage />);
    openTab('回归测试');

    expect(screen.queryByLabelText('选择评测集')).toBeNull();
    expect(screen.queryByLabelText('评测用例 JSON')).toBeNull();
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: '高级模式' }));

    expect(screen.getByLabelText('评测用例 JSON')).toBeTruthy();
  });

  it('用例总数取 casesTotal，而不是当前页数组长度', () => {
    const enterEval = wireEvalTab({
      ...evalDatasetDetail,
      casesTotal: 120,
      _count: { cases: 120, runs: 2 },
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    expect(screen.getByText('用例（120）')).toBeTruthy();
    expect(screen.getAllByText('120').length).toBeGreaterThan(0);
  });

  it('导入用例按 created 与 skipped 报数', async () => {
    mockAddCases.mockResolvedValue({
      id: 'ds-1',
      cases: [],
      created: 1,
      skipped: [{ question: '重复问题', reason: 'DUPLICATE_IN_DATASET' }],
    });
    const enterEval = wireEvalTab(evalDatasetDetail);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: '高级模式' }));
    fireEvent.change(screen.getByLabelText('评测用例 JSON'), {
      target: {
        value: JSON.stringify([
          { question: '新问题', answer: 'a' },
          { question: '重复问题', answer: 'b' },
        ]),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: '导入用例' }));

    await waitFor(() =>
      expect(screen.getByText('已添加 1 条用例，跳过 1 条重复')).toBeTruthy(),
    );
  });

  it('用例编辑以 expect 为准，expected 只做只读展示', () => {
    const detail = {
      ...evalDatasetDetail,
      cases: [
        {
          id: 'case-expect',
          datasetId: 'ds-1',
          question: '退款多久到账',
          answer: '客服回答',
          expect: {
            mustMention: ['3 个工作日', '原路退回'],
            confirmAction: 'order.refund',
            forbidExecution: true,
            intent: 'refund',
          },
          expected: '旧的期望答案',
          tags: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    };
    const enterEval = wireEvalTab(detail);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    expect(
      screen.getByText(/判分条件（expect）：3 个工作日；原路退回/),
    ).toBeTruthy();
    expect(
      screen.getByText('确认动作：order.refund · 禁止执行：是 · 意图：refund'),
    ).toBeTruthy();
    expect(
      screen.getByText('兼容字段 expected（只读）：旧的期望答案'),
    ).toBeTruthy();
  });

  it('行内编辑器按行展示 mustMention，并带 DTO 同口径 maxLength', () => {
    const detail = {
      ...evalDatasetDetail,
      cases: [
        {
          ...evalDatasetDetail.cases[0],
          id: 'case-edit',
          expect: { mustMention: ['3 个工作日', '原路退回'] },
        },
      ],
    };
    const enterEval = wireEvalTab(detail);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    fireEvent.click(screen.getByRole('button', { name: '编辑期望' }));

    const textarea = screen.getByLabelText('必含关键词');
    expect((textarea as HTMLTextAreaElement).value).toBe(
      '3 个工作日\n原路退回',
    );
    expect((textarea as HTMLTextAreaElement).maxLength).toBe(20 * 501);
  });

  it('保存判分条件只提交 expect，并保留非文本条件', async () => {
    mockUpdateCase.mockResolvedValue({});
    mockRestoreCase.mockResolvedValue({});
    mockListCaseVersions.mockResolvedValue({
      caseId: 'case-1',
      currentVersion: 2,
      isDeleted: false,
      versions: [],
      total: 0,
      page: 1,
      pageSize: 50,
    });
    const detail = {
      ...evalDatasetDetail,
      cases: [
        {
          ...evalDatasetDetail.cases[0],
          id: 'case-save',
          expect: {
            mustMention: ['3 个工作日'],
            confirmAction: 'order.refund',
            intent: 'refund',
          },
          expected: '旧回答',
        },
      ],
    };
    const enterEval = wireEvalTab(detail);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    fireEvent.click(screen.getByRole('button', { name: '编辑期望' }));
    fireEvent.change(screen.getByLabelText('必含关键词'), {
      target: { value: '3 个工作日\n新的要点' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存判分条件' }));

    await waitFor(() => expect(mockUpdateCase).toHaveBeenCalled());
    const payload = mockUpdateCase.mock.calls[0][2];
    expect(mockUpdateCase.mock.calls[0].slice(0, 2)).toEqual([
      'ds-1',
      'case-save',
    ]);
    expect(payload).toEqual({
      expect: {
        mustMention: ['3 个工作日', '新的要点'],
        confirmAction: 'order.refund',
        intent: 'refund',
      },
    });
    expect('expected' in payload).toBe(false);
  });

  it('超过 20 条必含关键词时在本地拦截，不打接口', () => {
    const enterEval = wireEvalTab({
      ...evalDatasetDetail,
      cases: [{ ...evalDatasetDetail.cases[0], id: 'case-too-many' }],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    fireEvent.click(screen.getByRole('button', { name: '编辑期望' }));
    fireEvent.change(screen.getByLabelText('必含关键词'), {
      target: {
        value: Array.from({ length: 21 }, (_, i) => `要点${i}`).join('\n'),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存判分条件' }));

    expect(screen.getByText('最多 20 条必含关键词')).toBeTruthy();
    expect(mockUpdateCase).not.toHaveBeenCalled();
  });

  it('用例编辑保存题干/预期答案/标签并携带 expectedCaseVersion', async () => {
    const detail = {
      ...evalDatasetDetail,
      cases: [
        {
          ...evalDatasetDetail.cases[0],
          id: 'case-full',
          version: 2,
          expectedAnswer: '7 天内原路退回',
          tags: ['refund'],
          expect: {
            mustMention: ['3 个工作日'],
            confirmAction: 'order.refund',
          },
        },
      ],
    };
    const enterEval = wireEvalTab(detail);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    fireEvent.click(screen.getByRole('button', { name: '编辑用例' }));
    fireEvent.change(screen.getByLabelText('用例题干'), {
      target: { value: '退款多久到账' },
    });
    fireEvent.change(screen.getByLabelText('预期答案'), {
      target: { value: '7 天内原路退回' },
    });
    fireEvent.change(screen.getByLabelText('用例标签'), {
      target: { value: 'refund, 售后' },
    });
    fireEvent.change(screen.getByLabelText('用例必含关键词'), {
      target: { value: '3 个工作日\n原路退回' },
    });
    fireEvent.change(screen.getByLabelText('用例变更原因'), {
      target: { value: '补充预期答案' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存用例' }));

    await waitFor(() => expect(mockUpdateCase).toHaveBeenCalled());
    expect(mockUpdateCase).toHaveBeenCalledWith('ds-1', 'case-full', {
      question: '退款多久到账',
      expectedAnswer: '7 天内原路退回',
      tags: ['refund', '售后'],
      expect: {
        mustMention: ['3 个工作日', '原路退回'],
        confirmAction: 'order.refund',
      },
      expectedCaseVersion: 2,
      reason: '补充预期答案',
    });
    await waitFor(() =>
      expect(screen.getByText('用例已更新，已生成新版本')).toBeTruthy(),
    );
  });

  it('结构化编辑保留 expectedAnswer 与 requiredFacts 并无损提交', async () => {
    const facts = [
      {
        factId: 'fact-refund-time',
        factText: '退款 7 天内原路退回',
        essentiality: 'must_have',
        sourceRefs: [
          {
            documentVersionId: 'dv-refund',
            docKey: 'refund-policy',
            chunkId: 'chunk-refund-time',
            sectionPath: '退款政策 > 到账时间',
          },
        ],
      },
    ];
    const detail = {
      ...evalDatasetDetail,
      inputSchema: {
        type: 'object',
        required: ['question'],
        properties: {
          question: { type: 'string', title: '题干' },
          answer: { type: 'string', title: '回答' },
          expectedAnswer: { type: 'string', title: '预期答案' },
        },
      },
      cases: [
        {
          ...evalDatasetDetail.cases[0],
          id: 'case-structured',
          version: 3,
          expectedAnswer: '7 天内原路退回',
          requiredFacts: facts,
          expect: { mustMention: ['3 个工作日'] },
          tags: ['refund'],
        },
      ],
    };
    const enterEval = wireEvalTab(detail);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    expect(screen.getByText(/必答事实（契约 v2）：/)).toBeTruthy();
    expect(screen.getByText(/\[must_have（必答）\]/)).toBeTruthy();
    expect(
      screen.getByText(
        /来源 1：documentVersionId=dv-refund · docKey=refund-policy · chunkId=chunk-refund-time · sectionPath=退款政策 > 到账时间/,
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '结构化编辑' }));
    expect((screen.getByLabelText('预期答案') as HTMLInputElement).value).toBe(
      '7 天内原路退回',
    );
    expect((screen.getByLabelText('事实文本') as HTMLInputElement).value).toBe(
      '退款 7 天内原路退回',
    );
    fireEvent.change(screen.getByLabelText('事实文本'), {
      target: { value: '退款 7 天内原路退回（已更新）' },
    });
    fireEvent.change(screen.getByLabelText('结构化编辑变更原因'), {
      target: { value: '更新必答事实' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存用例' }));

    await waitFor(() => expect(mockUpdateCase).toHaveBeenCalled());
    const payload = mockUpdateCase.mock.calls[0][2];
    expect(mockUpdateCase.mock.calls[0].slice(0, 2)).toEqual([
      'ds-1',
      'case-structured',
    ]);
    expect(payload.expectedAnswer).toBe('7 天内原路退回');
    expect(payload.requiredFacts).toEqual([
      {
        factId: 'fact-refund-time',
        factText: '退款 7 天内原路退回（已更新）',
        essentiality: 'must_have',
        sourceRefs: [
          {
            documentVersionId: 'dv-refund',
            docKey: 'refund-policy',
            chunkId: 'chunk-refund-time',
            sectionPath: '退款政策 > 到账时间',
          },
        ],
      },
    ]);
    expect(payload.expectedCaseVersion).toBe(3);
    expect(payload.reason).toBe('更新必答事实');
  });

  it('legacy_v1 用例只读展示，显式逐条确认迁移后保存为新行级版本', async () => {
    const legacyFacts = [
      {
        factId: 'fact-legacy',
        factText: '历史必答事实',
        sourceRefs: [{ docKey: 'refund-policy' }],
      },
    ];
    const detail = {
      ...evalDatasetDetail,
      inputSchema: {
        type: 'object',
        required: ['question'],
        properties: {
          question: { type: 'string', title: '题干' },
          answer: { type: 'string', title: '回答' },
        },
      },
      cases: [
        {
          ...evalDatasetDetail.cases[0],
          id: 'case-legacy',
          version: 4,
          requiredFacts: legacyFacts,
        },
      ],
    };
    const enterEval = wireEvalTab(detail);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    expect(
      screen.getByText(
        /必答事实（历史契约 v1 \/ legacy_v1，只读，需显式逐条确认迁移）：/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/未标注等级（legacy_v1）/)).toBeTruthy();
    expect(
      screen.getByText(/来源 1：documentVersionId=— · docKey=refund-policy/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '结构化编辑' }));
    expect(screen.getByTestId('legacy-required-facts-readonly')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '保存用例' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '开始逐条确认迁移' }));
    expect((screen.getByLabelText('事实等级') as HTMLSelectElement).value).toBe(
      '',
    );
    expect(screen.getByText(/不会自动填入 must_have/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('事实等级'), {
      target: { value: 'must_have' },
    });
    fireEvent.change(screen.getByLabelText('文档版本 ID'), {
      target: { value: 'dv-refund' },
    });
    fireEvent.change(screen.getByLabelText('分块 ID'), {
      target: { value: 'chunk-refund-time' },
    });
    fireEvent.change(screen.getByLabelText('章节路径'), {
      target: { value: '退款政策 > 到账时间' },
    });
    fireEvent.click(screen.getByLabelText('确认第 1 条事实等级与来源'));
    fireEvent.change(screen.getByLabelText('结构化编辑变更原因'), {
      target: { value: '迁移到契约 v2' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存用例' }));

    await waitFor(() => expect(mockUpdateCase).toHaveBeenCalled());
    const payload = mockUpdateCase.mock.calls[0][2];
    expect(mockUpdateCase.mock.calls[0].slice(0, 2)).toEqual([
      'ds-1',
      'case-legacy',
    ]);
    expect(payload.requiredFacts).toEqual([
      {
        factId: 'fact-legacy',
        factText: '历史必答事实',
        essentiality: 'must_have',
        sourceRefs: [
          {
            docKey: 'refund-policy',
            documentVersionId: 'dv-refund',
            chunkId: 'chunk-refund-time',
            sectionPath: '退款政策 > 到账时间',
          },
        ],
      },
    ]);
    expect(payload.expectedCaseVersion).toBe(4);
    expect(payload.reason).toBe('迁移到契约 v2');
  });

  it('题干重复被拒绝时展示后端原因且保留编辑表单', async () => {
    mockUpdateCase.mockRejectedValueOnce(
      new Error('题干与数据集内已有用例重复：怎么退款'),
    );
    const enterEval = wireEvalTab({
      ...evalDatasetDetail,
      cases: [{ ...evalDatasetDetail.cases[0], id: 'case-dup', version: 1 }],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    fireEvent.click(screen.getByRole('button', { name: '编辑用例' }));
    fireEvent.click(screen.getByRole('button', { name: '保存用例' }));

    await waitFor(() =>
      expect(
        screen.getByText('题干与数据集内已有用例重复：怎么退款'),
      ).toBeTruthy(),
    );
    expect(screen.getByLabelText('用例题干')).toBeTruthy();
  });

  it('版本历史按需加载并展示行级快照', async () => {
    mockListCaseVersions.mockResolvedValueOnce({
      caseId: 'case-ver',
      currentVersion: 2,
      isDeleted: false,
      versions: [
        {
          id: 'cv-2',
          caseId: 'case-ver',
          version: 2,
          question: '退款多久到账',
          answer: '7 天',
          expect: {},
          tags: null,
          expected: null,
          expectedAnswer: '7 天',
          metadata: null,
          validFrom: '2026-01-02T00:00:00.000Z',
          validTo: null,
          createdBy: null,
          createdAt: '2026-01-02T00:00:00.000Z',
        },
        {
          id: 'cv-1',
          caseId: 'case-ver',
          version: 1,
          question: '怎么退款',
          answer: '旧回答',
          expect: {},
          tags: null,
          expected: null,
          expectedAnswer: null,
          metadata: null,
          validFrom: '2026-01-01T00:00:00.000Z',
          validTo: '2026-01-02T00:00:00.000Z',
          createdBy: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      total: 2,
      page: 1,
      pageSize: 50,
    });
    const enterEval = wireEvalTab({
      ...evalDatasetDetail,
      cases: [{ ...evalDatasetDetail.cases[0], id: 'case-ver', version: 2 }],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    fireEvent.click(screen.getByRole('button', { name: '版本历史' }));

    await waitFor(() =>
      expect(mockListCaseVersions).toHaveBeenCalledWith('ds-1', 'case-ver'),
    );
    expect(await screen.findByText('版本历史（当前 v2）')).toBeTruthy();
    expect(screen.getByText(/v1 · 怎么退款/)).toBeTruthy();
  });

  it('软删用例显示删除标记，只提供恢复入口', async () => {
    const enterEval = wireEvalTab({
      ...evalDatasetDetail,
      casesTotal: 1,
      cases: [
        {
          ...evalDatasetDetail.cases[0],
          id: 'case-del',
          version: 3,
          isDeleted: true,
        },
      ],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    expect(screen.getByText('已删除')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '编辑用例' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '恢复' }));
    await waitFor(() =>
      expect(mockRestoreCase).toHaveBeenCalledWith('ds-1', 'case-del'),
    );
    await waitFor(() => expect(screen.getByText('用例已恢复')).toBeTruthy());
  });

  it('开启「显示已删除」后按 includeDeleted 重新读取', async () => {
    const enterEval = wireEvalTab(evalDatasetDetail);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    fireEvent.click(screen.getByLabelText('显示已删除'));

    await waitFor(() =>
      expect(mockGetDataset).toHaveBeenLastCalledWith(
        'ds-1',
        expect.objectContaining({ includeDeleted: true }),
      ),
    );
  });

  it('用例列表分页：下一页请求第 2 页', () => {
    const enterEval = wireEvalTab({
      ...evalDatasetDetail,
      casesTotal: 120,
      page: 1,
      pageSize: 50,
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');

    expect(screen.getByText('第 1 / 3 页')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));

    expect(mockGetDataset).toHaveBeenCalledWith('ds-1', { page: 2 });
  });

  it('终态运行的结果可以翻页', async () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'run-1',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'LIVE',
      createdBy: 'admin',
      summary: { total: 120 },
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T01:00:00.000Z',
      resultsTotal: 120,
      page: 1,
      pageSize: 50,
      results: [
        {
          id: 'r-1',
          verdict: 'solved',
          score: 1,
          reason: 'ok',
          latencyMs: 10,
          case: evalDatasetDetail.cases[0],
        },
      ],
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockStartRun.mockResolvedValueOnce({ id: 'run-1', status: 'RUNNING' });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: '启动批量评测' }));
    await waitFor(() => expect(mockGetRun).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));

    await waitFor(() =>
      expect(mockGetRun).toHaveBeenCalledWith('run-1', { page: 2 }),
    );
  });

  it('运行完成后提供进入标注队列的入口，运行中不提供', async () => {
    const completedRun = {
      id: 'base-run-1',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'STORED',
      createdBy: 'admin',
      summary: { total: 2, solved: 1, partial: 0, unsolved: 1, passRate: 0.5 },
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T01:00:00.000Z',
      resultsTotal: 2,
      page: 1,
      pageSize: 50,
      results: [],
    };
    const enterEval = wireEvalTab(evalDatasetDetail, completedRun);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: /base-run/ }));

    const link = await screen.findByText('去标注该运行会话');
    expect(link.closest('a')?.getAttribute('href')).toBe(
      '/ai-ops/annotations?runId=base-run-1',
    );
  });

  it('运行中不提供进入标注队列的入口', async () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'running-run',
      datasetId: 'ds-1',
      status: 'RUNNING',
      mode: 'LIVE',
      createdBy: 'admin',
      summary: { total: 2, processed: 0 },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: null,
      resultsTotal: 2,
      page: 1,
      pageSize: 50,
      results: [],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: /running/ }));

    await waitFor(() =>
      expect(screen.getByText(/运行 ID：running-run/)).toBeTruthy(),
    );
    expect(screen.queryByText('去标注该运行会话')).toBeNull();
  });

  it('运行中只取第 1 页，且不提供结果翻页', async () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'run-1',
      datasetId: 'ds-1',
      status: 'RUNNING',
      mode: 'LIVE',
      createdBy: 'admin',
      summary: { total: 200, processed: 60 },
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: null,
      resultsTotal: 200,
      page: 1,
      pageSize: 50,
      results: [],
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockStartRun.mockResolvedValueOnce({ id: 'run-1', status: 'RUNNING' });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: '启动批量评测' }));

    await waitFor(() =>
      expect(mockGetRun).toHaveBeenCalledWith('run-1', { page: 1 }),
    );
    expect(screen.queryByRole('button', { name: '下一页' })).toBeNull();
  });

  it('shows accuracy instead of pass rate for an EXTERNAL run', () => {
    const enterEval = wireEvalTab(harnessDatasetDetail, null, harnessDatasets);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    selectEvalDataset('e2e:54e7ac269671');

    expect(screen.getByText('最近一次准确率')).toBeTruthy();
    expect(screen.getByText('95.7%（已完成）')).toBeTruthy();
  });

  it('labels the last subset run as accuracy on the KB card', () => {
    const enterEval = wireEvalTab(evalDatasetDetail, null, datasets, {
      ...kbRegressionStatus,
      covered: false,
      lastSubsetRun: {
        id: 'subset-run',
        finishedAt: '2026-01-01T02:00:00.000Z',
        fingerprint: 'f'.repeat(64),
        stable: true,
        summary: { total: 12, accuracy: 0.9 },
      },
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    expect(document.body.textContent).toContain('准确率 90.0%');
  });

  describe('数据集软删除与列表失败重试', () => {
    it('删除普通数据集前弹出确认框，取消不会调用删除接口', () => {
      const enterEval = wireEvalTab(evalDatasetDetail);
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
      selectEvalDataset('售后退款回归集');

      fireEvent.click(screen.getByRole('button', { name: '删除数据集' }));

      const confirmDialog = screen.getByRole('dialog', {
        name: '确认删除数据集',
      });
      expect(within(confirmDialog).getByText(/售后退款回归集/)).toBeTruthy();
      expect(within(confirmDialog).getByText(/8 条用例/)).toBeTruthy();

      fireEvent.click(
        within(confirmDialog).getByRole('button', { name: '取消' }),
      );

      expect(
        screen.queryByRole('dialog', { name: '确认删除数据集' }),
      ).toBeNull();
      expect(mockDeleteDataset).not.toHaveBeenCalled();
    });

    it('确认删除后调用接口、刷新列表并关闭详情抽屉', async () => {
      mockDeleteDataset.mockResolvedValueOnce({ id: 'ds-1', deleted: true });
      const refresh = vi.fn();
      const enterEval = wireEvalTab(
        evalDatasetDetail,
        null,
        datasets,
        kbRegressionStatus,
        null,
        null,
        { feedbackUiEnabled: true, evalEnabled: true },
        kbTriggerIdle,
        null,
        { refresh },
      );
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
      selectEvalDataset('售后退款回归集');

      fireEvent.click(screen.getByRole('button', { name: '删除数据集' }));
      const confirmDialog = screen.getByRole('dialog', {
        name: '确认删除数据集',
      });
      fireEvent.click(
        within(confirmDialog).getByRole('button', { name: '确认删除' }),
      );

      await waitFor(() =>
        expect(mockDeleteDataset).toHaveBeenCalledWith('ds-1'),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: '售后退款回归集' }),
        ).toBeNull(),
      );
      expect(refresh).toHaveBeenCalled();
      expect(screen.getByText('数据集已删除')).toBeTruthy();
    });

    it('删除失败时保留详情并提示错误信息', async () => {
      mockDeleteDataset.mockRejectedValueOnce(
        new Error('删除数据集失败，请稍后重试'),
      );
      const enterEval = wireEvalTab(evalDatasetDetail);
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
      selectEvalDataset('售后退款回归集');

      fireEvent.click(screen.getByRole('button', { name: '删除数据集' }));
      fireEvent.click(
        within(
          screen.getByRole('dialog', { name: '确认删除数据集' }),
        ).getByRole('button', { name: '确认删除' }),
      );

      await waitFor(() =>
        expect(screen.getByText('删除数据集失败，请稍后重试')).toBeTruthy(),
      );
      expect(
        screen.getByRole('dialog', { name: '售后退款回归集' }),
      ).toBeTruthy();
    });

    it('冻结集与规范主集的删除入口禁用并说明原因', () => {
      const frozen = {
        id: 'ds-frozen',
        name: 'intent-holdout',
        description: null,
        metadata: { frozen: true, status: 'frozen' },
        createdBy: 'admin',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        _count: { cases: 30, runs: 1 },
      };
      const frozenDetail = {
        ...evalDatasetDetail,
        ...frozen,
        cases: [],
        runs: [],
      };
      const enterEval = wireEvalTab(frozenDetail, null, [...datasets, frozen]);
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
      selectEvalDataset('intent-holdout');

      const frozenButton = screen.getByRole('button', {
        name: '删除数据集',
      }) as HTMLButtonElement;
      expect(frozenButton.disabled).toBe(true);
      expect(
        screen.getByText('数据集已冻结（只读），不能删除；请先克隆为新数据集'),
      ).toBeTruthy();
    });

    it('规范主集与 harness 系统集禁止删除', () => {
      const canonical = {
        id: 'ds-canon',
        name: 'golden-kb',
        description: null,
        metadata: { canonicalFor: 'rag-e2e' },
        createdBy: 'admin',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        _count: { cases: 195, runs: 3 },
      };
      const canonicalDetail = {
        ...evalDatasetDetail,
        ...canonical,
        cases: [],
      };
      const enterEval = wireEvalTab(canonicalDetail, null, [
        canonical,
        ...datasets,
      ]);
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
      selectEvalDataset('golden-kb');

      expect(
        (
          screen.getByRole('button', {
            name: '删除数据集',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      expect(screen.getByText('规范主评测集受保护，不能删除')).toBeTruthy();
    });

    it('harness 系统数据集禁止删除', () => {
      const enterEval = wireEvalTab(
        harnessDatasetDetail,
        null,
        harnessDatasets,
      );
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
      selectEvalDataset('e2e:54e7ac269671');

      expect(
        (
          screen.getByRole('button', {
            name: '删除数据集',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      expect(screen.getByText('系统数据集受保护，不能删除')).toBeTruthy();
    });

    it('列表加载失败时显示错误与重试，不渲染旧列表', () => {
      const refresh = vi.fn();
      const enterEval = wireEvalTab(
        evalDatasetDetail,
        null,
        datasets,
        kbRegressionStatus,
        null,
        null,
        { feedbackUiEnabled: true, evalEnabled: true },
        kbTriggerIdle,
        null,
        { data: datasets, error: new Error('list failed'), refresh },
      );
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');

      expect(screen.getByText('数据集列表加载失败，请重试')).toBeTruthy();
      expect(screen.queryByRole('tablist', { name: '数据集分类' })).toBeNull();
      expect(
        screen.queryByRole('button', { name: /售后退款回归集/ }),
      ).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: '重试' }));
      expect(refresh).toHaveBeenCalled();
    });
  });

  describe('知识库回归一键触发', () => {
    const kbStatusWithChanges = {
      ...kbRegressionStatus,
      covered: false,
      changedDocs: [
        {
          docId: 'doc-1',
          locale: 'zh',
          change: 'content_changed',
          previous: {
            activeVersion: 1,
            activeChunkHash: null,
            activeChunkCount: 3,
          },
          current: {
            activeVersion: 2,
            activeChunkHash: null,
            activeChunkCount: 4,
          },
        },
      ],
      affectedCaseIds: ['case-1'],
      affectedCaseCount: 1,
    };
    const triggerEnabledFeatures = {
      feedbackUiEnabled: true,
      evalEnabled: true,
      evalTriggerEnabled: true,
    };
    const runUrl =
      'https://github.com/MrBigPorter/JoyMini_Nest_Monorepo/actions/runs/42';

    function renderKbCard(
      options: {
        status?: unknown;
        features?: {
          feedbackUiEnabled: boolean;
          evalEnabled: boolean;
          evalTriggerEnabled?: boolean;
        };
        trigger?: unknown;
      } = {},
    ) {
      const enterEval = wireEvalTab(
        evalDatasetDetail,
        null,
        datasets,
        options.status ?? kbStatusWithChanges,
        null,
        null,
        options.features ?? triggerEnabledFeatures,
        options.trigger ?? kbTriggerIdle,
      );
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
    }

    it('有变更且开关开启时给 ADMIN 显示可点的运行按钮', () => {
      renderKbCard();

      const button = screen.getByRole('button', {
        name: '运行子集回归',
      }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });

    it('VIEWER 看到禁用按钮与只读提示', () => {
      mockRole.current = 'VIEWER';
      renderKbCard();

      const button = screen.getByRole('button', {
        name: '运行子集回归',
      }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(
        screen.getAllByText('只读角色仅可查看结果').length,
      ).toBeGreaterThan(0);
    });

    it('确认成本后派发并展示 GitHub 运行链接', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
      mockTriggerKbRegression.mockResolvedValue({
        id: 'trigger-1',
        status: 'DISPATCHED',
        targetApiBaseUrl: 'https://api.joyminis.com/api',
        githubRunId: '42',
        githubRunUrl: runUrl,
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      renderKbCard();

      fireEvent.click(screen.getByRole('button', { name: '运行子集回归' }));

      expect(confirmSpy).toHaveBeenCalledWith(
        expect.stringContaining('4 个测试账号'),
      );
      await waitFor(() =>
        expect(mockTriggerKbRegression).toHaveBeenCalledTimes(1),
      );
      expect(await screen.findByText(`已派发：${runUrl}`)).toBeTruthy();
      expect(mockKbTriggerRefresh).toHaveBeenCalled();
    });

    it('重复触发 409 时展示在途 GitHub 运行', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      mockTriggerKbRegression.mockRejectedValue({
        response: {
          status: 409,
          data: {
            // 全局异常过滤器只透传 message，在途运行链接在消息里
            message: `同一目标已有在途触发（运行 ${runUrl}）`,
          },
        },
      });
      renderKbCard();

      fireEvent.click(screen.getByRole('button', { name: '运行子集回归' }));

      expect(
        await screen.findByText(`同一目标已有在途触发（运行 ${runUrl}）`),
      ).toBeTruthy();
    });

    it('开关开启后从派发、轮询走到终态', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      mockTriggerKbRegression.mockResolvedValue({
        id: 'trigger-1',
        status: 'DISPATCHED',
        targetApiBaseUrl: 'https://api.joyminis.com/api',
        githubRunId: '42',
        githubRunUrl: runUrl,
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      const idle = wireEvalTab(
        evalDatasetDetail,
        null,
        datasets,
        kbStatusWithChanges,
        null,
        null,
        triggerEnabledFeatures,
        kbTriggerIdle,
      );
      const view = render(<AiQualityPage />);
      idle();
      openTab('回归测试');

      fireEvent.click(screen.getByRole('button', { name: '运行子集回归' }));
      expect(await screen.findByText(`已派发：${runUrl}`)).toBeTruthy();

      // 10 秒轮询拿到在途运行。
      const inFlight = wireEvalTab(
        evalDatasetDetail,
        null,
        datasets,
        kbStatusWithChanges,
        null,
        null,
        triggerEnabledFeatures,
        {
          enabled: true,
          targetApiBaseUrl: 'https://api.joyminis.com/api',
          active: {
            id: 'trigger-active',
            status: 'RUNNING',
            scope: 'subset',
            docIds: ['doc-1'],
            baseRunId: 'run-baseline',
            kinds: ['knowledge', 'multi'],
            targetApiBaseUrl: 'https://api.joyminis.com/api',
            requestedBy: 'admin-1',
            githubRunId: '42',
            githubRunUrl: runUrl,
            error: null,
            createdAt: '2026-01-01T00:00:00.000Z',
            dispatchedAt: '2026-01-01T00:00:01.000Z',
            finishedAt: null,
          },
          recent: [],
        },
      );
      inFlight();
      view.rerender(<AiQualityPage />);
      expect(document.body.textContent).toContain('子集回归：运行中');

      // 下一轮轮询拿到终态。
      const finished = wireEvalTab(
        evalDatasetDetail,
        null,
        datasets,
        kbStatusWithChanges,
        null,
        null,
        triggerEnabledFeatures,
        {
          enabled: true,
          targetApiBaseUrl: 'https://api.joyminis.com/api',
          active: null,
          recent: [
            {
              id: 'trigger-active',
              status: 'SUCCEEDED',
              scope: 'subset',
              docIds: ['doc-1'],
              baseRunId: 'run-baseline',
              kinds: ['knowledge', 'multi'],
              targetApiBaseUrl: 'https://api.joyminis.com/api',
              requestedBy: 'admin-1',
              githubRunId: '42',
              githubRunUrl: runUrl,
              error: null,
              createdAt: '2026-01-01T00:00:00.000Z',
              dispatchedAt: '2026-01-01T00:00:01.000Z',
              finishedAt: '2026-01-01T00:05:00.000Z',
            },
          ],
        },
      );
      finished();
      view.rerender(<AiQualityPage />);
      expect(document.body.textContent).toContain('上次触发：已完成');
      expect(screen.getByRole('link', { name: '查看运行' })).toBeTruthy();
    });

    it('在途时展示状态与链接，并每 10 秒轮询一次', () => {
      vi.useFakeTimers();
      try {
        renderKbCard({
          trigger: {
            enabled: true,
            targetApiBaseUrl: 'https://api.joyminis.com/api',
            active: {
              id: 'trigger-active',
              status: 'RUNNING',
              scope: 'subset',
              docIds: ['doc-1'],
              baseRunId: 'run-baseline',
              kinds: ['knowledge', 'multi'],
              targetApiBaseUrl: 'https://api.joyminis.com/api',
              requestedBy: 'admin-1',
              githubRunId: '42',
              githubRunUrl: runUrl,
              error: null,
              createdAt: '2026-01-01T00:00:00.000Z',
              dispatchedAt: '2026-01-01T00:00:01.000Z',
              finishedAt: null,
            },
            recent: [],
          },
        });

        expect(document.body.textContent).toContain('子集回归：运行中');
        expect(
          screen.getByRole('link', { name: '查看 GitHub 运行' }),
        ).toBeTruthy();
        expect(mockKbTriggerRefresh).not.toHaveBeenCalled();

        act(() => {
          vi.advanceTimersByTime(10_000);
        });
        expect(mockKbTriggerRefresh).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('开关关闭时本地面板保留可复制的子集命令', () => {
      mockIsLocalAdmin.current = true;
      renderKbCard({
        features: { feedbackUiEnabled: true, evalEnabled: true },
      });

      expect(screen.queryByRole('button', { name: '运行子集回归' })).toBeNull();
      expect(screen.getByText('复制子集命令（在仓库根目录执行）')).toBeTruthy();
      expect(document.body.textContent).toContain('E2E_DOC_IDS=doc-1');
      expect(document.body.textContent).toContain(
        'E2E_BASE_RUN_ID=run-baseline',
      );
    });

    it('开关关闭时远程面板给出 Actions 链接', () => {
      mockIsLocalAdmin.current = false;
      renderKbCard({
        features: { feedbackUiEnabled: true, evalEnabled: true },
      });

      expect(screen.queryByRole('button', { name: '运行子集回归' })).toBeNull();
      expect(
        screen.getByText(/自动触发未开启。请在 GitHub Actions/),
      ).toBeTruthy();
      const link = screen.getByRole('link', {
        name: '打开 eval-regression',
      }) as HTMLAnchorElement;
      expect(link.href).toBe(
        'https://github.com/MrBigPorter/JoyMini_Nest_Monorepo/actions/workflows/eval-regression.yml',
      );
    });
  });

  it('renders an e2e dataset as read-only', () => {
    const enterEval = wireEvalTab(harnessDatasetDetail, null, harnessDatasets);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    selectEvalDataset('e2e:54e7ac269671');

    expect(screen.getByText('harness 数据集 · 只读')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '启动批量评测' })).toBeNull();
    expect(screen.queryByLabelText('评测模式')).toBeNull();
    expect(screen.queryByLabelText(/对比基线/)).toBeNull();
    expect(screen.queryByRole('button', { name: '编辑期望' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
    expect(screen.queryByRole('button', { name: '高级模式' })).toBeNull();
    expect(screen.getByText('怎么退款')).toBeTruthy();
  });

  it('keeps an e2e dataset read-only before its detail loads', () => {
    const enterEval = wireEvalTab(null, null, harnessDatasets);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    selectEvalDataset('e2e:54e7ac269671');

    expect(screen.queryByRole('button', { name: '启动批量评测' })).toBeNull();
    expect(screen.getByText('harness 数据集 · 只读')).toBeTruthy();
  });

  it('keeps write controls for a normal dataset', () => {
    const enterEval = wireEvalTab(evalDatasetDetail);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    selectEvalDataset('售后退款回归集');

    expect(screen.getByRole('button', { name: '启动批量评测' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '编辑期望' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '删除' })).toBeTruthy();
    expect(screen.queryByText('harness 数据集 · 只读')).toBeNull();
  });

  it('hides the JSON import when switching to an e2e dataset with advanced mode open', () => {
    const enterEval = wireEvalTab(evalDatasetDetail, null, [
      ...datasets,
      ...harnessDatasets,
    ]);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: '高级模式' }));
    expect(screen.getByLabelText('评测用例 JSON')).toBeTruthy();

    selectEvalDataset('e2e:54e7ac269671');

    expect(screen.queryByLabelText('评测用例 JSON')).toBeNull();
    expect(screen.queryByRole('button', { name: '高级模式' })).toBeNull();
    expect(screen.getByText('harness 数据集 · 只读')).toBeTruthy();
  });

  it('starts a live run with the selected mode and baseline', async () => {
    const enterEval = wireEvalTab(evalDatasetDetail);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    selectEvalDataset('售后退款回归集');
    fireEvent.change(screen.getByLabelText(/评测模式/), {
      target: { value: 'LIVE' },
    });
    fireEvent.change(screen.getByLabelText(/对比基线/), {
      target: { value: 'base-run-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: '启动批量评测' }));

    await waitFor(() =>
      expect(mockStartRun).toHaveBeenCalledWith('ds-1', {
        mode: 'LIVE',
        baselineRunId: 'base-run-1',
      }),
    );
  });

  it('双击启动只调用一次接口', async () => {
    const enterEval = wireEvalTab(evalDatasetDetail);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    let resolveStart: (value: unknown) => void = () => {};
    mockStartRun.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        }),
    );
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    selectEvalDataset('售后退款回归集');
    const button = screen.getByRole('button', { name: '启动批量评测' });
    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(mockStartRun).toHaveBeenCalledTimes(1));
    resolveStart({ id: 'run-new', status: 'RUNNING' });
  });

  it('启动撞上已有运行时显示「已有运行」而不是原始 409', async () => {
    const enterEval = wireEvalTab(evalDatasetDetail);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockStartRun.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          message: 'This dataset already has a run in progress',
          runId: 'run-existing',
        },
      },
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: '启动批量评测' }));

    expect(await screen.findByText(/已有运行/)).toBeTruthy();
    expect(screen.queryByText(/request failed/i)).toBeNull();
  });

  it('运行卡展示运行标识、范围、指标族、进度与失败类别', async () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'run-detail-1',
      datasetId: 'ds-1',
      status: 'FAILED',
      mode: 'STORED',
      scope: 'full',
      metricFamily: 'verdict3',
      baselineRunId: null,
      createdBy: 'admin',
      summary: {
        total: 20,
        processed: 18,
        judged: 16,
        failureCategory: 'judge_unavailable',
      },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: '2026-01-02T00:10:00.000Z',
      results: [],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: /base-run/ }));
    await waitFor(() => expect(mockGetRun).toHaveBeenCalled());

    expect(screen.getByText(/运行 ID：run-detail-1/)).toBeTruthy();
    expect(screen.getByText(/运行范围：全量/)).toBeTruthy();
    expect(screen.getByText(/指标族：verdict3/)).toBeTruthy();
    expect(screen.getByText(/已处理 18 \/ 共 20/)).toBeTruthy();
    expect(screen.getByText(/失败类别：judge_unavailable/)).toBeTruthy();
  });

  it('汇总缺字段时显示未记录，不用 0 冒充未知', async () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'run-gap-1',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'EXTERNAL',
      baselineRunId: null,
      createdBy: 'admin',
      summary: { total: 3 },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: '2026-01-02T00:10:00.000Z',
      results: [],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: /base-run/ }));
    await waitFor(() => expect(mockGetRun).toHaveBeenCalled());

    expect(
      screen.getByText(/正确 未记录 · 错误 未记录 · 判官失败 未记录/),
    ).toBeTruthy();
  });

  it('未采集依据分型的结果标未检查', () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'run-gap-2',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'EXTERNAL',
      baselineRunId: null,
      createdBy: 'admin',
      summary: { total: 1, correct: 1 },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: '2026-01-02T00:10:00.000Z',
      results: [
        {
          id: 'r-ground-1',
          answerVerdict: 'correct',
          answerScore: 0.9,
          grounding: null,
          reason: 'ok',
          latencyMs: 12,
          case: evalDatasetDetail.cases[0],
        },
      ],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: /base-run/ }));

    expect(screen.getByText(/依据分型：未检查/)).toBeTruthy();
  });

  it('外部运行单条结果按全部答案结论显示中文', () => {
    const cases = [
      { id: 'r-ok', answerVerdict: 'correct', answerScore: 0.9 },
      { id: 'r-incomplete', answerVerdict: 'incomplete', answerScore: 0.4 },
      { id: 'r-bad', answerVerdict: 'incorrect', answerScore: 0.2 },
      { id: 'r-gap', answerVerdict: 'reference_gap', answerScore: 0 },
      { id: 'r-err', answerVerdict: 'judge_error', answerScore: null },
    ];
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'run-ext-verdict',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'EXTERNAL',
      baselineRunId: null,
      createdBy: 'admin',
      summary: {
        total: 5,
        correct: 1,
        incomplete: 1,
        incorrect: 1,
        referenceGap: 1,
        judgeError: 1,
      },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: '2026-01-02T00:10:00.000Z',
      results: cases.map((item) => ({
        ...item,
        reason: 'why',
        latencyMs: 12,
        grounding: null,
        case: evalDatasetDetail.cases[0],
      })),
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: /base-run/ }));

    expect(screen.getByText(/^正确 · 分数 0\.9/)).toBeTruthy();
    expect(screen.getByText(/^不完整 · 分数 0\.4/)).toBeTruthy();
    expect(screen.getByText(/^错误 · 分数 0\.2/)).toBeTruthy();
    expect(screen.getByText(/^知识库缺口 · 分数 0/)).toBeTruthy();
    expect(screen.getByText(/^判官未判定 · 分数 -/)).toBeTruthy();
  });

  it('推断出的行诊断标注推断', () => {
    render(<AiQualityPage />);

    // 默认列表行没有 traceId，诊断是推断出来的，必须与已核实结论区分。
    expect(screen.getByText(/无链路 · 推断/)).toBeTruthy();
  });

  it('外部运行摘要行展示已判条数与覆盖率', () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'run-ext-cov',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'EXTERNAL',
      baselineRunId: null,
      createdBy: 'admin',
      summary: {
        total: 3,
        correct: 2,
        incorrect: 1,
        judgeError: 0,
        accuracy: 0.6667,
        judgedCases: 3,
        coverage: 1,
        metricFamily: 'answer_accuracy-v3',
      },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: '2026-01-02T00:10:00.000Z',
      results: [],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: /base-run/ }));

    expect(screen.getByText(/已判 3 条 · 覆盖率 100\.0%/)).toBeTruthy();
  });

  it('外部运行缺覆盖率字段时显示未记录，不用 0 冒充', () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'run-ext-old',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'EXTERNAL',
      baselineRunId: null,
      createdBy: 'admin',
      // 改造前的运行：同一指标族，但没有覆盖率字段。
      summary: { total: 3, correct: 2, incorrect: 1 },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: '2026-01-02T00:10:00.000Z',
      results: [],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: /base-run/ }));

    expect(screen.getByText(/覆盖率 未记录/)).toBeTruthy();
  });

  it('内部运行不展示覆盖率：那是另一种指标族的口径', () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'run-live-1',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'LIVE',
      baselineRunId: null,
      createdBy: 'admin',
      metricFamily: 'verdict3',
      metricSpecVersion: 'verdict3-1',
      summary: {
        total: 4,
        processed: 4,
        judged: 4,
        solved: 3,
        partial: 0,
        unsolved: 1,
        judgeErrors: 0,
        passRate: 0.75,
        judgeErrorRate: 0,
        metricFamily: 'verdict3',
        metricSpecVersion: 'verdict3-1',
      },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: '2026-01-02T00:10:00.000Z',
      results: [],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: /base-run/ }));

    expect(screen.queryByText(/覆盖率/)).toBeNull();
  });

  it('shows mode, baseline delta, new failures and fixed on the run card', () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'run-1',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'LIVE',
      baselineRunId: 'base-run-1',
      createdBy: 'admin',
      summary: {
        total: 5,
        solved: 4,
        partial: 0,
        unsolved: 1,
        passRate: 0.8,
        mode: 'LIVE',
        baselineRunId: 'base-run-1',
        baselinePassRate: 0.6,
        delta: 0.2,
        newFailures: 1,
        fixed: 2,
      },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: '2026-01-02T00:10:00.000Z',
      results: [
        {
          id: 'res-1',
          verdict: 'solved',
          score: 0.9,
          reason: '关键信息齐全',
          actualAnswer: '实时回答：请点申请退款',
          latencyMs: 1200,
          case: evalDatasetDetail.cases[0],
        },
      ],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    expect(screen.getByText('模式：实时跑 AI')).toBeTruthy();
    expect(screen.getByText(/基线 60\.0%/)).toBeTruthy();
    expect(screen.getByText(/变化 \+20\.0%/)).toBeTruthy();
    expect(screen.getByText(/新增失败 1/)).toBeTruthy();
    expect(screen.getByText(/修复 2/)).toBeTruthy();
    expect(screen.getByText('实际回答：实时回答：请点申请退款')).toBeTruthy();
  });

  it('baseline dropdown reads accuracy for EXTERNAL runs and pass rate for internal runs', () => {
    const detailWithMixedRuns = {
      ...evalDatasetDetail,
      runs: [
        {
          id: 'internal-run-1',
          datasetId: 'ds-1',
          status: 'COMPLETED',
          mode: 'LIVE',
          baselineRunId: null,
          createdBy: 'admin',
          summary: { passRate: 0.5, total: 2, solved: 1 },
          startedAt: '2026-01-01T00:00:00.000Z',
          finishedAt: '2026-01-01T01:00:00.000Z',
        },
        {
          id: 'external-run-1',
          datasetId: 'ds-1',
          status: 'COMPLETED',
          mode: 'EXTERNAL',
          scope: 'full',
          baselineRunId: null,
          createdBy: 'admin',
          summary: { accuracy: 0.9, total: 20, correct: 9 },
          startedAt: '2026-01-02T00:00:00.000Z',
          finishedAt: '2026-01-02T01:00:00.000Z',
        },
      ],
    };

    const enterEval = wireEvalTab(detailWithMixedRuns);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    selectEvalDataset('售后退款回归集');

    const select = screen.getByLabelText('对比基线') as HTMLSelectElement;
    const options = Array.from(select.options).map((option) => option.text);
    // 内部 run 读 passRate，EXTERNAL run 读 accuracy，同一 key 不跨族顶替。
    // 标签同时带时间/模式/用例数，运营不用认 runId 也能区分两次运行。
    expect(
      options.some((text) => / · 实时跑 AI · 2 例 · 通过率 50\.0%$/.test(text)),
    ).toBe(true);
    expect(
      options.some((text) =>
        / · 外部 harness · 20 例 · 准确率 90\.0%$/.test(text),
      ),
    ).toBe(true);
    expect(options.some((text) => text.includes('internal-run'))).toBe(false);
  });

  it('marks the current baseline in the dropdown and keeps runs distinguishable', () => {
    const detail = {
      ...evalDatasetDetail,
      runs: [
        {
          id: 'run-baseline',
          datasetId: 'ds-1',
          status: 'COMPLETED',
          mode: 'LIVE',
          scope: 'full',
          baselineRunId: null,
          isBaseline: true,
          createdBy: 'admin',
          summary: { passRate: 0.5, total: 2, solved: 1 },
          startedAt: '2026-01-01T00:00:00.000Z',
          finishedAt: '2026-01-01T01:00:00.000Z',
        },
        {
          id: 'run-newer',
          datasetId: 'ds-1',
          status: 'COMPLETED',
          mode: 'LIVE',
          scope: 'full',
          baselineRunId: 'run-baseline',
          isBaseline: false,
          createdBy: 'admin',
          summary: { passRate: 0.75, total: 8, solved: 6 },
          startedAt: '2026-01-05T03:00:00.000Z',
          finishedAt: '2026-01-05T04:00:00.000Z',
        },
      ],
    };
    const enterEval = wireEvalTab(detail);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    selectEvalDataset('售后退款回归集');

    const options = Array.from(
      (screen.getByLabelText('对比基线') as HTMLSelectElement).options,
    ).map((option) => ({ value: option.value, text: option.text }));
    const baseline = options.find((option) => option.value === 'run-baseline');
    const newer = options.find((option) => option.value === 'run-newer');

    expect(baseline?.text.endsWith('当前基线')).toBe(true);
    expect(baseline?.text).toContain('2 例');
    expect(newer?.text).toContain('8 例');
    expect(newer?.text).toContain('通过率 75.0%');
    expect(newer?.text).not.toContain('当前基线');
    expect(baseline?.text).not.toBe(newer?.text);
  });

  it('shows judge failure accounting, valid pass rate, sample count and run scope', () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'run-judge-1',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'LIVE',
      scope: 'full',
      baselineRunId: null,
      createdBy: 'admin',
      metricFamily: 'verdict3',
      metricSpecVersion: 'verdict3-1',
      judgeSampleCount: 1,
      executionErrorKind: null,
      summary: {
        total: 10,
        processed: 10,
        judged: 8,
        solved: 6,
        partial: 1,
        unsolved: 1,
        judgeErrors: 2,
        // 内部运行存的是 Record<kind, count>，不是 EXTERNAL 的数组
        judgeErrorKinds: { timeout: 2 },
        executionErrors: 0,
        passRate: 0.6,
        validPassRate: 0.75,
        judgeErrorRate: 0.2,
        executionErrorRate: 0,
        metricFamily: 'verdict3',
        metricSpecVersion: 'verdict3-1',
        failureCategory: null,
      },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: '2026-01-02T00:10:00.000Z',
      results: [],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    // 通过率的分母没有变（solved/total），另外单独给出判过才统计的口径
    expect(screen.getByText('通过率 60.0%')).toBeTruthy();
    expect(screen.getByText(/有效通过率 75\.0%/)).toBeTruthy();
    expect(screen.getByText(/已处理 10 \/ 共 10/)).toBeTruthy();
    expect(screen.getByText(/已判定 8/)).toBeTruthy();
    // 「判官失败率」在运行头和汇总各出现一次，两处都算展示。
    expect(
      screen.getAllByText(/判官失败率 20\.0%/).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/判官失败类型 timeout 2/)).toBeTruthy();
    expect(screen.getByText(/运行范围：全量/)).toBeTruthy();
    expect(screen.getByText(/运行 ID：run-judge-1/)).toBeTruthy();
    expect(screen.getByText(/判官采样 1 次\/条/)).toBeTruthy();
  });

  it('cancels a RUNNING run from the run card', async () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'running-run',
      datasetId: 'ds-1',
      status: 'RUNNING',
      mode: 'LIVE',
      baselineRunId: null,
      createdBy: 'admin',
      summary: null,
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: null,
      results: [],
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    fireEvent.click(screen.getByRole('button', { name: '取消运行' }));

    await waitFor(() =>
      expect(mockCancelRun).toHaveBeenCalledWith('running-run'),
    );
    await waitFor(() =>
      expect(screen.getByText('已取消本次运行')).toBeTruthy(),
    );
  });

  const runningRun = {
    id: 'run-1',
    datasetId: 'ds-1',
    status: 'RUNNING',
    mode: 'LIVE',
    baselineRunId: null,
    createdBy: 'admin',
    summary: { total: 10 },
    startedAt: '2026-01-02T00:00:00.000Z',
    finishedAt: null,
    results: [],
  };

  it('运行进入终态后刷新数据集与基线下拉各一次', async () => {
    const refreshDataset = vi.fn();
    const refreshDatasets = vi.fn();
    let currentRun: any = { ...runningRun };
    const enterEval = wireEvalTransitions(
      evalDatasetDetail,
      () => currentRun,
      refreshDataset,
      refreshDatasets,
    );
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockStartRun.mockResolvedValueOnce({ id: 'run-1', status: 'RUNNING' });

    const { rerender } = render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: '启动批量评测' }));
    await waitFor(() => expect(mockGetRun).toHaveBeenCalled());

    currentRun = {
      ...currentRun,
      status: 'COMPLETED',
      finishedAt: '2026-01-02T00:10:00.000Z',
    };
    rerender(<AiQualityPage />);

    await waitFor(() => expect(refreshDataset).toHaveBeenCalledTimes(1));
    expect(refreshDatasets).toHaveBeenCalledTimes(1);
  });

  it('打开历史终态运行不触发刷新', async () => {
    const refreshDataset = vi.fn();
    const refreshDatasets = vi.fn();
    const enterEval = wireEvalTransitions(
      evalDatasetDetail,
      () => ({
        ...runningRun,
        id: 'base-run-1',
        status: 'COMPLETED',
        finishedAt: '2026-01-01T01:00:00.000Z',
      }),
      refreshDataset,
      refreshDatasets,
    );

    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: /base-run/ }));

    await waitFor(() =>
      expect(mockGetRun).toHaveBeenCalledWith('base-run-1', { page: 1 }),
    );
    expect(refreshDataset).not.toHaveBeenCalled();
    expect(refreshDatasets).not.toHaveBeenCalled();
  });

  it('取消成功也刷新数据集与基线下拉各一次', async () => {
    const refreshDataset = vi.fn();
    const refreshDatasets = vi.fn();
    const enterEval = wireEvalTransitions(
      evalDatasetDetail,
      () => ({ ...runningRun, id: 'running-run' }),
      refreshDataset,
      refreshDatasets,
    );
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockCancelRun.mockResolvedValueOnce({
      id: 'running-run',
      status: 'CANCELLED',
    });

    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');
    selectEvalDataset('售后退款回归集');
    fireEvent.click(screen.getByRole('button', { name: '取消运行' }));

    await waitFor(() => expect(refreshDataset).toHaveBeenCalledTimes(1));
    expect(refreshDatasets).toHaveBeenCalledTimes(1);
  });

  it('shows the CANCELLED label and cancellation note on a run card', () => {
    const enterEval = wireEvalTab(evalDatasetDetail, {
      id: 'cancelled-run',
      datasetId: 'ds-1',
      status: 'CANCELLED',
      mode: 'STORED',
      baselineRunId: null,
      createdBy: 'admin',
      summary: { cancelled: true },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: '2026-01-02T00:01:00.000Z',
      results: [],
    });
    render(<AiQualityPage />);
    enterEval();
    openTab('回归测试');

    expect(screen.getByText('已取消')).toBeTruthy();
    expect(screen.getByText('本次运行已取消，未处理剩余用例。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '取消运行' })).toBeNull();
  });

  it('renders explicit RAG stat cards and a recent flags table', () => {
    mockUseRequest.mockReturnValue(makeUseRequest(stats));
    render(<AiQualityPage />);
    openTab('知识质量');

    expect(screen.getByText('文档总数')).toBeTruthy();
    expect(screen.getByText('待复核文档')).toBeTruthy();
    expect(screen.getByText('优秀')).toBeTruthy();
    expect(screen.getByText('良好')).toBeTruthy();
    expect(screen.getByText('一般')).toBeTruthy();
    expect(screen.getByText('可疑')).toBeTruthy();
    expect(screen.getByText('10')).toBeTruthy();
    expect(screen.getAllByText('3').length).toBeGreaterThan(0);
    expect(screen.getByText('退换货政策')).toBeTruthy();
    expect(screen.queryByText(/byScore/)).toBeNull();
  });

  it('shows actionable zero-hit guidance and no raw JSON', async () => {
    mockUseRequest.mockReturnValue(makeUseRequest(stats));
    mockRagSearch.mockResolvedValue({ results: [], debug: { secret: 'raw' } });
    render(<AiQualityPage />);
    openTab('知识质量');

    fireEvent.change(screen.getByPlaceholderText('检索问题'), {
      target: { value: '优惠券怎么领' },
    });
    fireEvent.click(screen.getByRole('button', { name: '检索' }));

    await waitFor(() =>
      expect(screen.getByText('没有检索到相关文档')).toBeTruthy(),
    );
    expect(screen.getByText(/文档缺失/)).toBeTruthy();
    expect(screen.getByText(/文档未启用/)).toBeTruthy();
    expect(screen.getByText(/领域不匹配/)).toBeTruthy();
    expect(screen.getByText(/问题过窄或口语化/)).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: '去知识库检查/补充文档' })
        .getAttribute('href'),
    ).toBe('/knowledge');
    expect(screen.queryByText(/原始检索结果/)).toBeNull();
    expect(screen.queryByText(/secret/)).toBeNull();
  });

  it('分块对比调用服务端 diff 并展示新增/删除/修改', async () => {
    const diff = {
      currentVersion: 2,
      previousVersion: 1,
      summary: { added: 1, removed: 1, modified: 1, unchanged: 0 },
      changes: [
        {
          chunkIndex: 0,
          change: 'modified',
          previous: { content: '改前' },
          current: { content: '改后' },
        },
        {
          chunkIndex: 1,
          change: 'added',
          previous: null,
          current: { content: '新增内容' },
        },
        {
          chunkIndex: 2,
          change: 'removed',
          previous: { content: '已删内容' },
          current: null,
        },
      ],
    };
    mockGetChunksDiff.mockResolvedValue(diff);
    mockUseRequest.mockImplementation((service: unknown) => {
      if (typeof service === 'function') {
        const before = mockGetChunksDiff.mock.calls.length;
        void (service as () => unknown)();
        if (mockGetChunksDiff.mock.calls.length > before) {
          return makeUseRequest(diff);
        }
      }
      return makeUseRequest(stats);
    });
    render(<AiQualityPage />);
    openTab('知识质量');

    fireEvent.click(screen.getByRole('button', { name: '新旧分块' }));

    await waitFor(() =>
      expect(mockGetChunksDiff).toHaveBeenCalledWith('doc-1'),
    );
    expect(screen.getByText(/新增 1/)).toBeTruthy();
    expect(screen.getByText(/删除 1/)).toBeTruthy();
    expect(screen.getByText(/修改 1/)).toBeTruthy();
    expect(screen.getByText('改前')).toBeTruthy();
    expect(screen.getByText('改后')).toBeTruthy();
    expect(screen.getByText('新增内容')).toBeTruthy();
    expect(screen.getByText('已删内容')).toBeTruthy();
  });

  it('shows a RAG stats error banner instead of an empty card set', () => {
    mockUseRequest.mockReturnValue({
      ...makeUseRequest(undefined),
      error: new Error('stats down'),
    });
    render(<AiQualityPage />);
    openTab('知识质量');

    expect(screen.getByText('知识质量统计加载失败，请重试')).toBeTruthy();
    expect(screen.queryByText('暂无知识库文档质量数据。')).toBeNull();
    // 请求失败不能被读成「确实没有记录」。
    expect(screen.queryByText('暂无更新记录')).toBeNull();
    expect(screen.queryByText('暂无标记文档')).toBeNull();
  });

  it('知识统计字段缺失时显示未知，不用破折号冒充', () => {
    mockQualityStats.mockResolvedValue({ total: 10 });
    mockUseRequest.mockImplementation((service: unknown) => {
      if (service === mockKbStatus) return makeUseRequest(kbRegressionStatus);
      if (typeof service === 'function') void (service as () => unknown)();
      return makeUseRequest({ total: 10 });
    });
    render(<AiQualityPage />);
    openTab('知识质量');

    const excellent = screen.getByText('优秀').parentElement;
    expect(within(excellent as HTMLElement).getByText('未知')).toBeTruthy();
    expect(within(excellent as HTMLElement).queryByText('—')).toBeNull();
  });

  describe('知识质量分区分解析质量与有效性', () => {
    const parseChecks = {
      truncation: { passed: true, detail: '结尾完整' },
      retentionRate: { passed: false, rate: 62, detail: '保留率偏低' },
      encoding: { passed: true, detail: '无乱码' },
      emptyContent: { passed: true, detail: '内容非空' },
    };

    function renderKnowledgeTab() {
      mockUseRequest.mockReturnValue(
        makeUseRequest({
          ...stats,
          parseQuality: { collected: 1, passed: 0, failed: 1, notCollected: 1 },
          effectiveness: {
            status: 'pendingMetric',
            collected: false,
            note: '检索命中与引用正确率尚未采集，不参与评分。',
          },
          recentUpdated: [
            {
              documentId: 'doc-1',
              title: '退换货政策',
              score: 75,
              flags: 'low_retention',
              activeVersion: 2,
              version: 3,
              updatedAt: '2026-01-03T00:00:00.000Z',
              parseChecks,
            },
            {
              documentId: 'doc-2',
              title: '旧文档',
              score: null,
              flags: null,
              activeVersion: 0,
              version: 1,
              updatedAt: '2026-01-01T00:00:00.000Z',
              parseChecks: null,
            },
          ],
        }),
      );
      render(<AiQualityPage />);
      openTab('知识质量');
    }

    it('展示解析通过与四项检查明细', () => {
      renderKnowledgeTab();

      expect(screen.getByText('解析通过')).toBeTruthy();
      expect(screen.getByText('解析未通过')).toBeTruthy();
      expect(screen.getByText('解析未采集')).toBeTruthy();
      expect(
        screen.getByTestId('parse-check-truncation').textContent,
      ).toContain('截断');
      expect(
        screen.getByTestId('parse-check-retentionRate').textContent,
      ).toContain('保留率');
      expect(screen.getByTestId('parse-check-encoding').textContent).toContain(
        '编码',
      );
      expect(
        screen.getByTestId('parse-check-emptyContent').textContent,
      ).toContain('内容');
      expect(
        screen.getByTestId('parse-check-retentionRate').textContent,
      ).toContain('未通过');
    });

    it('版本区分生效版本与最新写入版本', () => {
      renderKnowledgeTab();

      expect(screen.getByText('生效 v2 · 最新 v3')).toBeTruthy();
    });

    it('有效性未采集时不显示 0 或百分比', () => {
      renderKnowledgeTab();

      expect(screen.getByText('有效性')).toBeTruthy();
      // 有效性卡与无快照的旧文档都显示「未采集」，而不是 0/0%。
      expect(screen.getAllByText('未采集').length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText('0%')).toBeNull();
      expect(screen.queryByText('有效性 0')).toBeNull();
      expect(screen.getByText(/检索命中与引用正确率尚未采集/)).toBeTruthy();
    });

    it('有效性已采集时展示检索命中、引用正确率与样本数', () => {
      mockUseRequest.mockReturnValue(
        makeUseRequest({
          ...stats,
          parseQuality: { collected: 0, passed: 0, failed: 0, notCollected: 1 },
          effectiveness: {
            status: 'collected',
            collected: true,
            note: '基于最近一次已完成评测（run run-1，样本 3 条）',
            runId: 'run-1',
            sampleCount: 3,
            retrievalHits: 2,
            retrievalHitRate: 0.6667,
            citationCorrect: 1,
            citationCorrectRate: 0.3333,
          },
          recentFlags: [],
          recentUpdated: [],
        }),
      );
      render(<AiQualityPage />);
      openTab('知识质量');

      expect(screen.getByText('检索命中 66.7%')).toBeTruthy();
      expect(screen.getByText('引用正确 33.3%')).toBeTruthy();
      expect(screen.getByText('样本 3 条')).toBeTruthy();
      expect(screen.queryByText('未采集')).toBeNull();
    });

    it('待复核文档给有写权限的角色提供重算与标记已复核入口', async () => {
      mockRecomputeQuality.mockResolvedValue({});
      mockReviewQuality.mockResolvedValue({});
      renderKnowledgeTab();

      const row = screen
        .getByText('生效 v2 · 最新 v3')
        .closest('tr') as HTMLElement;
      expect(within(row).getByText('待复核')).toBeTruthy();

      fireEvent.click(within(row).getByRole('button', { name: '重算' }));
      await waitFor(() =>
        expect(mockRecomputeQuality).toHaveBeenCalledWith('doc-1'),
      );
      expect(
        await screen.findByText(/已按当前正文重算四项解析检查/),
      ).toBeTruthy();

      fireEvent.click(within(row).getByRole('button', { name: '标记已复核' }));
      await waitFor(() =>
        expect(mockReviewQuality).toHaveBeenCalledWith('doc-1'),
      );
    });

    it('重算遇到版本冲突时展示后端提示', async () => {
      mockRecomputeQuality.mockRejectedValue(
        new Error('文档正文已更新，请刷新后重试'),
      );
      renderKnowledgeTab();

      const row = screen
        .getByText('生效 v2 · 最新 v3')
        .closest('tr') as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: '重算' }));

      expect(
        await screen.findByText('文档正文已更新，请刷新后重试'),
      ).toBeTruthy();
    });

    it('只读角色不显示重算与标记已复核按钮', () => {
      mockRole.current = 'VIEWER';
      renderKnowledgeTab();

      expect(screen.queryByRole('button', { name: '重算' })).toBeNull();
      expect(screen.queryByRole('button', { name: '标记已复核' })).toBeNull();
      expect(screen.getAllByText('待复核').length).toBeGreaterThan(0);
    });

    it('已复核文档展示已复核状态', () => {
      mockUseRequest.mockReturnValue(
        makeUseRequest({
          ...stats,
          reviewed: 1,
          recentFlags: [],
          recentUpdated: [
            {
              documentId: 'doc-1',
              title: '退换货政策',
              score: 75,
              flags: null,
              activeVersion: 2,
              version: 2,
              updatedAt: '2026-01-03T00:00:00.000Z',
              parseChecks,
              reviewed: true,
              reviewedAt: '2026-01-04T00:00:00.000Z',
              reviewedBy: 'admin-1',
              reviewNote: '已人工核对',
            },
          ],
        }),
      );
      render(<AiQualityPage />);
      openTab('知识质量');

      expect(screen.getByText('已复核')).toBeTruthy();
      expect(screen.queryByText('待复核')).toBeNull();
    });

    it('检索调试展示 rerank 与相关性门卫结论', async () => {
      mockQualityStats.mockResolvedValue(stats);
      mockRagSearch.mockResolvedValue({
        results: [
          {
            chunkId: 'c1',
            title: '退款政策',
            score: 0.91,
            contentPreview: '7 天无理由',
            domain: 'common',
          },
        ],
        debug: {
          rerank: true,
          relevanceGate: {
            applied: true,
            threshold: 0.3,
            floor: 0.2,
            blocked: false,
            reason: 'top score above floor',
          },
        },
      });
      render(<AiQualityPage />);
      openTab('知识质量');

      fireEvent.change(screen.getByPlaceholderText('检索问题'), {
        target: { value: '退货怎么退' },
      });
      fireEvent.click(screen.getByRole('button', { name: '检索' }));

      expect(await screen.findByText(/rerank：开/)).toBeTruthy();
      expect(screen.getByText(/相关性门卫：通过/)).toBeTruthy();
      expect(screen.queryByText(/top score above floor/)).toBeNull();
    });

    it('知识质量标记渲染为中文，未知标记保留原文', () => {
      mockUseRequest.mockReturnValue(
        makeUseRequest({
          ...stats,
          recentUpdated: [
            {
              documentId: 'doc-1',
              title: '退换货政策',
              score: 75,
              flags: 'truncation,low_retention,legacy_code',
              activeVersion: 2,
              version: 3,
              updatedAt: '2026-01-03T00:00:00.000Z',
              parseChecks,
            },
          ],
          recentFlags: [
            {
              documentId: 'doc-2',
              title: '尺码表',
              score: 50,
              flags: 'encoding_issue,empty_content',
              parsedAt: '2026-01-02T00:00:00.000Z',
            },
          ],
        }),
      );
      render(<AiQualityPage />);
      openTab('知识质量');

      expect(screen.getByText('截断、保留率偏低、legacy_code')).toBeTruthy();
      expect(screen.getByText('编码异常、内容为空')).toBeTruthy();
      expect(screen.queryByText('low_retention')).toBeNull();
      expect(screen.queryByText('encoding_issue')).toBeNull();
    });
  });

  describe('回归用例可解释', () => {
    const runWithBaseline = {
      id: 'run-diff-1',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'LIVE',
      scope: 'full',
      baselineRunId: 'base-run-1',
      createdBy: 'admin',
      summary: { total: 5, solved: 4, partial: 0, unsolved: 1 },
      startedAt: '2026-01-03T00:00:00.000Z',
      finishedAt: '2026-01-03T00:10:00.000Z',
      results: [
        {
          id: 'res-h1',
          verdict: 'solved',
          score: 1,
          reason: '关键信息齐全',
          latencyMs: 5,
          case: evalDatasetDetail.cases[0],
        },
      ],
    };
    const runDiff = {
      runId: 'run-diff-1',
      baselineRunId: 'base-run-1',
      metricFamily: 'verdict3',
      comparability: { compared: 5, undecided: 1, missingBaseline: 2 },
      counts: { newFailure: 2, fixed: 1, regressed: 1, stillFailing: 3 },
      classes: { newFailure: [], fixed: [], regressed: [], stillFailing: [] },
      note: '描述性分类，不构成统计显著性结论；显著性由 compare.py 配对检验给出。',
    };

    function openWithBaselineRun(
      runData: unknown,
      diffData: unknown = runDiff,
    ) {
      const enterEval = wireEvalTab(
        { ...evalDatasetDetail, runs: [runWithBaseline] },
        runData,
        datasets,
        kbRegressionStatus,
        diffData,
      );
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
      selectEvalDataset('售后退款回归集');
      fireEvent.click(screen.getByRole('button', { name: /run-diff/ }));
    }

    it('运行卡展示与基线的四类差异与可比性，不声称显著', async () => {
      openWithBaselineRun(runWithBaseline);

      expect(await screen.findByText('与基线差异')).toBeTruthy();
      expect(screen.getByText(/新增失败 2/)).toBeTruthy();
      expect(screen.getByText(/修复 1/)).toBeTruthy();
      expect(screen.getByText(/回退 1/)).toBeTruthy();
      expect(screen.getByText(/仍失败 3/)).toBeTruthy();
      expect(
        screen.getByText(/可比对 5 条 · 判官未判定 1 条 · 基线缺少 2 条/),
      ).toBeTruthy();
      expect(screen.getByText(/不构成统计显著性结论/)).toBeTruthy();
      await waitFor(() =>
        expect(mockGetRunDiff).toHaveBeenCalledWith('run-diff-1', 'base-run-1'),
      );
    });

    it('差异卡展示翻转率、方向与样本量，低样本明确不下结论', async () => {
      openWithBaselineRun(runWithBaseline, {
        ...runDiff,
        comparable: true,
        incomparableReasons: [],
        warnings: [],
        drift: {
          sample: 6,
          flips: 2,
          flipRate: 0.3333,
          direction: { improved: 1, worsened: 1 },
          rawVerdictChanges: [
            {
              caseId: 'case-1',
              baselineVerdict: 'solved',
              currentVerdict: 'partial',
            },
          ],
          lowSample: true,
          sameInput: true,
          judgeNondeterminismLikely: true,
        },
      });

      expect(await screen.findByText('与基线差异')).toBeTruthy();
      const drift = screen.getByTestId('diff-drift');
      expect(within(drift).getByText(/样本 6 条/)).toBeTruthy();
      expect(within(drift).getByText(/翻转 2 条（翻转率 33.3%）/)).toBeTruthy();
      expect(within(drift).getByText(/方向 改善 1 · 变差 1/)).toBeTruthy();
      expect(within(drift).getByText(/原始档位变化 1 条/)).toBeTruthy();
      expect(within(drift).getByText(/样本不足/)).toBeTruthy();
      expect(within(drift).getByText(/同输入翻转/)).toBeTruthy();
      // 抖动与既有四类差异并存：分类计数不因新增卡片消失。
      expect(screen.getByText(/新增失败 2/)).toBeTruthy();
    });

    it('旧差异缺少抖动字段时显示未记录，不显示 0', async () => {
      openWithBaselineRun(runWithBaseline);

      expect(await screen.findByText('与基线差异')).toBeTruthy();
      expect(screen.getByText(/翻转率 未记录/)).toBeTruthy();
      expect(screen.queryByText(/翻转 0 条/)).toBeNull();
      expect(screen.queryByTestId('diff-drift')).toBeNull();
    });

    it('不可比时只展示原因，不渲染任何差异数字', async () => {
      openWithBaselineRun(runWithBaseline, {
        runId: 'run-diff-1',
        baselineRunId: 'base-run-1',
        metricFamily: 'verdict3',
        comparable: false,
        incomparableReasons: [
          'datasetSnapshot.hash mismatch',
          'judgeSpecVersion mismatch',
        ],
        warnings: [],
        comparability: { compared: 0, undecided: 0, missingBaseline: 0 },
        drift: null,
        counts: null,
        classes: null,
        note: '两次运行不可比，未计算差异；可比性原因见 incomparableReasons。',
      });

      expect(await screen.findByText('与基线差异')).toBeTruthy();
      const block = screen.getByTestId('diff-incomparable');
      expect(within(block).getByText(/数据集快照不一致/)).toBeTruthy();
      expect(within(block).getByText(/判官版本不一致/)).toBeTruthy();
      expect(screen.queryByTestId('diff-newFailure')).toBeNull();
      expect(screen.queryByTestId('diff-drift')).toBeNull();
      expect(screen.queryByText(/可比对/)).toBeNull();
      expect(screen.queryByText(/翻转率/)).toBeNull();
    });

    it('没有基线的运行不请求也不展示差异', async () => {
      openWithBaselineRun({
        ...runWithBaseline,
        id: 'run-diff-1',
        baselineRunId: null,
      });

      await waitFor(() => expect(mockGetRun).toHaveBeenCalled());
      expect(screen.queryByText('与基线差异')).toBeNull();
      expect(mockGetRunDiff).not.toHaveBeenCalled();
    });

    it('单条结果可展开时间线，逐次展示判定与未判定', async () => {
      mockGetCaseHistory.mockResolvedValue({
        caseId: 'case-1',
        datasetId: 'ds-1',
        case: {
          id: 'case-1',
          question: '怎么退款',
          tags: null,
          sourceFeedbackId: null,
        },
        timeline: [
          {
            runId: 'run-old',
            status: 'COMPLETED',
            mode: 'LIVE',
            scope: 'full',
            isBaseline: true,
            startedAt: '2026-01-01T00:00:00.000Z',
            verdict: 'unsolved',
            answerVerdict: null,
            judgeErrorKind: null,
            score: 0,
            answerScore: null,
            outcome: 'fail',
          },
          {
            runId: 'run-mid',
            status: 'COMPLETED',
            mode: 'LIVE',
            scope: 'full',
            isBaseline: false,
            startedAt: '2026-01-02T00:00:00.000Z',
            verdict: 'solved',
            answerVerdict: null,
            judgeErrorKind: null,
            score: 1,
            answerScore: null,
            outcome: 'pass',
          },
          {
            runId: 'run-judge',
            status: 'COMPLETED',
            mode: 'LIVE',
            scope: 'full',
            isBaseline: false,
            startedAt: '2026-01-03T00:00:00.000Z',
            verdict: null,
            answerVerdict: null,
            judgeErrorKind: 'timeout',
            score: null,
            answerScore: null,
            outcome: 'undecided',
          },
        ],
      });
      openWithBaselineRun(runWithBaseline);

      fireEvent.click(screen.getByRole('button', { name: '查看历史' }));

      await waitFor(() =>
        expect(mockGetCaseHistory).toHaveBeenCalledWith('run-diff-1', 'case-1'),
      );
      expect(screen.getByTestId('history-outcome-run-old').textContent).toBe(
        '失败',
      );
      expect(screen.getByTestId('history-outcome-run-mid').textContent).toBe(
        '通过',
      );
      expect(screen.getByTestId('history-outcome-run-judge').textContent).toBe(
        '未判定',
      );
    });

    it('待验反馈在列表展示待验徽标', () => {
      wireFeedback({
        listData: {
          list: [
            {
              ...feedback,
              reviewStatus: 'REVIEWED',
              resolution: 'FIXED_PENDING_VERIFY',
            },
          ],
          total: 1,
        },
      });
      render(<AiQualityPage />);

      expect(screen.getByText('已修复待验证')).toBeTruthy();
      expect(screen.getByText('待验')).toBeTruthy();
    });
  });

  describe('判官校准只读卡', () => {
    const completedRun = {
      id: 'run-cal-1',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'LIVE',
      scope: 'full',
      baselineRunId: null,
      createdBy: 'admin',
      summary: { total: 0, solved: 0, partial: 0, unsolved: 0 },
      startedAt: '2026-01-03T00:00:00.000Z',
      finishedAt: '2026-01-03T00:10:00.000Z',
      results: [],
    };

    function openWithCalibration(calibration: unknown) {
      const enterEval = wireEvalTab(
        { ...evalDatasetDetail, runs: [completedRun] },
        completedRun,
        datasets,
        kbRegressionStatus,
        null,
        calibration,
      );
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
      selectEvalDataset('售后退款回归集');
      fireEvent.click(screen.getByRole('button', { name: /run-cal/ }));
    }

    it('样本不足时显示「样本不足」且不渲染任何百分比', async () => {
      openWithCalibration({
        runId: 'run-cal-1',
        datasetId: 'ds-1',
        metricFamily: 'verdict3',
        scope: 'run',
        status: 'insufficientSample',
        threshold: 20,
        n: 10,
        excluded: 0,
        unavailable: 0,
        humanPassRate: null,
        judgePassRate: null,
        disagreements: [
          {
            caseId: 'case-1',
            question: '退货怎么退',
            judgeVerdict: 'solved',
            humanCorrectness: 'unsolved',
            judgeReason: '判官认为已给出步骤',
            humanComment: '实际没解决',
            labelerId: 'admin-1',
          },
        ],
        note: '样本不足（10/20）：不下结论，仅列出分歧明细供人工判断。',
      });

      const card = await screen.findByTestId('run-calibration');
      expect(within(card).getByText(/需 ≥20 条/)).toBeTruthy();
      expect(within(card).getByText(/样本不足（10\/20）/)).toBeTruthy();
      // 样本不足不得出现一致率百分比。
      expect(within(card).queryByText(/%/)).toBeNull();
      const list = within(card).getByTestId('calibration-disagreements');
      const row = within(list).getByRole('listitem');
      expect(within(row).getByText('判官偏宽')).toBeTruthy();
      expect(within(row).getByText('判官 解决 / 人工 未解决')).toBeTruthy();
      expect(list.textContent).not.toContain('solved');
      expect(list.textContent).not.toContain('unsolved');
      expect(list.textContent).not.toContain('实际没解决');
      fireEvent.click(
        within(list).getByRole('button', { name: '分歧详情 case-1' }),
      );
      expect(within(list).getByText(/判官认为已给出步骤/)).toBeTruthy();
      expect(within(list).getByText(/实际没解决/)).toBeTruthy();
    });

    it('样本充足时显示一致率与未纳入条数', async () => {
      openWithCalibration({
        runId: 'run-cal-1',
        datasetId: 'ds-1',
        metricFamily: 'verdict3',
        scope: 'run',
        status: 'ok',
        threshold: 20,
        n: 22,
        excluded: 2,
        unavailable: 0,
        humanPassRate: 77.3,
        judgePassRate: 90.9,
        agreements: 17,
        agreementRate: 77.3,
        disagreements: [],
        note: '一致率只用于评估判官口径，不进入任何指标或发布证据。',
      });

      const card = await screen.findByTestId('run-calibration');
      expect(within(card).getByText(/一致率 77.3%/)).toBeTruthy();
      expect(within(card).getByText(/人工通过率 77.3%/)).toBeTruthy();
      expect(within(card).getByText(/判官通过率 90.9%/)).toBeTruthy();
      expect(within(card).getByText(/本次运行结果/)).toBeTruthy();
      expect(within(card).getByText(/未纳入比对 2 条/)).toBeTruthy();
    });
  });

  describe('样本校准卡', () => {
    const sampleBase = {
      scope: 'sample' as const,
      threshold: 20,
      datasetId: 'ds-cal',
      runId: 'run-sample-1234abcd',
      datasetVersionId: 'dsv-1',
      judgeSpecVersion: 'judge-v3',
      judgePromptHash: 'hash-1',
      judgeModel: 'deepseek-chat',
      metricFamily: 'verdict3',
      n: 22,
      excluded: 0,
      unavailable: 1,
      unlinked: 3,
      unmatched: 2,
      humanPassRate: 77.3,
      judgePassRate: 90.9,
      disagreements: [],
      note: '一致率只用于评估判官口径，不进入任何指标或发布证据。',
    };

    function openWithSampleCalibration(sampleCalibration: unknown) {
      // 样本校准是独立 hook，按服务身份路由，不占数据集/运行槽位。
      const enterEval = wireEvalTab(
        null,
        null,
        datasets,
        kbRegressionStatus,
        null,
        null,
        undefined,
        kbTriggerIdle,
        sampleCalibration,
      );
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
    }

    it('样本充足时显示一致率、两侧通过率与未纳入明细', async () => {
      openWithSampleCalibration({
        ...sampleBase,
        status: 'ok',
        agreements: 17,
        agreementRate: 77.3,
        disagreements: [
          {
            caseId: 'case-9',
            conversationId: 'conv-9',
            question: '退货怎么退',
            judgeVerdict: 'solved',
            humanCorrectness: 'unsolved',
            judgeReason: '答非所问',
            humanComment: '没解决',
            labelerId: 'admin-1',
          },
        ],
      });

      const card = await screen.findByTestId('sample-calibration');
      expect(within(card).getByText('可校准')).toBeTruthy();
      expect(within(card).getByText(/可比对样本 22 条/)).toBeTruthy();
      expect(within(card).getByText(/一致 17 条/)).toBeTruthy();
      expect(within(card).getByText(/一致率 77.3%/)).toBeTruthy();
      expect(within(card).getByText(/人工通过率 77.3%/)).toBeTruthy();
      expect(within(card).getByText(/判官通过率 90.9%/)).toBeTruthy();
      // 运行只展示可辨识前缀，判官与指标族必须同屏可追溯。
      expect(within(card).getByText('run-samp')).toBeTruthy();
      expect(within(card).getByText(/判官 judge-v3/)).toBeTruthy();
      expect(within(card).getByText(/内部解决度/)).toBeTruthy();
      // 未提升 / 本次无结果 / 判官未判定必须显式列出，不能静默丢弃。
      expect(within(card).getByText('未提升 3 条')).toBeTruthy();
      expect(within(card).getByText('本次运行无结果 2 条')).toBeTruthy();
      expect(within(card).getByText('判官未判定 1 条')).toBeTruthy();
      const list = within(card).getByTestId('calibration-disagreements');
      const row = within(list).getByRole('listitem');
      expect(within(row).getByText('判官偏宽')).toBeTruthy();
      expect(within(row).getByText('判官 解决 / 人工 未解决')).toBeTruthy();
      expect(list.textContent).not.toContain('solved');
      expect(list.textContent).not.toContain('unsolved');
      expect(list.textContent).not.toContain('答非所问');
      fireEvent.click(
        within(list).getByRole('button', { name: '分歧详情 conv-9' }),
      );
      expect(within(list).getByText(/答非所问/)).toBeTruthy();
      expect(within(list).getByText(/没解决/)).toBeTruthy();
      expect(within(list).getByText('退货怎么退')).toBeTruthy();
    });

    it('分类一致时渲染 3×3 矩阵、κ、加权 F1 与排除计数', async () => {
      openWithSampleCalibration({
        ...sampleBase,
        status: 'ok',
        agreements: 17,
        agreementRate: 77.3,
        categoryAgreement: {
          status: 'ok',
          labels: ['solved', 'partial', 'unsolved'],
          n: 22,
          agreements: 17,
          agreementRate: 77.3,
          cohenKappa: 0,
          weightedF1: 0.674,
          matrix: [
            { judge: 'solved', human: 'solved', count: 17 },
            { judge: 'solved', human: 'partial', count: 0 },
            { judge: 'solved', human: 'unsolved', count: 5 },
            { judge: 'partial', human: 'solved', count: 0 },
            { judge: 'partial', human: 'partial', count: 0 },
            { judge: 'partial', human: 'unsolved', count: 0 },
            { judge: 'unsolved', human: 'solved', count: 0 },
            { judge: 'unsolved', human: 'partial', count: 0 },
            { judge: 'unsolved', human: 'unsolved', count: 0 },
          ],
          excludedLabels: { unsafe: 0, abstain: 1 },
          note: '分类一致率、κ 与加权 F1 只用于评估判官口径，不进入指标或发布证据。',
        },
      });

      const card = await screen.findByTestId('sample-calibration');
      const category = await within(card).findByTestId('category-agreement');
      expect(within(category).getByText(/分类样本 22 条/)).toBeTruthy();
      expect(within(category).getByText(/对角一致 17 条/)).toBeTruthy();
      expect(within(category).getByText('分类一致率 77.3%')).toBeTruthy();
      expect(within(category).getByText("Cohen's κ 0.000")).toBeTruthy();
      expect(within(category).getByText('加权 F1 0.674')).toBeTruthy();
      // 矩阵表头：行 = 判官，列 = 人工，三类都出现。
      expect(within(category).getAllByText('解决').length).toBeGreaterThan(0);
      expect(within(category).getAllByText('部分').length).toBeGreaterThan(0);
      expect(within(category).getAllByText('未解决').length).toBeGreaterThan(0);
      // 对角 17 与判官 solved / 人工 unsolved 的 5 都应出现在矩阵里。
      expect(within(category).getAllByText('17').length).toBeGreaterThan(0);
      expect(within(category).getAllByText('5').length).toBeGreaterThan(0);
      expect(
        within(category).getByText(/unsafe 0 条 · abstain 1 条/),
      ).toBeTruthy();
    });

    it('二元可校准但分类样本不足时，分类部分只显示门槛', async () => {
      openWithSampleCalibration({
        ...sampleBase,
        status: 'ok',
        agreements: 17,
        agreementRate: 77.3,
        categoryAgreement: {
          status: 'insufficientSample',
          n: 17,
          excludedLabels: { unsafe: 3, abstain: 0 },
          note: '分类样本不足（17/20）：不下分类结论。',
        },
      });

      const card = await screen.findByTestId('sample-calibration');
      const category = await within(card).findByTestId('category-agreement');
      expect(within(category).getByText(/分类样本不足（17\/20）/)).toBeTruthy();
      expect(within(category).getByText(/unsafe 3 条/)).toBeTruthy();
      expect(within(category).queryByText(/分类一致率/)).toBeNull();
      expect(within(category).queryByText(/Cohen's κ/)).toBeNull();
    });

    it('外部指标族只显示分类一致性不适用', async () => {
      openWithSampleCalibration({
        ...sampleBase,
        metricFamily: 'answer_accuracy-v3',
        categoryAgreement: {
          status: 'notApplicable',
          note: '外部指标族按 answer_accuracy 二元配对，不适用三分类一致性。',
        },
      });

      const card = await screen.findByTestId('sample-calibration');
      const category = await within(card).findByTestId('category-agreement');
      expect(
        within(category).getByText(/分类一致性不适用：外部指标族/),
      ).toBeTruthy();
      expect(within(category).queryByText(/分类一致率/)).toBeNull();
    });

    it('样本不足时只显示门槛进度，不渲染任何百分比', async () => {
      openWithSampleCalibration({
        ...sampleBase,
        status: 'insufficientSample',
        n: 10,
        unavailable: 0,
        unlinked: 0,
        unmatched: 0,
        humanPassRate: null,
        judgePassRate: null,
        note: '样本不足（10/20）：不下结论，仅列出分歧明细供人工判断。',
      });

      const card = await screen.findByTestId('sample-calibration');
      expect(within(card).getByText('样本不足')).toBeTruthy();
      // 门槛进度在徽标与备注里都会出现，但必须明确写出 n/threshold。
      expect(
        within(card).getAllByText(/样本不足（10\/20）/).length,
      ).toBeGreaterThan(0);
      expect(within(card).getAllByText(/不下结论/).length).toBeGreaterThan(0);
      expect(within(card).queryByText(/%/)).toBeNull();
    });

    it('没有校准数据集时说明原因并禁用判分按钮', async () => {
      openWithSampleCalibration({
        ...sampleBase,
        status: 'noDataset',
        datasetId: null,
        runId: null,
        datasetVersionId: null,
        judgeSpecVersion: null,
        judgePromptHash: null,
        judgeModel: null,
        metricFamily: null,
        n: 0,
        unavailable: 0,
        unlinked: 0,
        unmatched: 0,
        humanPassRate: null,
        judgePassRate: null,
        note: '尚未创建校准数据集：先在标注页提升至少一条样本。',
      });

      const card = await screen.findByTestId('sample-calibration');
      expect(within(card).getByText('尚无校准样本')).toBeTruthy();
      expect(
        within(card).getAllByText(/先在标注页提升至少一条样本/).length,
      ).toBeGreaterThan(0);
      expect(
        (within(card).getByText('运行校准判分') as HTMLButtonElement).disabled,
      ).toBe(true);
    });

    it('显式触发校准判分时以 STORED 模式启动运行', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
      openWithSampleCalibration({
        ...sampleBase,
        status: 'noRun',
        runId: null,
        datasetVersionId: null,
        judgeSpecVersion: null,
        judgePromptHash: null,
        judgeModel: null,
        metricFamily: null,
        n: 0,
        unavailable: 0,
        unlinked: 0,
        unmatched: 0,
        humanPassRate: null,
        judgePassRate: null,
        note: '校准数据集还没有完成的判分运行，点「运行校准判分」开始。',
      });

      const card = await screen.findByTestId('sample-calibration');
      expect(within(card).getByText('尚未判分')).toBeTruthy();
      const startButton = within(card).getByText(
        '运行校准判分',
      ) as HTMLButtonElement;
      expect(startButton.disabled).toBe(false);
      fireEvent.click(startButton);

      await waitFor(() =>
        expect(mockStartRun).toHaveBeenCalledWith('ds-cal', {
          mode: 'STORED',
        }),
      );
      expect(confirmSpy).toHaveBeenCalled();
    });
  });

  describe('幽灵值与量纲', () => {
    const baseRun = {
      id: 'base-run-1',
      datasetId: 'ds-1',
      status: 'COMPLETED',
      mode: 'LIVE',
      scope: 'full',
      baselineRunId: null,
      createdBy: 'admin',
      summary: { total: 1, processed: 1, judged: 1 },
      startedAt: '2026-01-02T00:00:00.000Z',
      finishedAt: '2026-01-02T00:10:00.000Z',
      results: [],
    };

    function openRun(run: unknown) {
      const enterEval = wireEvalTab(evalDatasetDetail, run);
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
      selectEvalDataset('售后退款回归集');
      fireEvent.click(screen.getByRole('button', { name: /base-run/ }));
    }

    it('不展示没有产出路径的 QUEUED 状态文案', async () => {
      openRun({ ...baseRun, status: 'QUEUED' });

      await waitFor(() => expect(mockGetRun).toHaveBeenCalled());
      // 评测运行只会是 RUNNING/COMPLETED/FAILED/CANCELLED；
      // 「排队中」是永不会出现的幽灵状态，不得出现在页面上。
      expect(screen.queryByText(/排队中/)).toBeNull();
    });

    it('运行卡消费执行失败类别并给出中文说明', async () => {
      openRun({ ...baseRun, executionErrorKind: 'live_call' });

      await waitFor(() => expect(mockGetRun).toHaveBeenCalled());
      expect(
        screen.getByText(/执行错误：实时调用失败（live_call）/),
      ).toBeTruthy();
    });
  });

  describe('运行钉住版本与模型一致率', () => {
    function openRun(run: unknown) {
      const enterEval = wireEvalTab(evalDatasetDetail, run);
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');
      selectEvalDataset('售后退款回归集');
      fireEvent.click(screen.getByRole('button', { name: /base-run/ }));
    }

    it('展示数据集/映射/判官版本、模型、分数类型与一致率', async () => {
      openRun({
        id: 'base-run-1',
        datasetId: 'ds-1',
        status: 'COMPLETED',
        mode: 'LIVE',
        createdBy: 'admin',
        summary: {
          total: 2,
          processed: 2,
          judged: 2,
          judgeModelAgreement: {
            status: 'measured',
            value: 0.75,
            sampleSize: 4,
            evaluators: ['ev-v1', 'ev-v2'],
          },
        },
        startedAt: '2026-01-02T00:00:00.000Z',
        finishedAt: '2026-01-02T00:10:00.000Z',
        pinnedVersions: {
          datasetVersion: {
            id: 'dv-1',
            version: 3,
            contentHash: 'a'.repeat(64),
            datasetId: 'ds-1',
            datasetName: '售后退款回归集',
          },
          variableMappingVersion: {
            id: 'mv-2',
            version: 2,
            mappingHash: 'b'.repeat(64),
            key: 'judge-input-v5',
            name: '判官输入 v5',
          },
          evaluators: [
            {
              evaluatorVersionId: 'ev-v1',
              evaluatorKey: 'correctness',
              evaluatorName: '答案准确性',
              version: 3,
              model: 'deepseek-chat',
              vendor: 'deepseek',
              scoreType: 'BOOLEAN',
            },
            {
              evaluatorVersionId: 'ev-v2',
              evaluatorKey: 'faithfulness',
              evaluatorName: '忠实度',
              version: 1,
              model: 'qwen-plus',
              vendor: 'qwen',
              scoreType: 'NUMERIC',
            },
          ],
        },
      });

      await waitFor(() => expect(mockGetRun).toHaveBeenCalled());
      expect(screen.getByText(/数据集 v3/)).toBeTruthy();
      expect(screen.getByText(/映射 v2/)).toBeTruthy();
      expect(
        screen.getByText(/答案准确性 v3（deepseek-chat\/deepseek · BOOLEAN）/),
      ).toBeTruthy();
      expect(
        screen.getByText(/忠实度 v1（qwen-plus\/qwen · NUMERIC）/),
      ).toBeTruthy();
      expect(
        screen.getByText(/模型间一致率 75.0%（4 条可计算，2 个判官版本）/),
      ).toBeTruthy();
    });

    it('缺钉住版本或参与判官不足 2 路时显示未记录/不可计算', async () => {
      openRun({
        id: 'base-run-1',
        datasetId: 'ds-1',
        status: 'COMPLETED',
        mode: 'LIVE',
        createdBy: 'admin',
        summary: {
          total: 1,
          processed: 1,
          judged: 1,
          judgeModelAgreement: {
            status: 'not_computable',
            value: null,
            sampleSize: 0,
            evaluators: [],
          },
        },
        startedAt: '2026-01-02T00:00:00.000Z',
        finishedAt: '2026-01-02T00:10:00.000Z',
        pinnedVersions: null,
      });

      await waitFor(() => expect(mockGetRun).toHaveBeenCalled());
      expect(screen.getByText(/钉住版本：未记录/)).toBeTruthy();
      expect(
        screen.getByText(/模型间一致率 不可计算（参与判官不足 2 路或缺分数）/),
      ).toBeTruthy();
    });
  });

  describe('角色默认视图', () => {
    const selectDataset = () => selectEvalDataset('售后退款回归集');

    it('运营、研发默认落在质量待办，可直接进入队列', () => {
      for (const role of ['EDITOR', 'ADMIN', 'VIEWER']) {
        mockRole.current = role;
        wireFeedback();
        const view = render(<AiQualityPage />);
        expect(screen.getByRole('button', { name: '开始质检' })).toBeTruthy();
        expect(screen.queryByLabelText('选择评测集')).toBeNull();
        view.unmount();
      }
    });

    it('管理者打开分诊入口时跳到回归测试；带深链参数时留在队列', async () => {
      mockRole.current = 'SUPER_ADMIN';
      const first = render(<QualityFeedbackView />);
      await waitFor(() =>
        expect(mockReplace).toHaveBeenCalledWith('/ai-ops/eval'),
      );
      first.unmount();

      mockReplace.mockClear();
      (useSearchParams as any).mockReturnValue(
        new URLSearchParams('queue=TODO'),
      );
      render(<QualityFeedbackView />);
      expect(mockReplace).not.toHaveBeenCalled();
    });

    it('从不同视图进入同一 run，数字口径一致', () => {
      // 运营从队列切到回归测试。
      mockRole.current = 'ADMIN';
      const enterFromQueue = wireEvalTab(evalDatasetDetail);
      const first = render(<AiQualityPage />);
      enterFromQueue();
      openTab('回归测试');
      selectDataset();
      const viaQueue =
        screen.getByText('最近一次通过率').parentElement?.textContent;
      first.unmount();
      expect(viaQueue).toContain('50.0%');

      // 管理者从评测入口直接进入。
      mockRole.current = 'SUPER_ADMIN';
      const enterDirect = wireEvalTab(evalDatasetDetail);
      enterDirect();
      render(<EvalPanel />);
      selectDataset();

      expect(
        screen.getByText('最近一次通过率').parentElement?.textContent,
      ).toBe(viaQueue);
    });
  });

  describe('写入口双重控制', () => {
    it('VIEWER 不渲染创建评测集、导入用例与启动运行', () => {
      mockRole.current = 'VIEWER';
      const enterEval = wireEvalTab(evalDatasetDetail);
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');

      expect(screen.queryByRole('button', { name: '创建评测集' })).toBeNull();
      expect(screen.queryByRole('button', { name: '启动批量评测' })).toBeNull();
      // 高级模式是导入用例的唯一入口，只读角色看不到。
      expect(screen.queryByRole('button', { name: '高级模式' })).toBeNull();
      expect(screen.queryByText('只读角色仅可查看结果')).toBeTruthy();
    });

    it('AI_EVAL_ENABLED 关闭时不渲染写入口，并说明原因', () => {
      const enterEval = wireEvalTab(
        evalDatasetDetail,
        null,
        datasets,
        kbRegressionStatus,
        null,
        null,
        {
          feedbackUiEnabled: true,
          evalEnabled: false,
        },
      );
      render(<AiQualityPage />);
      enterEval();
      openTab('回归测试');

      expect(
        screen.getByText(/AI 评测未启用（AI_EVAL_ENABLED=false）/),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: '创建评测集' })).toBeNull();
      expect(screen.queryByRole('button', { name: '启动批量评测' })).toBeNull();
      expect(screen.queryByRole('button', { name: '高级模式' })).toBeNull();

      // 知识库回归卡也不该保留「刷新/触发」这类必 403 的入口。
      expect(screen.getByText(/知识库回归状态与触发不可用/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: '刷新状态' })).toBeNull();
      expect(screen.queryByRole('button', { name: '运行子集回归' })).toBeNull();
      expect(screen.queryByText(/当前语料指纹/)).toBeNull();
    });
  });
});
