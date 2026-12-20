'use client';

import { Fragment, Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useRequest } from 'ahooks';
import { Button } from '@repo/ui';
import { aiOpsApi, aiQualityApi, chatApi, knowledgeApi } from '@/api';
import { isLocalAdmin } from '@/api/http';
import { PageHeader } from '@/components/scaffold/PageHeader';
import { AiErrorBanner } from '@/components/ai-ops/AiErrorBanner';
import { useAuthStore } from '@/store/useAuthStore';
import { canTriageFeedback, useAiOpsRole } from '@/lib/ai-ops-permissions';
import { defaultTabForRole } from '@/lib/ai-ops-role-view';
import { formatDateTime } from '@/lib/datetime';
import {
  formatKnownCount,
  resolveRenderState,
} from '@/lib/ai-ops-render-state';
import { diagnoseFeedbackRow } from '@/lib/ai-ops-feedback-diagnosis';
import {
  evalAccuracyText,
  evalDeltaText,
  evalHeadline,
  evalJudgeStatus,
  evalJudgeStatusText,
  evalPassRateText,
  evalPercentText,
  evalRateText,
  evalRunOptionLabel,
} from '@/lib/ai-ops-eval';
import {
  applyFeedbackFilters,
  buildQualityHref,
  hasFeedbackFilters,
  parseFeedbackFilters,
  toLocalDayRangeIso,
  FEEDBACK_TRAFFIC_VALUES,
  type FeedbackFilters,
  type FeedbackTraffic,
} from '@/lib/ai-ops-quality-filters';
import {
  pickTraceForMessage,
  selectFailedSpans,
  suggestAttribution,
  type TraceMatch,
} from '@/lib/ai-ops-evidence';
import type {
  AiFeedbackItem,
  AiFeedbackSummary,
  AiTraceDetail,
  DocumentChunkDiff,
  DocumentChunkDiffEntry,
  EvalCaseHistory,
  EvalDataset,
  EvalRun,
  KbRegressionStatus,
  KbRegressionTriggerResult,
  KbRegressionTriggerSummary,
  RunEvidence,
} from '@/type/types';
import {
  BATCH_EXCLUDE_SKIP_REASON,
  CASE_OUTCOME_LABELS,
  DECISION_LABELS,
  DIFF_CLASS_LABELS,
  DIFF_REASON_LABELS,
  EVAL_INPUT_LIMITS,
  EVAL_PAGE_SIZE,
  EvidencePanel,
  FAILURE_KIND_LABELS,
  FAILURE_KIND_NEXT_STEP,
  FAILURE_KIND_OPTIONS,
  FEEDBACK_PAGE_SIZE,
  HARNESS_DATASET_PREFIX,
  PARSE_CHECK_LABELS,
  RESOLUTION_LABELS,
  RESOLUTION_OPTIONS,
  REVIEW_STATUS_LABELS,
  SIGNAL_LABELS,
  SOURCE_LABELS,
  TRANSFER_REASON_LABELS,
  VERDICT_LABELS,
  caseExpectation,
  countByValue,
  diffReasonLabel,
  expectationConditions,
  expectationText,
  expectedText,
  feedbackOutcomeLabel,
  handlerLabel,
  isHarnessDataset,
  isModelProblem,
  isTerminalRunStatus,
  judgeKindEntries,
  knownCasesTotal,
  labelOf,
  labeledCode,
  ownerLabel,
  withCount,
  DiagnosisBadges,
} from './quality-shared';
import type {
  EvidenceState,
  FeedbackRow,
  ReviewDecision,
  ReviewStatus,
  Tab,
} from './quality-shared';
const FEEDBACK_TRAFFIC_LABELS: Record<FeedbackTraffic, string> = {
  business: '业务口径（不含验收）',
  real: '真实流量',
  sim: '模拟流量',
  acceptance: '验收流量',
  all: '全部流量',
};

const FEEDBACK_TRAFFIC_KIND_LABELS: Record<
  'real' | 'sim' | 'acceptance',
  string
> = {
  real: '真实',
  sim: '模拟',
  acceptance: '验收',
};

function trafficBadgeClass(kind?: 'real' | 'sim' | 'acceptance'): string {
  if (kind === 'acceptance') {
    return 'bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300';
  }
  if (kind === 'sim') {
    return 'bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300';
  }
  return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300';
}

export function FeedbackPanel({ onGoToEval }: { onGoToEval: () => void }) {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const filters = parseFeedbackFilters(searchParams.toString());
  const {
    reviewStatus,
    failureKind: failureKindFilter,
    resolution: resolutionFilter,
    signal: signalFilter,
    queue: queueFilter,
    traffic: trafficFilter,
    from: fromDate,
    to: toDate,
  } = filters;
  const withRange = (patch: Partial<FeedbackFilters>) =>
    buildQualityHref({
      ...patch,
      // 业务口径是默认值，不写进 URL；非默认口径下钻时保留。
      ...(trafficFilter && trafficFilter !== 'business'
        ? { traffic: trafficFilter }
        : {}),
      from: fromDate,
      to: toDate,
    });
  const [failureKind, setFailureKind] = useState('UNKNOWN');
  const [page, setPage] = useState(1);
  const [actionError, setActionError] = useState('');
  const [actionInfo, setActionInfo] = useState('');
  const [addTarget, setAddTarget] = useState<FeedbackRow | null>(null);
  const [addDatasetId, setAddDatasetId] = useState('');
  const [adding, setAdding] = useState(false);
  const [reviewMode, setReviewMode] = useState(false);
  const [reviewIndex, setReviewIndex] = useState(0);
  const [decision, setDecision] = useState<ReviewDecision | null>(null);
  const [note, setNote] = useState('');
  // 同步去重用的 Set：state 异步更新，双击/连按 Enter 之间必须靠它挡住第二次。
  const submittingRef = useRef<Set<string>>(new Set());
  const [submittingIds, setSubmittingIds] = useState<Set<string>>(new Set());
  const adminId = useAuthStore((state) => state.userInfo?.id);
  const role = useAiOpsRole();
  // 开关未加载或加载失败时按关闭处理，避免渲染写按钮后 403。
  const { data: featuresData } = useRequest(aiOpsApi.getFeatures);
  const feedbackUiEnabled = featuresData?.feedbackUiEnabled === true;
  const evalEnabled = featuresData?.evalEnabled === true;
  const featuresReady = featuresData != null;
  const canTriage = canTriageFeedback(role) && feedbackUiEnabled;
  // 「加入回归」写的是评测集，评测关闭时后端必 403；提前禁用并说明原因。
  const regressionWriteReason = !featuresReady
    ? '功能开关加载中…'
    : !evalEnabled
      ? 'AI 评测未启用（AI_EVAL_ENABLED=false），不能沉淀回归用例'
      : null;
  const canAddToRegression = (item: FeedbackRow) =>
    !regressionWriteReason && isModelProblem(item);
  const addToRegressionReason = (item: FeedbackRow) =>
    regressionWriteReason ??
    (isModelProblem(item)
      ? '将这条反馈加入回归评测集'
      : '仅模型答错、知识缺失、路由、提示词、语言或判定错误的反馈可加入回归');
  const rawTextPlaceholder = role === 'VIEWER' ? '只读账号不显示原文' : null;

  const updateFilter = (patch: Partial<FeedbackFilters>) => {
    const next = applyFeedbackFilters(
      new URLSearchParams(searchParams.toString()),
      patch,
    );
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
    setPage(1);
  };

  // URL 只保存 date-only；请求前转成显式时区的 ISO 区间，避免按服务器时区解释日期。
  const dayRange = toLocalDayRangeIso(fromDate, toDate);

  // URL 是筛选的唯一来源；直达链接或后退时也要回到第一页。
  useEffect(() => {
    setPage(1);
  }, [
    reviewStatus,
    failureKindFilter,
    resolutionFilter,
    signalFilter,
    queueFilter,
    trafficFilter,
    fromDate,
    toDate,
  ]);

  const {
    data: summaryData,
    loading: summaryLoading,
    error: summaryError,
    refresh: refreshSummary,
    refreshAsync: refreshSummaryAsync,
  } = useRequest(
    () =>
      chatApi.getFeedbackSummary({
        ...dayRange,
        traffic: trafficFilter || 'business',
      }),
    {
      refreshDeps: [fromDate, toDate, trafficFilter],
    },
  );

  const {
    data,
    loading,
    error,
    refresh,
    refreshAsync: refreshListAsync,
  } = useRequest(
    () =>
      chatApi.getFeedbackList({
        page,
        pageSize: FEEDBACK_PAGE_SIZE,
        ...(reviewStatus ? { reviewStatus } : {}),
        ...(failureKindFilter ? { failureKind: failureKindFilter } : {}),
        ...(resolutionFilter ? { resolution: resolutionFilter } : {}),
        ...(signalFilter ? { signal: signalFilter } : {}),
        ...(queueFilter !== 'ALL' ? { queue: queueFilter } : {}),
        traffic: trafficFilter || 'business',
        ...dayRange,
      } as any),
    {
      refreshDeps: [
        page,
        reviewStatus,
        failureKindFilter,
        resolutionFilter,
        signalFilter,
        queueFilter,
        trafficFilter,
        fromDate,
        toDate,
      ],
    },
  );

  const { data: datasetListData, refresh: refreshDatasets } = useRequest(
    aiQualityApi.listDatasets,
  );

  const summary = summaryData as AiFeedbackSummary | undefined;
  // 汇总与列表用同一套渲染状态推导，失败/加载/未知不靠各区块自行猜测。
  const summaryState = resolveRenderState({
    loading: summaryLoading,
    error: summaryError,
  });
  const reviewStatusCount = (value: ReviewStatus) =>
    summary ? countByValue(summary.byReviewStatus, 'status', value) : undefined;
  const resolutionCount = (value: string) =>
    summary
      ? countByValue(summary.byResolution, 'resolution', value)
      : undefined;
  const list = ((data as any)?.list ?? []) as FeedbackRow[];
  const datasetList: EvalDataset[] = Array.isArray(datasetListData)
    ? (datasetListData as EvalDataset[])
    : [];
  // e2e: 数据集由 harness 物化并整体覆盖，控制台写入不算数，不能作为回归落点。
  const writableDatasets = datasetList.filter(
    (dataset) => !isHarnessDataset(dataset),
  );
  const rawTotal = (data as any)?.total;
  const total: number | undefined =
    typeof rawTotal === 'number' ? rawTotal : undefined;
  // 处理掉当前页最后一条后，总数缩水会让页码越界。回退到最后一页重取一次，
  // 不能把「这一页空了」显示成「整个队列空了」。
  const lastPage =
    total != null
      ? Math.max(1, Math.ceil(total / FEEDBACK_PAGE_SIZE))
      : undefined;
  useEffect(() => {
    if (lastPage != null && page > lastPage) setPage(lastPage);
  }, [page, lastPage]);
  const listState = resolveRenderState({
    loading,
    error,
    isEmpty: list.length === 0,
  });
  // KPI 与下钻必须同口径：
  // - 「待分诊」是 actionable 队列（= summary.pending = 默认列表总数）；
  // - 按归因/处理结果的计数是全队列口径，下钻必须显式 `queue=ALL`，
  //   否则点进去会被默认 TODO 过滤，卡片数字和列表总数对不上。
  const kpis: Array<{
    label: string;
    value?: number;
    href: string;
    hint: string;
  }> = [
    {
      label: '待分诊',
      value: summary?.pending,
      href: withRange({ queue: 'TODO' }),
      hint: '可执行 · 未处理',
    },
    {
      label: '系统信号',
      value: summary?.signals,
      href: withRange({ queue: 'SIGNAL' }),
      hint: '隐式线索 · 未认领',
    },
    {
      label: '模型答错',
      value: countByValue(summary?.byFailureKind, 'failureKind', 'MODEL_ERROR'),
      href: withRange({ queue: 'ALL', failureKind: 'MODEL_ERROR' }),
      hint: '全部队列',
    },
    {
      label: '服务故障',
      value: countByValue(
        summary?.byFailureKind,
        'failureKind',
        'SERVICE_ERROR',
      ),
      href: withRange({ queue: 'ALL', failureKind: 'SERVICE_ERROR' }),
      hint: '全部队列',
    },
    {
      label: '误转',
      value: countByValue(
        summary?.byFailureKind,
        'failureKind',
        'UNEXPECTED_TRANSFER',
      ),
      href: withRange({ queue: 'ALL', failureKind: 'UNEXPECTED_TRANSFER' }),
      hint: '全部队列',
    },
    {
      label: '已进回归',
      value: countByValue(summary?.byResolution, 'resolution', 'ADDED_TO_EVAL'),
      href: withRange({ queue: 'ALL', resolution: 'ADDED_TO_EVAL' }),
      hint: '全部队列',
    },
  ];

  /** 409 = 别人先改了同一行；刷新拿新版本，避免用户对着旧数据反复失败。 */
  const isVersionConflict = (err: any) =>
    err?.response?.status === 409 || err?.status === 409;

  const triage = async (
    id: string,
    patch: {
      reviewStatus: ReviewStatus;
      resolution: 'CONFIRMED' | 'EXCLUDED' | 'NO_ISSUE';
      failureKind?: string;
      verdict?: 'correct' | 'incorrect';
      errorType?: string;
    },
    expectedVersion?: number,
    noteText?: string,
  ) => {
    // 同一条记录在请求飞行期间不接受第二次提交。
    if (submittingRef.current.has(id)) return false;
    submittingRef.current.add(id);
    setSubmittingIds((prev) => new Set(prev).add(id));
    setActionError('');
    setActionInfo('');
    try {
      await aiQualityApi.updateFeedback(id, {
        ...patch,
        ...(noteText ? { note: noteText } : {}),
        ...(expectedVersion != null ? { expectedVersion } : {}),
      } as any);
      // 必须等刷新完成再前进，否则候选列表还是旧数据，会跳过下一条。
      await Promise.all([refreshListAsync(), refreshSummaryAsync()]);
      return true;
    } catch (err: any) {
      if (isVersionConflict(err)) {
        await Promise.all([refreshListAsync(), refreshSummaryAsync()]);
        setActionError('这条反馈刚被他人更新，列表已刷新，请重试');
      } else {
        setActionError(err?.message ?? '分诊失败，请重试');
      }
      return false;
    } finally {
      submittingRef.current.delete(id);
      setSubmittingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const refreshAfterAction = async () => {
    await Promise.all([refreshListAsync(), refreshSummaryAsync()]);
  };

  /** 已确认问题的后续处理：修复待验证 / 关闭，不重复写人工评分。 */
  const applyResolution = async (
    id: string,
    resolution: 'FIXED_PENDING_VERIFY' | 'CLOSED',
    expectedVersion?: number,
  ) => {
    setActionError('');
    setActionInfo('');
    try {
      await aiQualityApi.updateFeedback(id, {
        resolution,
        ...(expectedVersion != null ? { expectedVersion } : {}),
      } as any);
      await refreshAfterAction();
      setActionInfo(`已标记为${labelOf(RESOLUTION_LABELS, resolution)}`);
    } catch (err: any) {
      if (isVersionConflict(err)) {
        await refreshAfterAction();
        setActionError('这条反馈刚被他人更新，列表已刷新，请重试');
      } else {
        setActionError(err?.message ?? '更新处理状态失败，请重试');
      }
    }
  };

  /**
   * 认领：仅空位可认领；已有他人认领时必须显式 takeOver 才覆盖。
   * 认领与处理完成分开——认领只写负责人，不改 reviewStatus/resolution。
   */
  const claimOwner = async (item: FeedbackRow) => {
    if (!adminId) {
      setActionError('未获取到当前管理员身份，无法认领');
      return;
    }
    const currentOwner = item.claimedBy ?? item.ownerAdminId ?? null;
    if (currentOwner === adminId) {
      setActionInfo('这条反馈已经由你认领');
      return;
    }
    const takeOver = Boolean(currentOwner);
    setActionError('');
    setActionInfo('');
    try {
      await aiQualityApi.updateFeedback(item.id, {
        ownerAdminId: adminId,
        ...(item.version != null ? { expectedVersion: item.version } : {}),
        ...(takeOver ? { takeOver: true } : {}),
      } as any);
      await refreshAfterAction();
      setActionInfo(takeOver ? '已接手，负责人是你' : '已认领，负责人是你');
    } catch (err: any) {
      if (isVersionConflict(err)) {
        await refreshAfterAction();
        setActionError('这条反馈刚被他人认领或更新，列表已刷新，请重试');
      } else {
        setActionError(err?.message ?? '认领失败，请重试');
      }
    }
  };

  /**
   * 批量排除只针对当前页的服务故障；模型答错永不进入批量，避免误伤。
   * 已排除/已忽略的条目不重复处理。
   */
  const batchExcludeTargets = list.filter(
    (item) =>
      item.failureKind === 'SERVICE_ERROR' &&
      item.resolution !== 'EXCLUDED' &&
      item.reviewStatus !== 'IGNORED',
  );

  const batchExcludeServiceErrors = async () => {
    if (batchExcludeTargets.length === 0) {
      setActionInfo('当前页没有可批量排除的服务故障');
      return;
    }
    const ok = window.confirm(
      `确认批量排除当前页 ${batchExcludeTargets.length} 条服务故障反馈？\n只会排除服务故障，模型答错不会受影响。`,
    );
    if (!ok) return;
    setActionError('');
    setActionInfo('');
    try {
      const result = await aiQualityApi.batchExcludeFeedback(
        batchExcludeTargets.map((item) => item.id),
      );
      await refreshAfterAction();
      const skipped = result?.skipped ?? [];
      setActionInfo(
        `已批量排除 ${result?.succeeded.length ?? 0} 条服务故障${
          skipped.length ? `，${skipped.length} 条跳过` : ''
        }`,
      );
      if (skipped.length) {
        setActionError(
          `跳过原因：${skipped
            .map(
              (item) =>
                `${item.id.slice(0, 8)} ${BATCH_EXCLUDE_SKIP_REASON[item.reason] ?? item.reason}`,
            )
            .join('；')}`,
        );
      }
    } catch (err: any) {
      setActionError(err?.message ?? '批量排除失败，请重试');
    }
  };

  const openAddToRegression = (item: FeedbackRow) => {
    // 按钮已禁用；这里再挡一次，防止程序化触发写出必 403 的请求。
    if (regressionWriteReason) {
      setActionError(regressionWriteReason);
      return;
    }
    setAddTarget(item);
    setAddDatasetId((current) =>
      writableDatasets.some((dataset) => dataset.id === current)
        ? current
        : (writableDatasets[0]?.id ?? ''),
    );
    setActionError('');
    setActionInfo('');
  };

  const addToRegression = async () => {
    if (!addTarget) return;
    if (regressionWriteReason) {
      setActionError(regressionWriteReason);
      return;
    }
    if (!addDatasetId) {
      setActionError('请先选择评测集');
      return;
    }
    const target = addTarget;
    if (!target.input?.trim()) {
      setActionError('这条反馈没有用户问题，无法生成回归用例');
      return;
    }
    const expected = window
      .prompt('期望答案 / 必须提到的要点（必填，作为回归判分标准）')
      ?.trim();
    if (!expected) {
      setActionError('回归用例必须填写期望答案，否则无法证明修复有效');
      return;
    }
    setAdding(true);
    setActionError('');
    setActionInfo('');
    try {
      const result = await aiQualityApi.createRegressionCase(target.id, {
        datasetId: addDatasetId,
        expected,
        ...(target.version != null ? { expectedVersion: target.version } : {}),
      });
      setAddTarget(null);
      setActionInfo(
        result?.created === false
          ? '这条反馈已在回归评测集中'
          : '已加入回归评测集',
      );
      await Promise.all([refresh(), refreshSummary(), refreshDatasets()]);
    } catch (err: any) {
      setActionError(err?.message ?? '加入回归失败，请重试');
    } finally {
      setAdding(false);
    }
  };

  const candidates = list.filter(
    (item) => !item.reviewStatus || item.reviewStatus === 'PENDING',
  );
  const reviewList = candidates;
  const current = reviewMode ? reviewList[reviewIndex] : null;

  useEffect(() => {
    if (!reviewMode) return;
    if (reviewList.length === 0) {
      setReviewMode(false);
      setReviewIndex(0);
      return;
    }
    if (reviewIndex >= reviewList.length) {
      setReviewIndex(reviewList.length - 1);
    }
  }, [reviewMode, reviewIndex, reviewList.length]);

  // 跳过只移动游标：不提交、不回队首。
  const skipReview = () => {
    setDecision(null);
    setNote('');
    setReviewIndex((index) =>
      Math.min(index + 1, Math.max(reviewList.length - 1, 0)),
    );
  };

  // 归因初值取该条自身归因，其次当前筛选值；切条必须重置，不能用固定值覆盖。
  const currentId = current?.id;
  const currentFailureKind =
    current?.failureKind ?? failureKindFilter ?? 'UNKNOWN';
  useEffect(() => {
    if (!reviewMode || !currentId) return;
    setFailureKind(currentFailureKind);
    // 备注属于单条记录，切条即清空。
    setNote('');
  }, [reviewMode, currentId, currentFailureKind]);

  const handleReview = async (kind: 'correct' | 'incorrect' | 'exclude') => {
    if (!current) return;
    const patch =
      kind === 'correct'
        ? {
            reviewStatus: 'REVIEWED' as const,
            resolution: 'NO_ISSUE' as const,
            verdict: 'correct' as const,
          }
        : kind === 'incorrect'
          ? {
              reviewStatus: 'REVIEWED' as const,
              resolution: 'CONFIRMED' as const,
              verdict: 'incorrect' as const,
              failureKind,
            }
          : {
              reviewStatus: 'IGNORED' as const,
              resolution: 'EXCLUDED' as const,
              failureKind,
            };
    const ok = await triage(
      current.id,
      patch,
      current.version,
      note.trim() || undefined,
    );
    if (ok) {
      setDecision(null);
      setNote('');
      // 提交成功后当前条目会被分诊移出候选，下一条顶到同一位置，索引保持不动。
    }
  };

  // 键盘监听只注册一次，通过 ref 调用最新的分诊逻辑，避免 effect 反复重建。
  const reviewActionRef = useRef(handleReview);
  reviewActionRef.current = handleReview;

  // 质检模式快捷键：J/K 或 ↑/↓ 切换，1/2/3 选判断，Enter 保存并下一条，Esc 退出。
  useEffect(() => {
    if (!reviewMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }
      switch (event.key) {
        case 'j':
        case 'J':
        case 'ArrowDown':
          event.preventDefault();
          setReviewIndex((index) =>
            Math.min(index + 1, Math.max(reviewList.length - 1, 0)),
          );
          setDecision(null);
          break;
        case 'k':
        case 'K':
        case 'ArrowUp':
          event.preventDefault();
          setReviewIndex((index) => Math.max(index - 1, 0));
          setDecision(null);
          break;
        case '1':
          event.preventDefault();
          setDecision('correct');
          break;
        case '2':
          event.preventDefault();
          setDecision('incorrect');
          break;
        case '3':
          event.preventDefault();
          setDecision('exclude');
          break;
        case 'Enter':
          if (decision) {
            event.preventDefault();
            void reviewActionRef.current(decision);
          }
          break;
        case 'Escape':
          event.preventDefault();
          setReviewMode(false);
          setDecision(null);
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [reviewMode, reviewList.length, decision]);

  return (
    <section className="space-y-3">
      {featuresReady && !feedbackUiEnabled ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          反馈分诊未启用（AI_FEEDBACK_UI_ENABLED=false）。当前只能查看，不能提交判断。
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {kpis.map(({ label, value, href, hint }) => (
          <Link
            key={label}
            href={href}
            aria-label={`${label}，查看对应反馈`}
            className="rounded-xl border p-3 transition-colors hover:border-blue-300 hover:bg-blue-50/50 dark:border-white/10 dark:hover:border-blue-500/40 dark:hover:bg-blue-500/5"
          >
            <div className="text-xs text-gray-500">{label}</div>
            <div className="text-lg font-semibold">
              {formatKnownCount(value, summaryState)}
            </div>
            <div className="text-[10px] text-gray-400">{hint}</div>
          </Link>
        ))}
      </div>

      <p className="rounded-lg bg-gray-50 px-3 py-2 text-xs leading-relaxed text-gray-500 dark:bg-white/5 dark:text-gray-400">
        读法：先看「待分诊」决定今天要处理多少；服务故障可批量排除，模型答错需逐条判断并沉淀回归。
        「系统信号」是待认领的线索池，不计入待办，也不与「待分诊」重叠；其余卡片的数字是全队列口径，包含已处理的历史。
      </p>

      {queueFilter === 'SIGNAL' ? (
        <div className="text-xs text-gray-500">
          系统信号 = 隐式线索（转人工 / 重复追问 /
          中途放弃）且尚未认领、未被排除的记录； 与「待分诊」队列不重叠。
        </div>
      ) : null}

      {summaryError ? (
        <AiErrorBanner
          message="反馈汇总加载失败，请重试"
          onRetry={refreshSummary}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-xs text-gray-500">
          分诊状态
          <select
            aria-label="反馈分诊状态"
            className="rounded-lg border px-3 py-1.5 text-sm dark:border-white/10 dark:bg-gray-800"
            value={reviewStatus}
            onChange={(e) => {
              updateFilter({
                reviewStatus: e.target.value as FeedbackFilters['reviewStatus'],
              });
            }}
          >
            <option value="">全部状态</option>
            {(
              Object.entries(REVIEW_STATUS_LABELS) as Array<
                [ReviewStatus, string]
              >
            ).map(([value, label]) => (
              <option key={value} value={value}>
                {withCount(label, reviewStatusCount(value))}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-gray-500">
          归因
          <select
            aria-label="归因筛选"
            className="rounded-lg border px-3 py-1.5 text-sm dark:border-white/10 dark:bg-gray-800"
            value={failureKindFilter}
            onChange={(e) => {
              updateFilter({
                failureKind: e.target.value as FeedbackFilters['failureKind'],
              });
            }}
          >
            <option value="">全部归因</option>
            {FAILURE_KIND_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-gray-500">
          处理状态
          <select
            aria-label="处理状态筛选"
            className="rounded-lg border px-3 py-1.5 text-sm dark:border-white/10 dark:bg-gray-800"
            value={resolutionFilter}
            onChange={(e) => {
              updateFilter({
                resolution: e.target.value as FeedbackFilters['resolution'],
              });
            }}
          >
            <option value="">全部处理状态</option>
            {RESOLUTION_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {withCount(option.label, resolutionCount(option.value))}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-gray-500">
          开始日期
          <input
            type="date"
            aria-label="反馈开始日期"
            className="rounded-lg border px-3 py-1.5 text-sm dark:border-white/10 dark:bg-gray-800"
            value={fromDate}
            onChange={(e) => updateFilter({ from: e.target.value })}
          />
        </label>
        <label className="flex items-center gap-2 text-xs text-gray-500">
          结束日期
          <input
            type="date"
            aria-label="反馈结束日期"
            className="rounded-lg border px-3 py-1.5 text-sm dark:border-white/10 dark:bg-gray-800"
            value={toDate}
            onChange={(e) => updateFilter({ to: e.target.value })}
          />
        </label>
        <label className="flex items-center gap-2 text-xs text-gray-500">
          队列
          <select
            aria-label="反馈队列筛选"
            className="rounded-lg border px-3 py-1.5 text-sm dark:border-white/10 dark:bg-gray-800"
            value={queueFilter}
            onChange={(e) => {
              updateFilter({
                queue: e.target.value as FeedbackFilters['queue'],
              });
            }}
          >
            {/* 默认待办：与 KPI「待分诊」同口径；全部队列要显式选择。 */}
            <option value="TODO">待分诊待办</option>
            <option value="SIGNAL">系统信号</option>
            <option value="ALL">全部队列</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-gray-500">
          流量口径
          <select
            aria-label="反馈流量口径筛选"
            className="rounded-lg border px-3 py-1.5 text-sm dark:border-white/10 dark:bg-gray-800"
            value={trafficFilter}
            onChange={(e) => {
              updateFilter({
                traffic: e.target.value as FeedbackFilters['traffic'],
              });
            }}
          >
            {FEEDBACK_TRAFFIC_VALUES.map((value) => (
              <option key={value} value={value}>
                {FEEDBACK_TRAFFIC_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-gray-500">
          来源信号
          <select
            aria-label="来源信号筛选"
            className="rounded-lg border px-3 py-1.5 text-sm dark:border-white/10 dark:bg-gray-800"
            value={signalFilter}
            onChange={(e) => {
              updateFilter({
                signal: e.target.value as FeedbackFilters['signal'],
              });
            }}
          >
            <option value="">全部信号</option>
            {Object.entries(SIGNAL_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {hasFeedbackFilters(filters) ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              updateFilter({
                reviewStatus: '',
                failureKind: '',
                resolution: '',
                signal: '',
                queue: '',
                traffic: '',
                from: '',
                to: '',
              });
            }}
          >
            清除筛选
          </Button>
        ) : null}
        <Button size="sm" variant="outline" onClick={refresh}>
          刷新
        </Button>
        {canTriage ? (
          <Button
            size="sm"
            variant="outline"
            disabled={batchExcludeTargets.length === 0}
            title={
              batchExcludeTargets.length === 0
                ? '当前页没有可批量排除的服务故障（模型答错不允许批量排除）'
                : '只批量排除当前页的服务故障，模型答错不会受影响'
            }
            onClick={() => void batchExcludeServiceErrors()}
          >
            批量排除服务故障（{batchExcludeTargets.length}）
          </Button>
        ) : null}
        {canTriage ? (
          <Button
            size="sm"
            onClick={() => {
              setReviewIndex(0);
              setDecision(null);
              setReviewMode(true);
            }}
          >
            开始质检
          </Button>
        ) : null}
        <span className="text-xs text-gray-500">
          共 {formatKnownCount(total, listState)} 条
        </span>
        {!canTriage ? (
          <span className="rounded-lg border px-2 py-0.5 text-xs text-gray-500 dark:border-white/10">
            只读
          </span>
        ) : null}
      </div>

      {error ? (
        <AiErrorBanner message="反馈列表加载失败，请重试" onRetry={refresh} />
      ) : null}
      {actionError ? (
        <AiErrorBanner
          message={actionError}
          onRetry={() => setActionError('')}
        />
      ) : null}
      {actionInfo ? (
        <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700 dark:border-green-500/30 dark:bg-green-500/10 dark:text-green-300">
          {actionInfo}
        </div>
      ) : null}

      {addTarget ? (
        <section className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 dark:border-emerald-500/30 dark:bg-emerald-500/5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">加入回归</h2>
            <button
              type="button"
              className="text-xs text-gray-500 hover:underline"
              onClick={() => setAddTarget(null)}
            >
              取消
            </button>
          </div>
          <p className="mt-1 text-xs text-gray-500">
            将这条反馈沉淀为一条评测用例。期望答案必填，提交时填写，作为回归判分标准。
          </p>
          <div className="mt-2 text-xs text-gray-500">
            问题：{addTarget.input ?? '-'} · 归因：
            {labelOf(FAILURE_KIND_LABELS, addTarget.failureKind)}
          </div>
          {writableDatasets.length === 0 ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-sm text-amber-700 dark:text-amber-300">
                {datasetList.length === 0
                  ? '先创建评测集'
                  : '现有数据集均为 e2e: 只读数据集，请先创建可写评测集'}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setAddTarget(null);
                  onGoToEval();
                }}
              >
                去创建评测集
              </Button>
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select
                aria-label="选择回归评测集"
                className="rounded-lg border px-3 py-1.5 text-sm dark:border-white/10 dark:bg-gray-800"
                value={addDatasetId}
                onChange={(e) => setAddDatasetId(e.target.value)}
              >
                <option value="">选择评测集</option>
                {writableDatasets.map((dataset) => (
                  <option key={dataset.id} value={dataset.id}>
                    {dataset.name}（{dataset._count?.cases ?? '未知'} 条用例）
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                disabled={adding || !addDatasetId}
                onClick={() => void addToRegression()}
              >
                {adding ? '加入中…' : '确认加入回归'}
              </Button>
            </div>
          )}
        </section>
      ) : null}

      {current ? (
        <section className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 dark:border-blue-500/30 dark:bg-blue-500/5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">
              质检 {reviewIndex + 1} / {reviewList.length}
            </h2>
            <button
              type="button"
              className="text-xs text-gray-500 hover:underline"
              onClick={() => {
                setReviewMode(false);
                setDecision(null);
              }}
            >
              退出质检
            </button>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="rounded-lg border bg-white p-3 text-sm dark:border-white/10 dark:bg-gray-900">
              <div className="mb-1 text-xs text-gray-500">用户问题</div>
              <div>{rawTextPlaceholder ?? current.input ?? '-'}</div>
              <div className="mb-1 mt-3 text-xs text-gray-500">AI 回答</div>
              <div className="max-h-40 overflow-y-auto text-gray-700 dark:text-gray-300">
                {rawTextPlaceholder ?? current.answer ?? '-'}
              </div>
              <div className="mt-3 text-xs text-gray-500">
                来源：{labelOf(SOURCE_LABELS, current.source)} · 信号：
                {current.signal
                  ? labelOf(SIGNAL_LABELS, current.signal)
                  : labelOf(VERDICT_LABELS, current.verdict)}
              </div>
              <div className="mt-3 grid gap-1 border-t pt-2 text-xs text-gray-500 dark:border-white/10">
                <div>
                  转人工原因：
                  {labelOf(TRANSFER_REASON_LABELS, current.transferReason)}
                </div>
                <div>处理客服：{handlerLabel(current.handlerId)}</div>
                <div>
                  负责人：
                  {ownerLabel(
                    current.claimedBy ?? current.ownerAdminId,
                    adminId,
                  )}
                </div>
                <div>处理结果：{feedbackOutcomeLabel(current)}</div>
              </div>
            </div>
            <div className="rounded-lg border bg-white p-3 dark:border-white/10 dark:bg-gray-900">
              <div className="mb-2 text-xs text-gray-500">这条怎么处理？</div>
              <label className="mb-2 flex flex-wrap items-center gap-2 text-xs text-gray-500">
                主要原因
                <select
                  aria-label="主要原因"
                  className="rounded-lg border px-3 py-1.5 text-sm text-gray-900 dark:border-white/10 dark:bg-gray-800 dark:text-gray-100"
                  value={failureKind}
                  onChange={(e) => setFailureKind(e.target.value)}
                >
                  {FAILURE_KIND_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  aria-pressed={decision === 'correct'}
                  onClick={() => setDecision('correct')}
                >
                  回答正确
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  aria-pressed={decision === 'incorrect'}
                  onClick={() => setDecision('incorrect')}
                >
                  确认问题
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  aria-pressed={decision === 'exclude'}
                  onClick={() => setDecision('exclude')}
                >
                  排除
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    !adminId ||
                    (current.claimedBy ?? current.ownerAdminId) === adminId
                  }
                  title={
                    !adminId
                      ? '未获取到当前管理员身份'
                      : (current.claimedBy ?? current.ownerAdminId) === adminId
                        ? '你已经是这条反馈的负责人'
                        : (current.claimedBy ?? current.ownerAdminId)
                          ? '从其他管理员手中接手'
                          : '把负责人设为当前管理员'
                  }
                  onClick={() => void claimOwner(current)}
                >
                  {(current.claimedBy ?? current.ownerAdminId) === adminId
                    ? '已认领'
                    : (current.claimedBy ?? current.ownerAdminId)
                      ? '接手'
                      : '认领'}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canAddToRegression(current)}
                  title={addToRegressionReason(current)}
                  onClick={() => openAddToRegression(current)}
                >
                  加入回归
                </Button>
                <Button size="sm" variant="outline" onClick={skipReview}>
                  跳过
                </Button>
              </div>
              {decision ? (
                <div className="mt-2 rounded-lg border border-gray-200 p-2 dark:border-white/10">
                  <label className="flex flex-col gap-1 text-xs text-gray-500">
                    备注（可选）
                    <input
                      aria-label="备注"
                      className="rounded-lg border px-2 py-1 text-sm text-gray-900 dark:border-white/10 dark:bg-gray-800 dark:text-gray-100"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                  </label>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={submittingIds.has(current.id)}
                      onClick={() => void handleReview(decision)}
                    >
                      {submittingIds.has(current.id) ? '提交中…' : '提交判断'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={submittingIds.has(current.id)}
                      onClick={() => {
                        setDecision(null);
                        setNote('');
                      }}
                    >
                      取消备注
                    </Button>
                  </div>
                </div>
              ) : null}
              <div className="mt-3 rounded-lg bg-gray-50 px-2 py-1.5 text-xs text-gray-500 dark:bg-white/5">
                当前选择：
                {decision ? DECISION_LABELS[decision] : '按 1 / 2 / 3 选择'}
                {' · '}按 Enter 保存并下一条
              </div>
              <div className="mt-1 text-xs text-gray-400">
                快捷键：J / K 或 ↑ / ↓ 切换 · 1 正确 · 2 确认 · 3 排除 · Enter
                保存并下一条 · Esc 退出
              </div>
              <a
                className="mt-3 inline-block text-xs text-blue-600 hover:underline"
                href={`/ai-ops/context?conversationId=${current.conversationId}`}
              >
                查看完整上下文
              </a>
            </div>
          </div>
          <EvidencePanel
            conversationId={current.conversationId}
            messageId={current.messageId}
            traceId={current.traceId}
          />
        </section>
      ) : null}

      <div className="overflow-x-auto rounded-xl border border-gray-100 dark:border-white/10">
        <table className="min-w-full text-sm">
          <thead className="bg-gray-50 text-left dark:bg-white/5">
            <tr>
              {[
                '时间',
                '来源',
                '流量',
                '判定/信号',
                '归因',
                '处理结果',
                '负责人',
                '诊断',
                '用户问题',
                'AI 回答',
                '备注',
                '操作',
              ].map((h) => (
                <th key={h} className="whitespace-nowrap px-3 py-2">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {listState.kind === 'loading' ? (
              <tr>
                <td
                  colSpan={12}
                  className="px-3 py-6 text-center text-gray-400"
                >
                  加载中…
                </td>
              </tr>
            ) : listState.kind === 'error' ? null : listState.kind ===
              'empty' ? (
              <tr>
                <td
                  colSpan={12}
                  className="px-3 py-6 text-center text-gray-400"
                >
                  暂无反馈
                </td>
              </tr>
            ) : (
              list.map((item) => (
                <tr
                  key={item.id}
                  className="border-t border-gray-100 dark:border-white/5"
                >
                  <td className="px-3 py-2">
                    {formatDateTime(item.createdAt)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {labelOf(SOURCE_LABELS, item.source)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] ${trafficBadgeClass(item.trafficKind)}`}
                    >
                      {FEEDBACK_TRAFFIC_KIND_LABELS[item.trafficKind ?? 'real']}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {item.verdict
                      ? labelOf(VERDICT_LABELS, item.verdict)
                      : item.signal
                        ? labelOf(SIGNAL_LABELS, item.signal)
                        : '-'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {labelOf(FAILURE_KIND_LABELS, item.failureKind)}
                    {FAILURE_KIND_NEXT_STEP[item.failureKind ?? 'UNKNOWN'] ? (
                      <div className="mt-0.5 max-w-[240px] whitespace-normal text-[11px] text-gray-500">
                        {FAILURE_KIND_NEXT_STEP[item.failureKind ?? 'UNKNOWN']}
                      </div>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {feedbackOutcomeLabel(item)}
                    {item.reviewStatus === 'REVIEWED' &&
                    item.resolution === 'FIXED_PENDING_VERIFY' ? (
                      <span
                        className="ml-1 rounded border border-amber-300 px-1 py-0.5 text-[10px] text-amber-700 dark:border-amber-500/40 dark:text-amber-300"
                        title="下一轮评测通过后自动关闭；判定失败会打回并记录回退时间"
                      >
                        待验
                      </span>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {ownerLabel(item.claimedBy ?? item.ownerAdminId, adminId)}
                  </td>
                  <td className="px-3 py-2">
                    <DiagnosisBadges item={item} />
                  </td>
                  <td
                    className="max-w-[260px] truncate px-3 py-2"
                    title={rawTextPlaceholder ?? item.input ?? ''}
                  >
                    {rawTextPlaceholder ?? item.input ?? '-'}
                  </td>
                  <td
                    className="max-w-[320px] truncate px-3 py-2 text-gray-600 dark:text-gray-300"
                    title={rawTextPlaceholder ?? item.answer ?? ''}
                  >
                    {rawTextPlaceholder ?? item.answer ?? '-'}
                  </td>
                  <td
                    className="max-w-[220px] truncate px-3 py-2"
                    title={item.note ?? ''}
                  >
                    {item.note ?? '-'}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-2">
                      {canTriage ? (
                        <>
                          <Button
                            size="sm"
                            onClick={() =>
                              void triage(item.id, {
                                reviewStatus: 'REVIEWED',
                                resolution: 'CONFIRMED',
                                failureKind: item.failureKind ?? 'UNKNOWN',
                              })
                            }
                          >
                            确认问题
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              void triage(
                                item.id,
                                {
                                  reviewStatus: 'IGNORED',
                                  resolution: 'EXCLUDED',
                                  failureKind: item.failureKind ?? 'UNKNOWN',
                                },
                                item.version,
                              )
                            }
                          >
                            排除
                          </Button>
                          {adminId &&
                          (item.claimedBy ?? item.ownerAdminId) !== adminId ? (
                            <Button
                              size="sm"
                              variant="outline"
                              title={
                                (item.claimedBy ?? item.ownerAdminId)
                                  ? '从其他管理员手中接手'
                                  : '把负责人设为当前管理员'
                              }
                              onClick={() => void claimOwner(item)}
                            >
                              {(item.claimedBy ?? item.ownerAdminId)
                                ? '接手'
                                : '认领'}
                            </Button>
                          ) : null}
                          {item.resolution === 'CONFIRMED' ? (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  void applyResolution(
                                    item.id,
                                    'FIXED_PENDING_VERIFY',
                                    item.version,
                                  )
                                }
                              >
                                标记已修复待验证
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  void applyResolution(
                                    item.id,
                                    'CLOSED',
                                    item.version,
                                  )
                                }
                              >
                                关闭
                              </Button>
                            </>
                          ) : null}
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!canAddToRegression(item)}
                            title={addToRegressionReason(item)}
                            onClick={() => openAddToRegression(item)}
                          >
                            加入回归
                          </Button>
                        </>
                      ) : null}
                      <a
                        className="inline-flex items-center rounded-lg border px-2 py-1 text-xs hover:bg-gray-50 dark:border-white/10 dark:hover:bg-white/5"
                        href={`/ai-ops/context?conversationId=${item.conversationId}`}
                      >
                        查看上下文
                      </a>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <div className="flex justify-end gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={page <= 1}
          onClick={() => setPage((p) => p - 1)}
        >
          上一页
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={
            typeof total === 'number' && page * FEEDBACK_PAGE_SIZE >= total
          }
          onClick={() => setPage((p) => p + 1)}
        >
          下一页
        </Button>
      </div>
    </section>
  );
}
