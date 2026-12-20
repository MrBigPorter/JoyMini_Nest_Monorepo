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
import { CalibrationDisagreementList } from '@/components/ai-ops/CalibrationDisagreementList';
import { DatasetListPanel } from '@/components/ai-ops/dataset-governance/DatasetListPanel';
import { DatasetDetailDrawer } from '@/components/ai-ops/dataset-governance/DatasetDetailDrawer';
import { DatasetCreateWizard } from '@/components/ai-ops/dataset-governance/DatasetCreateWizard';
import { SchemaCaseForm } from '@/components/ai-ops/dataset-governance/SchemaCaseForm';
import { DatasetImportPanel } from '@/components/ai-ops/dataset-governance/DatasetImportPanel';
import { DatasetPublishPanel } from '@/components/ai-ops/dataset-governance/DatasetPublishPanel';
import {
  caseSourceLabel,
  datasetCategoryOf,
  errorMessage,
  isLegacyRequiredFactsCase,
  requiredFactEssentialityLabel,
  requiredFactSourceSummary,
} from '@/components/ai-ops/dataset-governance/dataset-governance-lib';
import { useAuthStore } from '@/store/useAuthStore';
import { canTriageFeedback, useAiOpsRole } from '@/lib/ai-ops-permissions';
import { defaultTabForRole } from '@/lib/ai-ops-role-view';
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
  type FeedbackFilters,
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
  CategoryLabel,
  DocumentChunkDiff,
  DocumentChunkDiffEntry,
  EvalCaseHistory,
  EvalCaseVersionsResponse,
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
  ResultPager,
  RUN_STATUS_LABELS,
  EXECUTION_ERROR_LABELS,
  RESULT_VERDICT_LABELS,
  ANSWER_VERDICT_LABELS,
  KB_CHANGE_LABELS,
  KB_TRIGGER_STATUS_LABELS,
  EVAL_REGRESSION_ACTIONS_URL,
  formatPassRate,
  formatRate,
  formatDelta,
} from './quality-shared';
import type {
  EvidenceState,
  FeedbackRow,
  ReviewDecision,
  ReviewStatus,
  Tab,
} from './quality-shared';

/** 小样本门槛：低于它不构成发版证据（与判官校准最小样本一致）。 */
export const EVAL_SMALL_SAMPLE_THRESHOLD = 20;

/** 分类一致性矩阵的展示文案；title 仍保留原始 code。 */
const CATEGORY_LABEL_TEXT: Record<CategoryLabel, string> = {
  solved: '解决',
  partial: '部分',
  unsolved: '未解决',
};

export function kbTriggerErrorMessage(err: any): string {
  // 后端全局异常过滤器只透传 message；409 的在途运行链接已内联在 message 里。
  const body = err?.response?.data ?? err?.data;
  const message = body?.message ?? body?.error ?? err?.message;
  if (Array.isArray(message)) return message.join('；');
  if (typeof message === 'string' && message.trim()) return message;
  return '触发失败，请重试';
}

/**
 * 回归状态卡：当前语料 vs 上次全量快照。
 *
 * 三种状态必须一眼分开：没有基线（先跑全量）、已覆盖（无需子集）、
 * 有变更（列出文档与受影响用例，并给出可复制的子集命令）。
 */
function KbRegressionCard() {
  const { data: featuresData } = useRequest(aiOpsApi.getFeatures);
  // 评测关闭时后端对状态/触发接口一律 403；不发必失败的请求，直接说明原因。
  // undefined（加载中）按关闭处理，宁可晚一点显示，也不闪一下错误。
  const evalEnabled = featuresData?.evalEnabled === true;
  const featuresReady = featuresData != null;
  const { data, loading, error, refresh } = useRequest(
    aiQualityApi.kbRegressionStatus,
    { ready: evalEnabled },
  );
  const status = data as KbRegressionStatus | undefined;
  const role = useAiOpsRole();
  // 自动触发关闭时保留降级入口：本地给 shell 命令，远程给 Actions 链接。
  const triggerEnabled = featuresData?.evalTriggerEnabled === true;
  const canTrigger =
    (role === 'SUPER_ADMIN' || role === 'ADMIN') &&
    evalEnabled &&
    triggerEnabled;
  const localAdmin = isLocalAdmin();

  const { data: triggerData, refresh: refreshTrigger } = useRequest(
    aiQualityApi.kbRegressionTrigger,
    { ready: evalEnabled },
  );
  const trigger = triggerData as KbRegressionTriggerSummary | undefined;
  const active = trigger?.active ?? null;
  const lastFinished = trigger?.recent?.find(
    (item) => item.status === 'SUCCEEDED' || item.status === 'FAILED',
  );

  const [copyState, setCopyState] = useState('');
  const [triggering, setTriggering] = useState(false);
  const [triggerNotice, setTriggerNotice] = useState('');
  const [triggerError, setTriggerError] = useState('');
  const lastActiveId = useRef<string | null>(null);

  // 状态来自后端实时计算；旧版本/缺字段时按空处理，避免整页白屏。
  const changedDocs = status?.changedDocs ?? [];
  const affectedCaseIds = status?.affectedCaseIds ?? [];
  const uncoveredDocIds = status?.uncoveredDocIds ?? [];
  const pendingActivation = status?.pendingActivation ?? [];

  const changedDocIds = Array.from(
    new Set(changedDocs.map((item) => item.docId)),
  );
  const subsetCommand =
    status?.baseline && changedDocIds.length > 0
      ? [
          'E2E_SCOPE=subset',
          `E2E_DOC_IDS=${changedDocIds.join(',')}`,
          `E2E_BASE_RUN_ID=${status.baseline.runId}`,
          'E2E_KINDS=knowledge,multi',
          'node tools/eval/e2e/run.mjs',
        ].join(' ')
      : '';
  const canDeriveRun = Boolean(
    status?.baseline &&
    changedDocIds.length > 0 &&
    pendingActivation.length === 0 &&
    (status?.affectedCaseCount ?? 0) > 0,
  );

  const copyCommand = async () => {
    if (!subsetCommand) return;
    try {
      await navigator.clipboard.writeText(subsetCommand);
      setCopyState('已复制子集命令');
    } catch {
      setCopyState('浏览器阻止了复制，请手动选择命令复制');
    }
  };

  // 派发后每 10 秒拉一次状态；终态（active 归空）自动停止。
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      refreshTrigger();
    }, 10_000);
    return () => clearInterval(timer);
  }, [active?.id, active?.status, refreshTrigger]);

  // 在途触发结束：刷新回归状态，让「最近子集运行」回显。
  useEffect(() => {
    if (active?.id) {
      lastActiveId.current = active.id;
      return;
    }
    if (lastActiveId.current) {
      lastActiveId.current = null;
      refresh();
    }
  }, [active?.id, refresh]);

  const runSubset = async () => {
    if (!canTrigger || !canDeriveRun || !status?.baseline || triggering) return;
    const confirmed = window.confirm(
      [
        '确认运行子集回归？',
        '',
        `变更文档：${changedDocIds.length} 篇`,
        `受影响用例：${status.affectedCaseCount} 条`,
        '',
        '会在目标环境真实注册 4 个测试账号并消耗 AI 配额，GitHub 运行约 3–5 分钟。',
      ].join('\n'),
    );
    if (!confirmed) return;

    setTriggering(true);
    setTriggerNotice('');
    setTriggerError('');
    try {
      const result: KbRegressionTriggerResult =
        await aiQualityApi.triggerKbRegression();
      setTriggerNotice(
        result.githubRunUrl
          ? `已派发：${result.githubRunUrl}`
          : '已派发，正在关联 GitHub 运行…',
      );
      refreshTrigger();
    } catch (err: any) {
      setTriggerError(kbTriggerErrorMessage(err));
    } finally {
      setTriggering(false);
    }
  };

  return (
    <div className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-semibold">知识库回归</h3>
        {evalEnabled ? (
          <Button size="sm" variant="outline" onClick={refresh}>
            刷新状态
          </Button>
        ) : null}
        {loading && evalEnabled ? (
          <span className="text-xs text-gray-500">加载中…</span>
        ) : null}
      </div>

      {featuresReady && !evalEnabled ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
          评测未启用（AI_EVAL_ENABLED=false），知识库回归状态与触发不可用。
          开启后刷新本页即可查看。
        </div>
      ) : null}

      {error && evalEnabled ? (
        <div className="mt-3">
          <AiErrorBanner message="回归状态加载失败，请重试" onRetry={refresh} />
        </div>
      ) : null}

      {status && evalEnabled ? (
        <div className="mt-3 space-y-3 text-sm">
          <div className="space-y-1">
            <div className="text-xs text-gray-500">
              当前语料指纹（正在服务的正文与激活版本）
            </div>
            <code className="block break-all rounded-lg bg-gray-50 p-2 font-mono text-xs dark:bg-gray-800">
              {status.currentFingerprint}
            </code>
            <div className="text-xs text-gray-500">
              采集时间 {new Date(status.generatedAt).toLocaleString()}
              {status.baseline ? (
                <>
                  {' · '}上次全量{' '}
                  <span className="font-mono">
                    {status.baseline.runId.slice(0, 8)}
                  </span>{' '}
                  {status.baseline.finishedAt
                    ? new Date(status.baseline.finishedAt).toLocaleString()
                    : ''}
                </>
              ) : null}
            </div>
          </div>

          {status.needsFullRun ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
              还没有可用于对比的全量基线。请先跑一次全量回归，系统才能算出受影响用例；全量完成后来这里刷新。
            </div>
          ) : status.covered ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
              当前语料与上次全量一致，没有变更文档，无需跑子集。
            </div>
          ) : (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
              知识库有 {changedDocs.length} 篇文档变更，影响{' '}
              {status.affectedCaseCount} 条回归用例。建议先跑子集（约 2–5
              分钟）确认变更，发版前再跑一次全量。
            </div>
          )}

          {changedDocs.length > 0 ? (
            <div>
              <div className="mb-1 text-xs font-medium text-gray-500">
                变更文档
              </div>
              <div className="max-h-56 space-y-1 overflow-y-auto text-xs">
                {changedDocs.map((item) => (
                  <div
                    key={`${item.docId}|${item.locale}`}
                    className="rounded-lg border p-2 dark:border-white/10"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/knowledge?search=${encodeURIComponent(item.docId)}`}
                        className="font-mono underline decoration-dotted underline-offset-2 hover:text-blue-600"
                      >
                        {item.docId}
                      </Link>
                      <span className="text-gray-500">{item.locale}</span>
                      <span className="rounded border px-1 py-0.5 dark:border-white/10">
                        {KB_CHANGE_LABELS[item.change] ?? item.change}
                      </span>
                    </div>
                    <div className="mt-1 text-gray-500">
                      {item.change === 'added'
                        ? `新增 · 当前 v${item.current?.activeVersion ?? '-'} / ${
                            item.current?.activeChunkCount ?? '-'
                          } 块`
                        : item.change === 'removed'
                          ? `已删除 · 原 v${
                              item.previous?.activeVersion ?? '-'
                            } / ${item.previous?.activeChunkCount ?? '-'} 块`
                          : `旧版本 v${item.previous?.activeVersion ?? '-'} / ${
                              item.previous?.activeChunkCount ?? '-'
                            } 块 → 新版本 v${
                              item.current?.activeVersion ?? '-'
                            } / ${item.current?.activeChunkCount ?? '-'} 块`}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {status.affectedCaseCount > 0 ? (
            <details className="text-xs">
              <summary className="cursor-pointer text-gray-500">
                受影响用例（{status.affectedCaseCount}）
              </summary>
              <div className="mt-1 flex flex-wrap gap-1">
                {affectedCaseIds.map((caseId) => (
                  <span
                    key={caseId}
                    className="rounded border px-1 py-0.5 font-mono dark:border-white/10"
                  >
                    {caseId}
                  </span>
                ))}
              </div>
            </details>
          ) : null}

          {uncoveredDocIds.length > 0 ? (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
              以下变更文档没有任何用例覆盖，子集无法证明它们的改动：
              <span className="ml-1 font-mono">
                {uncoveredDocIds.map((docId, index) => (
                  <Fragment key={docId}>
                    {index > 0 ? ', ' : ''}
                    <Link
                      href={`/knowledge?search=${encodeURIComponent(docId)}`}
                      className="underline decoration-dotted underline-offset-2 hover:text-red-900"
                    >
                      {docId}
                    </Link>
                  </Fragment>
                ))}
              </span>
              。请先补充用例。
            </div>
          ) : null}

          {pendingActivation.length > 0 ? (
            <div className="rounded-lg border border-amber-200 p-3 text-xs text-amber-700 dark:border-amber-500/30 dark:text-amber-300">
              有 {pendingActivation.length}{' '}
              篇文档待激活或索引未完成，激活后指纹才会变化，子集应在激活后执行：
              <span className="ml-1 font-mono">
                {pendingActivation.map((item, index) => (
                  <Fragment key={item.docId}>
                    {index > 0 ? ', ' : ''}
                    <Link
                      href={`/knowledge?search=${encodeURIComponent(item.docId)}`}
                      className="underline decoration-dotted underline-offset-2 hover:text-amber-900"
                    >
                      {item.docId}
                    </Link>
                  </Fragment>
                ))}
              </span>
            </div>
          ) : null}

          {triggerEnabled ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  onClick={runSubset}
                  disabled={!canTrigger || !canDeriveRun || triggering}
                >
                  {triggering ? '派发中…' : '运行子集回归'}
                </Button>
                {!canTrigger && (role === 'SUPER_ADMIN' || role === 'ADMIN') ? (
                  <span className="text-xs text-gray-500">自动触发未开启</span>
                ) : !canTrigger ? (
                  <span className="text-xs text-gray-500">
                    只读角色仅可查看结果
                  </span>
                ) : null}
                {triggerNotice ? (
                  <span className="text-xs text-emerald-600">
                    {triggerNotice}
                  </span>
                ) : null}
              </div>
              {canTrigger && !canDeriveRun ? (
                <div className="text-xs text-gray-500">
                  运行参数尚不完整：需要全量基线、变更文档、用例覆盖，且无待激活文档。
                </div>
              ) : null}
              {triggerError ? (
                <div className="text-xs text-red-600">{triggerError}</div>
              ) : null}
              {active ? (
                <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300">
                  <div className="flex flex-wrap items-center gap-2">
                    <span>
                      子集回归：
                      {KB_TRIGGER_STATUS_LABELS[active.status] ?? active.status}
                    </span>
                    {active.githubRunUrl ? (
                      <a
                        className="underline"
                        href={active.githubRunUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        查看 GitHub 运行
                      </a>
                    ) : (
                      <span className="text-gray-500">
                        等待关联 GitHub 运行…
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-gray-500">
                    操作人 {active.requestedBy} · 目标 {active.targetApiBaseUrl}{' '}
                    · 派发 {new Date(active.createdAt).toLocaleString()}
                  </div>
                </div>
              ) : lastFinished ? (
                <div className="text-xs text-gray-500">
                  上次触发：
                  {KB_TRIGGER_STATUS_LABELS[lastFinished.status] ??
                    lastFinished.status}
                  {lastFinished.finishedAt
                    ? ` · ${new Date(lastFinished.finishedAt).toLocaleString()}`
                    : ''}
                  {lastFinished.githubRunUrl ? (
                    <>
                      {' · '}
                      <a
                        className="underline"
                        href={lastFinished.githubRunUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        查看运行
                      </a>
                    </>
                  ) : null}
                  {lastFinished.error ? ` · ${lastFinished.error}` : null}
                </div>
              ) : null}
            </div>
          ) : localAdmin ? (
            subsetCommand ? (
              <div>
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-gray-500">
                    复制子集命令（在仓库根目录执行）
                  </span>
                  <Button size="sm" variant="outline" onClick={copyCommand}>
                    复制子集命令
                  </Button>
                  {copyState ? (
                    <span className="text-xs text-gray-500">{copyState}</span>
                  ) : null}
                </div>
                <pre className="overflow-x-auto rounded-lg bg-gray-50 p-2 text-xs dark:bg-gray-800">
                  {subsetCommand}
                </pre>
              </div>
            ) : null
          ) : (
            <div className="rounded-lg border border-gray-200 p-3 text-xs text-gray-600 dark:border-white/10 dark:text-gray-400">
              自动触发未开启。请在 GitHub Actions 手动触发子集回归：
              <a
                className="ml-1 underline"
                href={EVAL_REGRESSION_ACTIONS_URL}
                target="_blank"
                rel="noreferrer"
              >
                打开 eval-regression
              </a>
            </div>
          )}

          {status.lastSubsetRun ? (
            <div className="text-xs text-gray-500">
              最近子集运行{' '}
              <span className="font-mono">
                {status.lastSubsetRun.id.slice(0, 8)}
              </span>
              {status.lastSubsetRun.finishedAt
                ? ` · ${new Date(
                    status.lastSubsetRun.finishedAt,
                  ).toLocaleString()}`
                : ''}{' '}
              · 语料稳定{' '}
              {status.lastSubsetRun.stable === true
                ? '是'
                : status.lastSubsetRun.stable === false
                  ? '否（不可作为证据）'
                  : '未知'}
              {status.lastSubsetRun.summary
                ? ` · 准确率 ${evalAccuracyText(status.lastSubsetRun.summary)}`
                : ''}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const EVIDENCE_CHECK_LABELS: Record<string, string> = {
  status: '运行状态',
  mode: '运行来源',
  scope: '运行范围',
  knowledgeFingerprint: '语料指纹字段',
  stable: '运行期间语料稳定',
  fingerprint: '指纹与当前语料一致',
  pendingActivation: '无待激活文档',
  codeVersion: '代码版本',
  datasetSnapshot: '数据集快照',
  judgeSpecVersion: '判官输入规范',
  metricSpecVersion: '指标定义版本',
  judgeErrorRate: '判官失败率',
  judgeAgreement: '判官一致性',
  executedCases: '执行用例完整',
  harnessFailureRate: 'harness 失败率',
};

export function EvalPanel() {
  const [showCreateWizard, setShowCreateWizard] = useState(false);
  const [caseForm, setCaseForm] = useState<{
    mode: 'create' | 'copy' | 'edit';
    caseId?: string;
    version?: number;
    value: Record<string, any>;
    reason: string;
  } | null>(null);
  const [caseFormSaving, setCaseFormSaving] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [casesJson, setCasesJson] = useState('[]');
  const [expectEdit, setExpectEdit] = useState<{
    caseId: string;
    text: string;
  } | null>(null);
  // 用例完整编辑：题干/预期答案/标签/判分条件；保存产生行级新版本。
  const [caseEdit, setCaseEdit] = useState<{
    caseId: string;
    version: number;
    question: string;
    expectedAnswer: string;
    tags: string;
    mustMention: string;
    expect: Record<string, any>;
    reason: string;
  } | null>(null);
  // 版本历史按需加载，不额外占用 useRequest 槽位。
  const [caseVersions, setCaseVersions] = useState<{
    caseId: string;
    data: EvalCaseVersionsResponse;
  } | null>(null);
  const [caseVersionsLoading, setCaseVersionsLoading] = useState(false);
  const [caseVersionsError, setCaseVersionsError] = useState('');
  // 恢复入口需要看到软删行；默认列表仍只显示在用用例。
  const [showDeleted, setShowDeleted] = useState(false);
  const [runId, setRunId] = useState('');
  const [mode, setMode] = useState<'STORED' | 'LIVE'>('STORED');
  const [baselineRunId, setBaselineRunId] = useState('');
  const [message, setMessage] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [pollRun, setPollRun] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [starting, setStarting] = useState(false);
  const [showEvidence, setShowEvidence] = useState(false);
  const [casesPage, setCasesPage] = useState(1);
  const [resultsPage, setResultsPage] = useState(1);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletingDataset, setDeletingDataset] = useState(false);
  // 单条结果的时间线是按需加载的，不做全量预取。
  const [historyCaseId, setHistoryCaseId] = useState<string | null>(null);
  const [history, setHistory] = useState<{
    caseId: string;
    data: EvalCaseHistory;
  } | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const role = useAiOpsRole();
  // 写入口统一由「有权限 + 开关开启」双重控制；缺一都不渲染按钮。
  // 开关未加载或加载失败时按关闭处理，宁可少给入口，也不要点了再吃 403。
  const { data: featuresData } = useRequest(aiOpsApi.getFeatures);
  const evalEnabled = featuresData?.evalEnabled === true;
  const featuresReady = featuresData != null;
  const canWriteEval =
    (role === 'SUPER_ADMIN' || role === 'ADMIN') && evalEnabled;
  const writeDisabledReason = !featuresReady
    ? '功能开关加载中…'
    : !evalEnabled
      ? 'AI 评测未启用，仅可查看历史结果'
      : '只读角色仅可查看结果';

  const {
    data: datasets,
    error: datasetsError,
    refresh: refreshDatasets,
  } = useRequest(aiQualityApi.listDatasets);
  const { data: dataset, refresh: refreshDataset } = useRequest(
    () =>
      selectedId
        ? aiQualityApi.getDataset(selectedId, {
            page: casesPage,
            includeDeleted: showDeleted || undefined,
          })
        : Promise.resolve(null),
    { refreshDeps: [selectedId, casesPage, showDeleted] },
  );
  // 运行中只轮询第一页：倒序后第一页就是最新结果，翻页留给终态运行。
  // 以服务端返回的状态为准，避免「刚启动、状态未回」时把用户翻页带进轮询。
  const runStatusRef = useRef<string | null>(null);
  const { data: run, refresh: refreshRun } = useRequest(
    () =>
      runId
        ? aiQualityApi.getRun(runId, {
            page: runStatusRef.current === 'RUNNING' ? 1 : resultsPage,
          })
        : Promise.resolve(null),
    {
      refreshDeps: [runId, pollRun, resultsPage],
      pollingInterval: pollRun ? 3000 : undefined,
    },
  );
  useEffect(() => {
    setCasesPage(1);
  }, [selectedId]);
  useEffect(() => {
    setResultsPage(1);
  }, [runId]);
  const {
    data: evidence,
    loading: evidenceLoading,
    error: evidenceError,
    refresh: refreshEvidence,
  } = useRequest(
    () =>
      showEvidence && runId
        ? aiQualityApi.getRunEvidence(runId)
        : Promise.resolve(null),
    { refreshDeps: [showEvidence, runId] },
  );
  // 差异只在运行登记了基线时请求；未登记基线不拿别的运行顶替。
  const { data: runDiff } = useRequest(
    () => {
      const current = run as EvalRun | null | undefined;
      return runId && current?.baselineRunId
        ? aiQualityApi.getRunDiff(runId, current.baselineRunId)
        : Promise.resolve(null);
    },
    {
      refreshDeps: [runId, (run as EvalRun | null | undefined)?.baselineRunId],
    },
  );
  // 判官校准：运行结束后才读；后端在样本 <20 时结构上不给百分比。
  const { data: calibration } = useRequest(
    () => {
      const current = run as EvalRun | null | undefined;
      return runId && current?.status === 'COMPLETED'
        ? aiQualityApi.getRunCalibration(runId)
        : Promise.resolve(null);
    },
    { refreshDeps: [runId, (run as EvalRun | null | undefined)?.status] },
  );
  // 只渲染真正的校准结果：老后端/异常返回没有 status 时不猜测、不崩。
  const calibrationCard =
    calibration &&
    (calibration.status === 'ok' || calibration.status === 'insufficientSample')
      ? calibration
      : null;

  // 样本级校准：独立于当前数据集，读取校准数据集最近一次 STORED 判分。
  // 判分只能由下面的按钮显式触发，保存标注/提升样本都不会自动开跑。
  const [sampleStarting, setSampleStarting] = useState(false);
  const [sampleRunId, setSampleRunId] = useState<string | null>(null);
  const [sampleRunning, setSampleRunning] = useState(false);
  const {
    data: sampleCalibration,
    error: sampleCalibrationError,
    refresh: refreshSampleCalibration,
  } = useRequest(aiOpsApi.getSampleCalibration);
  const { data: sampleRun } = useRequest(
    () =>
      sampleRunId
        ? aiQualityApi.getRun(sampleRunId, { page: 1, pageSize: 1 })
        : Promise.resolve(null),
    {
      refreshDeps: [sampleRunId],
      pollingInterval: sampleRunning ? 3000 : undefined,
    },
  );
  const sampleRunStatus = (sampleRun as EvalRun | null | undefined)?.status;
  // 只渲染真正的样本校准结果：旧后端/异常返回没有 scope 时不猜测、不崩。
  const sampleCalibrationCard =
    sampleCalibration?.scope === 'sample' ? sampleCalibration : null;
  const categoryAgreement = sampleCalibrationCard?.categoryAgreement ?? null;
  const categoryOk =
    categoryAgreement?.status === 'ok' ? categoryAgreement : null;
  useEffect(() => {
    if (!sampleRunning || !sampleRunStatus) return;
    if (
      sampleRunStatus === 'COMPLETED' ||
      sampleRunStatus === 'FAILED' ||
      sampleRunStatus === 'CANCELLED'
    ) {
      setSampleRunning(false);
      void refreshSampleCalibration();
    }
  }, [sampleRunning, sampleRunStatus, refreshSampleCalibration]);

  const startSampleCalibration = async () => {
    const calibrationDatasetId = sampleCalibrationCard?.datasetId;
    if (!calibrationDatasetId || sampleStarting || sampleRunning) return;
    if (
      !window.confirm(
        '确认对校准样本运行一次 STORED 判分？只调用判官模型，不调用聊天客服。',
      )
    ) {
      return;
    }
    setSampleStarting(true);
    try {
      const created = await aiQualityApi.startRun(calibrationDatasetId, {
        mode: 'STORED',
      });
      setSampleRunId(created.id);
      setSampleRunning(true);
      setMessage('校准判分已启动，完成后会自动刷新结果。');
    } catch (err: any) {
      if (err?.response?.status === 409) {
        const existingId = err.response.data?.runId;
        if (existingId) {
          setSampleRunId(existingId);
          setSampleRunning(true);
        }
        setMessage('校准数据集已有运行中的判分，请等待完成');
      } else {
        setMessage(errorMessage(err, '启动校准判分失败'));
      }
    } finally {
      setSampleStarting(false);
    }
  };
  const loadCaseHistory = async (caseId: string) => {
    setHistoryError('');
    setHistory(null);
    if (!runId) {
      setHistoryError('缺少运行 ID，无法加载时间线');
      return;
    }
    setHistoryLoading(true);
    try {
      const data = await aiQualityApi.getCaseHistory(runId, caseId);
      setHistory({ caseId, data });
    } catch (err: any) {
      setHistoryError(err?.message ?? '时间线加载失败');
    } finally {
      setHistoryLoading(false);
    }
  };
  const toggleCaseHistory = (caseId: string) => {
    if (historyCaseId === caseId) {
      setHistoryCaseId(null);
      return;
    }
    setHistoryCaseId(caseId);
    void loadCaseHistory(caseId);
  };
  // 切换 runId 后、首次请求返回前，ahooks 会保留上一条运行的 data；
  // 状态必须归属当前 runId，否则会拿旧运行的状态驱动轮询。
  const runDetail = run as EvalRun | null | undefined;
  const runStatus =
    runDetail && runDetail.id === runId ? runDetail.status : null;
  // 运行结束（含取消）后，数据集卡片与“基线”下拉各刷新一次。
  // 用 runId+状态去重：取消路径会先显式刷新，随后的状态变更不能重复刷。
  const lastRunRefreshRef = useRef('');
  const refreshRunDependents = (status: string | null | undefined) => {
    if (!status) return;
    const key = `${runId}:${status}`;
    if (lastRunRefreshRef.current === key) return;
    lastRunRefreshRef.current = key;
    void refreshDataset();
    void refreshDatasets();
  };
  const prevRunStatusRef = useRef<{
    runId: string;
    status: string | null;
  } | null>(null);
  useEffect(() => {
    const status = runStatus ?? null;
    const prev = prevRunStatusRef.current;
    // 只有同一次运行的 RUNNING → 终态才算“刚刚结束”；打开历史终态不算。
    const sameRun = prev?.runId === runId;
    prevRunStatusRef.current = { runId, status };
    runStatusRef.current = status;
    if (sameRun && prev.status === 'RUNNING' && isTerminalRunStatus(status)) {
      refreshRunDependents(status);
    }
    // 轮询由状态驱动，而不是「谁启动的」：从「最近运行」点进正在跑的运行、
    // 409 自动切入已有 RUNNING，都要能自动开始轮询。
    if (isTerminalRunStatus(status)) setPollRun(false);
    else if (status === 'RUNNING') setPollRun(true);
  }, [runId, runStatus]);
  useEffect(() => {
    setShowEvidence(false);
  }, [runId]);

  const handleDatasetCreated = async (created: EvalDataset) => {
    setShowCreateWizard(false);
    await refreshDatasets();
    selectDataset(created.id);
    setMessage('数据集已创建，可继续添加用例或导入');
  };

  const addCases = async () => {
    if (!selectedId) return;
    try {
      const parsed = JSON.parse(casesJson);
      if (!Array.isArray(parsed)) throw new Error('JSON 必须是数组');
      const result = await aiQualityApi.addCases(selectedId, { cases: parsed });
      const created = result?.created ?? parsed.length;
      const skipped = result?.skipped?.length;
      setMessage(
        skipped
          ? `已添加 ${created} 条用例，跳过 ${skipped} 条重复`
          : `已添加 ${created} 条用例`,
      );
      await refreshDataset();
      await refreshDatasets();
    } catch (err: any) {
      setMessage(errorMessage(err, '导入失败'));
    }
  };

  const openExpectEditor = (item: any) => {
    const mustMention = caseExpectation(item).mustMention;
    setExpectEdit({
      caseId: item.id,
      text: Array.isArray(mustMention) ? mustMention.join('\n') : '',
    });
  };

  const saveExpect = async (item: any) => {
    if (!selectedId || !expectEdit) return;
    const lines = expectEdit.text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      setMessage('判分条件不能为空：至少填写一条必含关键词');
      return;
    }
    if (lines.length > EVAL_INPUT_LIMITS.mustMention) {
      setMessage(`最多 ${EVAL_INPUT_LIMITS.mustMention} 条必含关键词`);
      return;
    }
    if (
      lines.some((line) => line.length > EVAL_INPUT_LIMITS.mustMentionLength)
    ) {
      setMessage(
        `每条必含关键词最多 ${EVAL_INPUT_LIMITS.mustMentionLength} 字符`,
      );
      return;
    }
    try {
      // 只提交 expect；非文本条件由后端字段级合并保留，expected 只读不改写。
      await aiQualityApi.updateCase(selectedId, item.id, {
        expect: { ...caseExpectation(item), mustMention: lines },
      });
      await refreshDataset();
      setExpectEdit(null);
      setMessage('用例已更新');
    } catch (err: any) {
      setMessage(errorMessage(err, '更新失败'));
    }
  };

  const openCaseEditor = (item: any) => {
    const mustMention = caseExpectation(item).mustMention;
    setCaseEdit({
      caseId: item.id,
      version: typeof item.version === 'number' ? item.version : 1,
      question: item.question ?? '',
      expectedAnswer: item.expectedAnswer ?? '',
      tags: Array.isArray(item.tags) ? item.tags.join(', ') : '',
      mustMention: Array.isArray(mustMention) ? mustMention.join('\n') : '',
      expect: caseExpectation(item),
      reason: '',
    });
    setMessage('');
  };

  const saveCase = async () => {
    if (!selectedId || !caseEdit) return;
    if (!caseEdit.question.trim()) {
      setMessage('题干不能为空');
      return;
    }
    const tags = caseEdit.tags
      .split(/[,，\n]/)
      .map((tag) => tag.trim())
      .filter(Boolean);
    if (tags.length > 20) {
      setMessage('标签最多 20 个');
      return;
    }
    if (tags.some((tag) => tag.length > 32)) {
      setMessage('每个标签最多 32 字符');
      return;
    }
    const lines = caseEdit.mustMention
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length > EVAL_INPUT_LIMITS.mustMention) {
      setMessage(`最多 ${EVAL_INPUT_LIMITS.mustMention} 条必含关键词`);
      return;
    }
    if (
      lines.some((line) => line.length > EVAL_INPUT_LIMITS.mustMentionLength)
    ) {
      setMessage(
        `每条必含关键词最多 ${EVAL_INPUT_LIMITS.mustMentionLength} 字符`,
      );
      return;
    }
    try {
      await aiQualityApi.updateCase(selectedId, caseEdit.caseId, {
        question: caseEdit.question.trim(),
        // 空字符串表示清空预期答案；后端按提交值覆盖。
        expectedAnswer: caseEdit.expectedAnswer.trim(),
        tags,
        // 非文本判分条件（动作/意图）原样保留，只覆盖必含关键词。
        expect: { ...caseEdit.expect, mustMention: lines },
        expectedCaseVersion: caseEdit.version,
        reason: caseEdit.reason || undefined,
      });
      await refreshDataset();
      await refreshCaseVersionsIfOpen(caseEdit.caseId);
      setCaseEdit(null);
      setMessage('用例已更新，已生成新版本');
    } catch (err: any) {
      // 题干重复 / 版本冲突等后端拒绝原因直接展示，失败不产生新版本。
      setMessage(errorMessage(err, '更新失败'));
    }
  };

  // 用例写操作改变行级版本区间；展开中的版本历史必须重读，否则显示过期区间。
  const refreshCaseVersionsIfOpen = async (caseId: string) => {
    if (!selectedId || caseVersions?.caseId !== caseId) return;
    try {
      const data = await aiQualityApi.listCaseVersions(selectedId, caseId);
      setCaseVersions({ caseId, data });
    } catch {
      setCaseVersions(null);
    }
  };

  const toggleCaseVersions = async (item: any) => {
    if (caseVersions?.caseId === item.id) {
      setCaseVersions(null);
      return;
    }
    if (!selectedId) return;
    setCaseVersionsError('');
    setCaseVersionsLoading(true);
    try {
      const data = await aiQualityApi.listCaseVersions(selectedId, item.id);
      setCaseVersions({ caseId: item.id, data });
    } catch (err: any) {
      setCaseVersionsError(errorMessage(err, '版本历史加载失败'));
    } finally {
      setCaseVersionsLoading(false);
    }
  };

  const caseFormValueFrom = (item: any, forCopy: boolean) => {
    const value: Record<string, any> = {
      question: item.question ?? '',
      answer: item.answer ?? '',
    };
    if (item.expectedAnswer != null) value.expectedAnswer = item.expectedAnswer;
    if (Array.isArray(item.requiredFacts) && item.requiredFacts.length > 0)
      value.requiredFacts = item.requiredFacts;
    if (item.expect !== undefined) value.expect = item.expect;
    if (item.expected !== undefined && item.expected !== null)
      value.expected = item.expected;
    if (item.metadata !== undefined && item.metadata !== null)
      value.metadata = item.metadata;
    if (Array.isArray(item.tags)) value.tags = item.tags;
    if (!forCopy && item.externalKey) value.externalKey = item.externalKey;
    return value;
  };

  const saveCaseForm = async (value: Record<string, any>) => {
    if (!selectedId || !caseForm) return;
    if (!value.question || !String(value.question).trim()) {
      setMessage('题干不能为空');
      return;
    }
    setCaseFormSaving(true);
    try {
      if (caseForm.mode === 'edit' && caseForm.caseId) {
        await aiQualityApi.updateCase(selectedId, caseForm.caseId, {
          question: String(value.question).trim(),
          answer: typeof value.answer === 'string' ? value.answer : '',
          expectedAnswer:
            typeof value.expectedAnswer === 'string'
              ? value.expectedAnswer
              : undefined,
          requiredFacts:
            Array.isArray(value.requiredFacts) && value.requiredFacts.length > 0
              ? value.requiredFacts
              : undefined,
          expect:
            value.expect && typeof value.expect === 'object'
              ? value.expect
              : undefined,
          expected: value.expected,
          metadata:
            value.metadata && typeof value.metadata === 'object'
              ? value.metadata
              : undefined,
          tags: Array.isArray(value.tags) ? value.tags : undefined,
          expectedCaseVersion: caseForm.version,
          reason: caseForm.reason || undefined,
        });
        await refreshDataset();
        await refreshCaseVersionsIfOpen(caseForm.caseId);
        setCaseForm(null);
        setMessage('用例已更新，已生成新版本');
      } else {
        const payload: Record<string, any> = {
          question: String(value.question).trim(),
          answer: typeof value.answer === 'string' ? value.answer : '',
          source: caseForm.mode === 'copy' ? 'clone' : 'manual',
        };
        if (value.externalKey) payload.externalKey = value.externalKey;
        if (typeof value.expectedAnswer === 'string' && value.expectedAnswer)
          payload.expectedAnswer = value.expectedAnswer;
        if (
          Array.isArray(value.requiredFacts) &&
          value.requiredFacts.length > 0
        )
          payload.requiredFacts = value.requiredFacts;
        if (value.expect && typeof value.expect === 'object')
          payload.expect = value.expect;
        if (value.expected !== undefined) payload.expected = value.expected;
        if (value.metadata && typeof value.metadata === 'object')
          payload.metadata = value.metadata;
        if (Array.isArray(value.tags)) payload.tags = value.tags;
        const result = await aiQualityApi.addCases(selectedId, {
          cases: [payload as any],
        });
        const created = result?.created ?? 0;
        const skipped = result?.skipped?.length ?? 0;
        await refreshDataset();
        setCaseForm(null);
        setMessage(
          created === 0 && skipped > 0
            ? '用例与现有题目重复，已跳过；请修改题干后重试'
            : caseForm.mode === 'copy'
              ? '已复制用例'
              : '用例已添加',
        );
      }
    } catch (err: any) {
      // 保存失败保留表单内容，避免用户重填。
      setMessage(errorMessage(err, '保存失败'));
    } finally {
      setCaseFormSaving(false);
    }
  };

  const restoreCase = async (item: any) => {
    if (!selectedId) return;
    try {
      await aiQualityApi.restoreCase(selectedId, item.id);
      await refreshDataset();
      await refreshCaseVersionsIfOpen(item.id);
      setMessage('用例已恢复');
    } catch (err: any) {
      setMessage(errorMessage(err, '恢复失败'));
    }
  };

  const removeCase = async (item: any) => {
    if (!selectedId) return;
    if (
      !window.confirm(
        '删除这条用例？（软删，可在「显示已删除」中恢复；历史运行不受影响）',
      )
    ) {
      return;
    }
    try {
      await aiQualityApi.deleteCase(selectedId, item.id);
      await refreshDataset();
      await refreshCaseVersionsIfOpen(item.id);
      setMessage('用例已删除，可恢复');
    } catch (err: any) {
      setMessage(errorMessage(err, '删除失败'));
    }
  };

  const start = async () => {
    // 双击/连点会在第一个请求落地前再发一次；后端有唯一索引兜底，
    // 前端也不该把两次点击都变成请求（第二个必然是 409）。
    if (!selectedId || starting) return;
    const isLive = mode === 'LIVE';
    const confirmText = isLive
      ? '确认启动实时评测？会真实调用 AI 客服与 judge 模型。'
      : '确认启动批量评测？会调用 judge 模型。';
    if (!window.confirm(confirmText)) return;
    setStarting(true);
    try {
      const created = await aiQualityApi.startRun(selectedId, {
        mode,
        ...(baselineRunId ? { baselineRunId } : {}),
      });
      setRunId(created.id);
      setPollRun(true);
      setMessage('已启动，正在轮询结果…');
    } catch (err: any) {
      // 409 = 该数据集已有 RUNNING（另一处/另一个管理员先启动）。
      // axios 原始 message 是英文 "Request failed with status code 409"，不能直接展示。
      if (err?.response?.status === 409) {
        const existingId = err.response.data?.runId;
        if (existingId) setRunId(existingId);
        setMessage('该评测集已有运行中的评测，请等待完成或先取消');
      } else {
        setMessage(errorMessage(err, '启动失败'));
      }
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    const current = run as EvalRun | null;
    if (!current || current.status !== 'RUNNING') return;
    if (!window.confirm('确认取消这次评测运行？已判分的用例结果会保留。')) {
      return;
    }
    setCancelling(true);
    try {
      await aiQualityApi.cancelRun(current.id);
      setPollRun(false);
      setMessage('已取消本次运行');
      await refreshRun();
      // 若服务端状态还没翻到 CANCELLED，这里先补一次；状态变更效果按 runId+状态去重。
      refreshRunDependents('CANCELLED');
    } catch (err: any) {
      setMessage(errorMessage(err, '取消失败'));
    } finally {
      setCancelling(false);
    }
  };

  const ds = dataset as
    | (EvalDataset & { cases: any[]; runs: EvalRun[] })
    | null;
  const runData = run as EvalRun | null;
  const runEvidence = evidence as RunEvidence | null | undefined;
  const list = Array.isArray(datasets) ? (datasets as EvalDataset[]) : [];
  const selectDataset = (id: string) => {
    setSelectedId(id);
    setBaselineRunId('');
    setRunId('');
    setMessage('');
    setAdvanced(false);
    setCaseForm(null);
    setDeleteConfirmOpen(false);
  };
  const selectedMeta = list.find((item) => item.id === selectedId);
  const harnessDataset = isHarnessDataset(ds) || isHarnessDataset(selectedMeta);
  const frozenDataset =
    (ds ? datasetCategoryOf(ds as EvalDataset) === 'frozen' : false) ||
    (selectedMeta ? datasetCategoryOf(selectedMeta) === 'frozen' : false);
  const datasetReadOnly = harnessDataset || frozenDataset;
  const readOnlyReason = harnessDataset
    ? 'harness 数据集只读，无法修改用例'
    : frozenDataset
      ? '数据集已冻结（只读），请克隆为新数据集后再修改'
      : undefined;
  const selectedCategory = selectedMeta
    ? datasetCategoryOf(selectedMeta)
    : ds
      ? datasetCategoryOf(ds as EvalDataset)
      : null;
  const protectedDeleteReason = harnessDataset
    ? '系统数据集受保护，不能删除'
    : frozenDataset
      ? '数据集已冻结（只读），不能删除；请先克隆为新数据集'
      : selectedCategory === 'canonical'
        ? '规范主评测集受保护，不能删除'
        : selectedCategory === 'system'
          ? '系统数据集受保护，不能删除'
          : null;
  const selectedCaseCount =
    ds?.casesTotal ??
    ds?._count?.cases ??
    selectedMeta?._count?.cases ??
    ds?.cases?.length ??
    0;
  const deleteTargetName = selectedMeta?.name ?? ds?.name ?? '评测集';
  const handleDeleteDataset = async () => {
    if (!selectedId || deletingDataset) return;
    setDeletingDataset(true);
    try {
      await aiQualityApi.deleteDataset(selectedId);
      setDeleteConfirmOpen(false);
      setSelectedId('');
      setCaseForm(null);
      setAdvanced(false);
      setMessage('数据集已删除');
      await refreshDatasets();
    } catch (err) {
      setDeleteConfirmOpen(false);
      setMessage(errorMessage(err, '删除失败'));
    } finally {
      setDeletingDataset(false);
    }
  };
  const lastRun = ds?.runs?.[0];
  const completedRuns = (ds?.runs ?? []).filter(
    (item) => item.status === 'COMPLETED',
  );

  return (
    <section className="space-y-4">
      <KbRegressionCard />
      {featuresReady && !evalEnabled ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          AI
          评测未启用（AI_EVAL_ENABLED=false）。当前只能查看历史结果，不能创建评测集、导入用例或启动运行。
        </div>
      ) : null}
      {featuresReady && evalEnabled && !canWriteEval ? (
        <div className="text-xs text-gray-500">{writeDisabledReason}</div>
      ) : null}
      {canWriteEval ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => setShowCreateWizard((v) => !v)}>
            创建评测集
          </Button>
        </div>
      ) : null}
      {message && !selectedId ? (
        <div className="text-sm text-gray-600 dark:text-gray-300">
          {message}
        </div>
      ) : null}

      {showCreateWizard && canWriteEval ? (
        <DatasetCreateWizard
          existingDatasets={list}
          onCancel={() => setShowCreateWizard(false)}
          onCreated={(created) => void handleDatasetCreated(created)}
        />
      ) : null}

      {datasetsError ? (
        <AiErrorBanner
          message="数据集列表加载失败，请重试"
          onRetry={() => void refreshDatasets()}
        />
      ) : list.length > 0 ? (
        <DatasetListPanel
          datasets={list}
          selectedId={selectedId}
          onSelect={selectDataset}
        />
      ) : null}

      {selectedId ? (
        <DatasetDetailDrawer
          open
          title={selectedMeta?.name ?? ds?.name ?? '评测集'}
          badge={
            <>
              {harnessDataset ? (
                <span className="rounded border border-gray-200 px-1.5 py-0.5 text-xs font-normal text-gray-500 dark:border-white/10">
                  harness 数据集 · 只读
                </span>
              ) : frozenDataset ? (
                <span className="rounded border border-amber-200 px-1.5 py-0.5 text-xs font-normal text-amber-700 dark:border-amber-500/30 dark:text-amber-300">
                  冻结集 · 只读
                </span>
              ) : null}
            </>
          }
          banner={
            message ? (
              <div className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2 text-sm text-gray-600 dark:border-white/10 dark:bg-gray-800 dark:text-gray-300">
                {message}
              </div>
            ) : null
          }
          onClose={() => {
            setSelectedId('');
            setCaseForm(null);
            setAdvanced(false);
            setDeleteConfirmOpen(false);
          }}
          tabs={[
            {
              key: 'overview',
              label: '概览',
              content: (
                <div className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900">
                  {frozenDataset ? (
                    <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                      数据集已冻结（只读），请克隆为新数据集后再修改。
                    </div>
                  ) : null}
                  <div className="mt-2 flex flex-wrap gap-6 text-sm">
                    <div>
                      <div className="text-xs text-gray-500">用例数</div>
                      <div className="font-medium">
                        {ds?.casesTotal ??
                          ds?._count?.cases ??
                          selectedMeta?._count?.cases ??
                          ds?.cases?.length ??
                          0}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-500">运行次数</div>
                      <div className="font-medium">
                        {ds?._count?.runs ??
                          ds?.runs?.length ??
                          selectedMeta?._count?.runs ??
                          0}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-500">
                        {lastRun
                          ? `最近一次${evalHeadline(lastRun).label}`
                          : '最近一次通过率'}
                      </div>
                      <div className="font-medium">
                        {lastRun
                          ? `${evalRateText(lastRun)}（${
                              labelOf(RUN_STATUS_LABELS, lastRun.status) || '-'
                            }）`
                          : '-'}
                      </div>
                    </div>
                  </div>
                  {canWriteEval ? (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={protectedDeleteReason !== null}
                        onClick={() => setDeleteConfirmOpen(true)}
                      >
                        删除数据集
                      </Button>
                      {protectedDeleteReason ? (
                        <span className="text-xs text-gray-500">
                          {protectedDeleteReason}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {(ds?.runs ?? []).length > 0 ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-500">
                      <span>最近运行</span>
                      {(ds?.runs ?? []).slice(0, 5).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={
                            runId === item.id
                              ? 'rounded border border-primary-500 px-1.5 py-0.5 text-primary-600 dark:border-primary-400 dark:text-primary-300'
                              : 'rounded border px-1.5 py-0.5 hover:border-primary-400 dark:border-white/10'
                          }
                          onClick={() => {
                            setRunId(item.id);
                            setPollRun(false);
                          }}
                        >
                          <span className="font-mono">
                            {item.id.slice(0, 8)}
                          </span>{' '}
                          ·{' '}
                          {labelOf(RUN_STATUS_LABELS, item.status) ||
                            item.status}{' '}
                          · {evalRateText(item)}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {harnessDataset ? (
                    <div className="mt-3 rounded-lg border border-gray-100 bg-gray-50 p-3 text-xs text-gray-600 dark:border-white/10 dark:bg-gray-800 dark:text-gray-300">
                      该数据集由 harness
                      生成，只读。回归验证请在仓库根目录执行子集命令，或走 CI。
                    </div>
                  ) : (
                    <div
                      id="eval-start-controls"
                      className="mt-3 flex flex-wrap items-end gap-2"
                    >
                      <label className="flex flex-col gap-1 text-xs text-gray-500">
                        评测模式
                        <select
                          aria-label="评测模式"
                          className="rounded-lg border px-3 py-2 text-sm text-gray-900 dark:border-white/10 dark:bg-gray-800 dark:text-gray-100"
                          value={mode}
                          onChange={(e) =>
                            setMode(
                              e.target.value === 'LIVE' ? 'LIVE' : 'STORED',
                            )
                          }
                        >
                          <option value="STORED">历史回答</option>
                          <option value="LIVE">实时跑 AI</option>
                        </select>
                      </label>
                      <label className="flex flex-col gap-1 text-xs text-gray-500">
                        对比基线（可选）
                        <select
                          aria-label="对比基线"
                          className="rounded-lg border px-3 py-2 text-sm text-gray-900 dark:border-white/10 dark:bg-gray-800 dark:text-gray-100"
                          value={baselineRunId}
                          onChange={(e) => setBaselineRunId(e.target.value)}
                        >
                          <option value="">不对比基线</option>
                          {completedRuns.map((item) => (
                            <option key={item.id} value={item.id}>
                              {/* 时间·模式·用例数·指标 + 当前基线标记：运营无需认 runId。 */}
                              {evalRunOptionLabel(item)}
                            </option>
                          ))}
                        </select>
                      </label>
                      {canWriteEval ? (
                        <Button size="sm" onClick={start} disabled={starting}>
                          {starting ? '启动中…' : '启动批量评测'}
                        </Button>
                      ) : null}
                    </div>
                  )}
                </div>
              ),
            },
            {
              key: 'cases',
              label: '用例',
              content: (
                <div className="space-y-4">
                  {ds && caseForm && canWriteEval && !datasetReadOnly ? (
                    <div className="rounded-xl border border-blue-200 bg-white p-4 dark:border-blue-500/30 dark:bg-gray-900">
                      <h3 className="mb-2 text-sm font-semibold">
                        {caseForm.mode === 'edit'
                          ? '编辑用例（Schema 表单）'
                          : caseForm.mode === 'copy'
                            ? '复制用例'
                            : '新增用例'}
                      </h3>
                      <SchemaCaseForm
                        key={`${caseForm.mode}-${caseForm.caseId ?? 'new'}`}
                        schema={
                          ds.inputSchema ?? selectedMeta?.inputSchema ?? null
                        }
                        value={caseForm.value}
                        onChange={(next) =>
                          setCaseForm((prev) =>
                            prev ? { ...prev, value: next } : prev,
                          )
                        }
                        onSubmit={(next) => void saveCaseForm(next)}
                        submitLabel="保存用例"
                        submitting={caseFormSaving}
                        onCancel={() => setCaseForm(null)}
                      />
                      {caseForm.mode === 'edit' ? (
                        <label className="mt-2 block text-xs text-gray-600 dark:text-gray-300">
                          变更原因（写入审计）
                          <input
                            aria-label="结构化编辑变更原因"
                            className="mt-1 w-full rounded-lg border px-2 py-1 text-sm dark:border-white/10 dark:bg-gray-800"
                            value={caseForm.reason}
                            onChange={(e) =>
                              setCaseForm((prev) =>
                                prev
                                  ? { ...prev, reason: e.target.value }
                                  : prev,
                              )
                            }
                          />
                        </label>
                      ) : null}
                    </div>
                  ) : null}
                  {ds ? (
                    <div className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold">
                          用例（{knownCasesTotal(ds) ?? '未知'}）
                        </h3>
                        <div className="flex flex-wrap items-center gap-2">
                          {canWriteEval && !datasetReadOnly ? (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                setCaseForm({
                                  mode: 'create',
                                  value: {},
                                  reason: '',
                                })
                              }
                            >
                              新增用例
                            </Button>
                          ) : null}
                          {canWriteEval && !datasetReadOnly ? (
                            <label className="flex items-center gap-1 text-xs text-gray-500">
                              <input
                                type="checkbox"
                                checked={showDeleted}
                                onChange={(e) =>
                                  setShowDeleted(e.target.checked)
                                }
                              />
                              显示已删除
                            </label>
                          ) : null}
                        </div>
                      </div>
                      <div className="space-y-2 text-xs">
                        {knownCasesTotal(ds) === 0 ? (
                          <div className="text-gray-400">
                            暂无用例，可在高级模式中导入。
                          </div>
                        ) : (
                          (ds.cases ?? []).map((c: any) => (
                            <div
                              key={c.id}
                              className="rounded-lg border p-2 dark:border-white/10"
                            >
                              <div className="font-medium">
                                {c.question}
                                {c.isDeleted ? (
                                  <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-[11px] text-red-700 dark:bg-red-500/10 dark:text-red-300">
                                    已删除
                                  </span>
                                ) : null}
                                {typeof c.version === 'number' ? (
                                  <span className="ml-2 text-[11px] text-gray-400">
                                    v{c.version}
                                  </span>
                                ) : null}
                              </div>
                              <div className="text-gray-500">{c.answer}</div>
                              {c.expectedAnswer ? (
                                <div className="mt-1 text-gray-500">
                                  预期答案：{c.expectedAnswer}
                                </div>
                              ) : null}
                              {Array.isArray(c.requiredFacts) &&
                              c.requiredFacts.length > 0 ? (
                                <div className="mt-1 space-y-1 text-gray-500">
                                  <div>
                                    必答事实
                                    {isLegacyRequiredFactsCase(c.requiredFacts)
                                      ? '（历史契约 v1 / legacy_v1，只读，需显式逐条确认迁移）：'
                                      : '（契约 v2）：'}
                                  </div>
                                  <ul className="space-y-0.5">
                                    {c.requiredFacts.map(
                                      (fact: any, factIndex: number) => {
                                        const sourceRefs = Array.isArray(
                                          fact?.sourceRefs,
                                        )
                                          ? fact.sourceRefs
                                          : [];
                                        return (
                                          <li
                                            key={`${fact?.factId ?? 'fact'}-${factIndex}`}
                                          >
                                            <div>
                                              [
                                              {requiredFactEssentialityLabel(
                                                fact?.essentiality,
                                              )}
                                              ]{' '}
                                              {fact?.factId
                                                ? `${fact.factId}：`
                                                : ''}
                                              {fact?.factText ?? ''}
                                            </div>
                                            {sourceRefs.map(
                                              (ref: any, refIndex: number) => (
                                                <div
                                                  key={refIndex}
                                                  className="pl-2 text-[11px] text-gray-400"
                                                >
                                                  来源 {refIndex + 1}：
                                                  {requiredFactSourceSummary(
                                                    ref,
                                                  ) || '无字段'}
                                                </div>
                                              ),
                                            )}
                                          </li>
                                        );
                                      },
                                    )}
                                  </ul>
                                </div>
                              ) : null}
                              {Array.isArray(c.tags) && c.tags.length > 0 ? (
                                <div className="mt-1 text-gray-400">
                                  标签：{c.tags.join('、')}
                                </div>
                              ) : null}
                              <div className="mt-1 text-gray-500">
                                判分条件（expect）：
                                {expectationText(c) || '未填写'}
                                {` · 来源：${caseSourceLabel(c.source)}`}
                                {c.externalKey
                                  ? ` · 外部键：${c.externalKey}`
                                  : ''}
                              </div>
                              {expectationConditions(c).length > 0 ? (
                                <div className="mt-1 text-gray-500">
                                  {expectationConditions(c).join(' · ')}
                                </div>
                              ) : null}
                              {c.expected != null ? (
                                <div className="mt-1 text-gray-400">
                                  兼容字段 expected（只读）：{expectedText(c)}
                                </div>
                              ) : null}
                              {expectEdit && expectEdit.caseId === c.id ? (
                                <div className="mt-2 space-y-1">
                                  <textarea
                                    aria-label="必含关键词"
                                    className="h-24 w-full rounded-lg border p-2 text-xs dark:border-white/10 dark:bg-gray-800"
                                    maxLength={
                                      EVAL_INPUT_LIMITS.mustMention *
                                      (EVAL_INPUT_LIMITS.mustMentionLength + 1)
                                    }
                                    value={expectEdit.text}
                                    onChange={(e) =>
                                      setExpectEdit({
                                        caseId: c.id,
                                        text: e.target.value,
                                      })
                                    }
                                  />
                                  <div className="text-gray-500">
                                    每行一条，最多{' '}
                                    {EVAL_INPUT_LIMITS.mustMention} 条、每条{' '}
                                    {EVAL_INPUT_LIMITS.mustMentionLength} 字符
                                  </div>
                                  <div className="flex gap-2">
                                    <Button
                                      size="sm"
                                      onClick={() => void saveExpect(c)}
                                    >
                                      保存判分条件
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => setExpectEdit(null)}
                                    >
                                      取消
                                    </Button>
                                  </div>
                                </div>
                              ) : null}
                              {caseEdit && caseEdit.caseId === c.id ? (
                                <div className="mt-2 space-y-2 rounded-lg border border-blue-200 p-2 dark:border-blue-500/30">
                                  <label className="block text-gray-600 dark:text-gray-300">
                                    题干
                                    <input
                                      aria-label="用例题干"
                                      className="mt-1 w-full rounded border px-2 py-1 dark:bg-gray-800"
                                      value={caseEdit.question}
                                      onChange={(e) =>
                                        setCaseEdit((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                question: e.target.value,
                                              }
                                            : prev,
                                        )
                                      }
                                    />
                                  </label>
                                  <label className="block text-gray-600 dark:text-gray-300">
                                    预期答案
                                    <textarea
                                      aria-label="预期答案"
                                      className="mt-1 h-20 w-full rounded border p-2 dark:bg-gray-800"
                                      maxLength={4000}
                                      value={caseEdit.expectedAnswer}
                                      onChange={(e) =>
                                        setCaseEdit((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                expectedAnswer: e.target.value,
                                              }
                                            : prev,
                                        )
                                      }
                                    />
                                  </label>
                                  <label className="block text-gray-600 dark:text-gray-300">
                                    标签（逗号或换行分隔）
                                    <input
                                      aria-label="用例标签"
                                      className="mt-1 w-full rounded border px-2 py-1 dark:bg-gray-800"
                                      value={caseEdit.tags}
                                      onChange={(e) =>
                                        setCaseEdit((prev) =>
                                          prev
                                            ? { ...prev, tags: e.target.value }
                                            : prev,
                                        )
                                      }
                                    />
                                  </label>
                                  <label className="block text-gray-600 dark:text-gray-300">
                                    判分条件（每行一条必含关键词）
                                    <textarea
                                      aria-label="用例必含关键词"
                                      className="mt-1 h-20 w-full rounded border p-2 dark:bg-gray-800"
                                      value={caseEdit.mustMention}
                                      onChange={(e) =>
                                        setCaseEdit((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                mustMention: e.target.value,
                                              }
                                            : prev,
                                        )
                                      }
                                    />
                                  </label>
                                  <label className="block text-gray-600 dark:text-gray-300">
                                    变更原因（写入审计）
                                    <input
                                      aria-label="用例变更原因"
                                      className="mt-1 w-full rounded border px-2 py-1 dark:bg-gray-800"
                                      value={caseEdit.reason}
                                      onChange={(e) =>
                                        setCaseEdit((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                reason: e.target.value,
                                              }
                                            : prev,
                                        )
                                      }
                                    />
                                  </label>
                                  <div className="flex gap-2">
                                    <Button
                                      size="sm"
                                      onClick={() => void saveCase()}
                                    >
                                      保存用例
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => setCaseEdit(null)}
                                    >
                                      取消
                                    </Button>
                                  </div>
                                </div>
                              ) : null}
                              {caseVersions?.caseId === c.id ? (
                                <div className="mt-2 space-y-1 rounded-lg border p-2 dark:border-white/10">
                                  <div className="font-medium">
                                    版本历史（当前 v
                                    {caseVersions!.data.currentVersion}）
                                  </div>
                                  {caseVersions!.data.versions.map(
                                    (version) => (
                                      <div
                                        key={version.id}
                                        className="text-gray-500"
                                      >
                                        v{version.version} · {version.question}
                                        <span className="ml-2 text-gray-400">
                                          {new Date(
                                            version.validFrom,
                                          ).toLocaleString()}{' '}
                                          –{' '}
                                          {version.validTo
                                            ? new Date(
                                                version.validTo,
                                              ).toLocaleString()
                                            : '至今'}
                                        </span>
                                      </div>
                                    ),
                                  )}
                                </div>
                              ) : null}{' '}
                              {caseVersionsLoading && !caseVersions ? (
                                <div className="mt-1 text-gray-400">
                                  版本历史加载中…
                                </div>
                              ) : null}
                              {caseVersionsError ? (
                                <div className="mt-1 text-red-600 dark:text-red-300">
                                  {caseVersionsError}
                                </div>
                              ) : null}
                              <div className="mt-1 flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  className="text-primary-600 hover:underline"
                                  onClick={() => void toggleCaseVersions(c)}
                                >
                                  {caseVersions?.caseId === c.id
                                    ? '收起版本'
                                    : '版本历史'}
                                </button>
                                {canWriteEval && !datasetReadOnly ? (
                                  c.isDeleted ? (
                                    <button
                                      type="button"
                                      className="text-primary-600 hover:underline"
                                      onClick={() => void restoreCase(c)}
                                    >
                                      恢复
                                    </button>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="text-primary-600 hover:underline"
                                        onClick={() => openCaseEditor(c)}
                                      >
                                        编辑用例
                                      </button>
                                      <button
                                        type="button"
                                        className="text-primary-600 hover:underline"
                                        onClick={() =>
                                          setCaseForm({
                                            mode: 'copy',
                                            value: caseFormValueFrom(c, true),
                                            reason: '',
                                          })
                                        }
                                      >
                                        复制用例
                                      </button>
                                      <button
                                        type="button"
                                        className="text-primary-600 hover:underline"
                                        onClick={() =>
                                          setCaseForm({
                                            mode: 'edit',
                                            caseId: c.id,
                                            version:
                                              typeof c.version === 'number'
                                                ? c.version
                                                : 1,
                                            value: caseFormValueFrom(c, false),
                                            reason: '',
                                          })
                                        }
                                      >
                                        结构化编辑
                                      </button>
                                      <button
                                        type="button"
                                        className="text-primary-600 hover:underline"
                                        onClick={() => openExpectEditor(c)}
                                      >
                                        编辑期望
                                      </button>
                                      <button
                                        type="button"
                                        className="text-red-600 hover:underline"
                                        onClick={() => void removeCase(c)}
                                      >
                                        删除
                                      </button>
                                    </>
                                  )
                                ) : null}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                      <ResultPager
                        page={casesPage}
                        total={knownCasesTotal(ds)}
                        onChange={setCasesPage}
                      />
                    </div>
                  ) : null}
                </div>
              ),
            },
            {
              key: 'import',
              label: '导入',
              content: (
                <div className="space-y-3">
                  {canWriteEval && !datasetReadOnly ? (
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        variant="outline"
                        aria-expanded={advanced}
                        onClick={() => setAdvanced((v) => !v)}
                      >
                        {advanced ? '收起高级模式' : '高级模式'}
                      </Button>
                    </div>
                  ) : null}
                  {ds ? (
                    <DatasetImportPanel
                      datasetId={selectedId}
                      schema={
                        ds.inputSchema ?? selectedMeta?.inputSchema ?? null
                      }
                      activeVersionId={
                        ds.activeVersionId ??
                        selectedMeta?.activeVersionId ??
                        null
                      }
                      canWrite={canWriteEval}
                      readOnly={datasetReadOnly}
                      readOnlyReason={
                        harnessDataset
                          ? 'harness 数据集只读，无法导入用例'
                          : readOnlyReason
                      }
                      onImported={() => {
                        void refreshDataset();
                        setMessage('用例已导入');
                      }}
                    />
                  ) : null}
                  {advanced && !datasetReadOnly && canWriteEval ? (
                    <div className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900">
                      <h3 className="mb-2 text-sm font-semibold">
                        高级模式：导入用例（JSON 数组）
                      </h3>
                      <textarea
                        aria-label="评测用例 JSON"
                        className="h-40 w-full rounded-lg border p-2 font-mono text-xs dark:border-white/10 dark:bg-gray-800"
                        value={casesJson}
                        onChange={(e) => setCasesJson(e.target.value)}
                      />
                      <div className="mt-2 flex gap-2">
                        <Button size="sm" onClick={addCases}>
                          导入用例
                        </Button>
                      </div>
                      <p className="mt-2 text-xs text-gray-500">
                        每条格式：
                        {`{"question":"...","answer":"...","expect":{"mustMention":["..."]}}`}
                      </p>
                    </div>
                  ) : null}
                </div>
              ),
            },
            {
              key: 'publish',
              label: '发布与版本',
              content: (
                <>
                  {ds || selectedMeta ? (
                    <DatasetPublishPanel
                      datasetId={selectedId}
                      activeVersionId={
                        ds?.activeVersionId ??
                        selectedMeta?.activeVersionId ??
                        null
                      }
                      canWrite={canWriteEval}
                      readOnly={datasetReadOnly}
                      readOnlyReason={
                        harnessDataset
                          ? 'harness 数据集只读，无法发布或回滚版本'
                          : readOnlyReason
                      }
                      onChanged={() => {
                        void refreshDataset();
                        void refreshDatasets();
                      }}
                    />
                  ) : null}
                </>
              ),
            },
          ]}
        />
      ) : null}
      {sampleCalibrationCard ? (
        <div
          data-testid="sample-calibration"
          className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900"
        >
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-sm font-semibold">样本校准</h3>
            <span className="rounded-lg border px-2 py-0.5 text-xs dark:border-white/10">
              {sampleCalibrationCard.status === 'ok'
                ? '可校准'
                : sampleCalibrationCard.status === 'insufficientSample'
                  ? '样本不足'
                  : sampleCalibrationCard.status === 'noRun'
                    ? '尚未判分'
                    : '尚无校准样本'}
            </span>
            <span className="text-xs text-gray-500">
              校准口径：已提升样本 · 人工分取查询时最新值
            </span>
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              disabled={
                !canWriteEval ||
                sampleStarting ||
                sampleRunning ||
                !sampleCalibrationCard.datasetId
              }
              title={canWriteEval ? undefined : writeDisabledReason}
              onClick={() => void startSampleCalibration()}
            >
              {sampleRunning
                ? '判分中…'
                : sampleStarting
                  ? '启动中…'
                  : '运行校准判分'}
            </Button>
          </div>

          {sampleCalibrationCard.status === 'ok' ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="text-xs text-gray-500">
                可比对样本 {sampleCalibrationCard.n} 条 · 一致{' '}
                {sampleCalibrationCard.agreements} 条
              </span>
              {sampleCalibrationCard.humanPassRate != null ? (
                <span className="text-xs text-gray-500">
                  人工通过率 {sampleCalibrationCard.humanPassRate}%
                </span>
              ) : null}
              {sampleCalibrationCard.judgePassRate != null ? (
                <span className="text-xs text-gray-500">
                  判官通过率 {sampleCalibrationCard.judgePassRate}%
                </span>
              ) : null}
              <span className="rounded border border-emerald-300 px-2 py-0.5 text-xs text-emerald-700 dark:border-emerald-500/30 dark:text-emerald-300">
                一致率 {sampleCalibrationCard.agreementRate}%
              </span>
            </div>
          ) : sampleCalibrationCard.status === 'insufficientSample' ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="rounded border border-amber-300 px-2 py-0.5 text-xs text-amber-700 dark:border-amber-500/30 dark:text-amber-300">
                样本不足（{sampleCalibrationCard.n}/
                {sampleCalibrationCard.threshold}
                ），不下结论
              </span>
            </div>
          ) : (
            <p className="mt-2 text-xs text-gray-500">
              {sampleCalibrationCard.note}
            </p>
          )}

          {categoryAgreement ? (
            <div
              data-testid="category-agreement"
              className="mt-3 border-t border-gray-100 pt-2 dark:border-white/10"
            >
              {categoryOk ? (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <span className="text-xs text-gray-500">
                      分类样本 {categoryOk.n} 条 · 对角一致{' '}
                      {categoryOk.agreements} 条
                    </span>
                    <span className="rounded border border-emerald-300 px-2 py-0.5 text-xs text-emerald-700 dark:border-emerald-500/30 dark:text-emerald-300">
                      分类一致率 {categoryOk.agreementRate}%
                    </span>
                    <span className="text-xs text-gray-500">
                      Cohen's κ{' '}
                      {categoryOk.cohenKappa == null
                        ? '不适用（期望一致率为 1）'
                        : categoryOk.cohenKappa.toFixed(3)}
                    </span>
                    <span className="text-xs text-gray-500">
                      加权 F1 {categoryOk.weightedF1.toFixed(3)}
                    </span>
                  </div>
                  <table className="text-xs">
                    <thead>
                      <tr className="text-gray-500">
                        <th className="pr-2 text-left font-normal">
                          判官 ＼ 人工
                        </th>
                        {categoryOk.labels.map((label) => (
                          <th
                            key={label}
                            title={label}
                            className="px-2 text-left font-normal"
                          >
                            {CATEGORY_LABEL_TEXT[label]}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {categoryOk.labels.map((judge) => (
                        <tr key={judge}>
                          <th
                            title={judge}
                            className="pr-2 text-left font-normal text-gray-500"
                          >
                            {CATEGORY_LABEL_TEXT[judge]}
                          </th>
                          {categoryOk.labels.map((human) => {
                            const count =
                              categoryOk.matrix.find(
                                (item) =>
                                  item.judge === judge && item.human === human,
                              )?.count ?? 0;
                            return (
                              <td
                                key={human}
                                className={
                                  judge === human
                                    ? 'px-2 font-medium text-emerald-700 dark:text-emerald-300'
                                    : 'px-2 text-gray-600 dark:text-gray-300'
                                }
                              >
                                {count}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <span className="text-xs text-gray-500">
                    分类排除：unsafe {categoryOk.excludedLabels.unsafe} 条 ·
                    abstain {categoryOk.excludedLabels.abstain} 条
                  </span>
                  <p className="text-xs text-gray-400">{categoryOk.note}</p>
                </div>
              ) : categoryAgreement.status === 'insufficientSample' ? (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="rounded border border-amber-300 px-2 py-0.5 text-xs text-amber-700 dark:border-amber-500/30 dark:text-amber-300">
                    分类样本不足（{categoryAgreement.n}/
                    {sampleCalibrationCard.threshold}），不下分类结论
                  </span>
                  <span className="text-xs text-gray-500">
                    排除 unsafe {categoryAgreement.excludedLabels.unsafe} 条 ·
                    abstain {categoryAgreement.excludedLabels.abstain} 条
                  </span>
                </div>
              ) : (
                <p className="mt-1 text-xs text-gray-500">
                  分类一致性不适用：{categoryAgreement.note}
                </p>
              )}
            </div>
          ) : null}

          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500">
            {sampleCalibrationCard.runId ? (
              <span>
                运行{' '}
                <span className="font-mono">
                  {sampleCalibrationCard.runId.slice(0, 8)}
                </span>
              </span>
            ) : null}
            {sampleCalibrationCard.judgeSpecVersion ? (
              <span>判官 {sampleCalibrationCard.judgeSpecVersion}</span>
            ) : null}
            {sampleCalibrationCard.metricFamily ? (
              <span>
                指标族{' '}
                {sampleCalibrationCard.metricFamily === 'verdict3'
                  ? '内部解决度'
                  : sampleCalibrationCard.metricFamily}
              </span>
            ) : null}
            {sampleCalibrationCard.unlinked > 0 ? (
              <span>未提升 {sampleCalibrationCard.unlinked} 条</span>
            ) : null}
            {sampleCalibrationCard.unmatched > 0 ? (
              <span>本次运行无结果 {sampleCalibrationCard.unmatched} 条</span>
            ) : null}
            {sampleCalibrationCard.unavailable > 0 ? (
              <span>判官未判定 {sampleCalibrationCard.unavailable} 条</span>
            ) : null}
            {sampleCalibrationCard.excluded > 0 ? (
              <span>人工侧不可用 {sampleCalibrationCard.excluded} 条</span>
            ) : null}
          </div>

          {sampleCalibrationCard.disagreements.length > 0 ? (
            <CalibrationDisagreementList
              disagreements={sampleCalibrationCard.disagreements}
            />
          ) : null}
          <div className="mt-1 text-xs text-gray-400">
            {sampleCalibrationCard.note}
          </div>
        </div>
      ) : sampleCalibrationError ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          样本校准读取失败；旧后端或不支持该校准口径时不影响其他评测功能。
        </div>
      ) : null}

      {runData ? (
        <div className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-sm font-semibold">评测运行</h3>
            <span className="rounded-lg border px-2 py-0.5 text-xs dark:border-white/10">
              {labelOf(RUN_STATUS_LABELS, runData.status)}
            </span>
            <span className="rounded-lg border px-2 py-0.5 text-xs dark:border-white/10">
              模式：
              {runData.mode === 'LIVE'
                ? '实时跑 AI'
                : runData.mode === 'EXTERNAL'
                  ? '外部 harness'
                  : '历史回答'}
            </span>
            {/* 判官整体不可用时准确率无从谈起：显示「判官不可用」，
                不把 0/0 或 0% 当成结论。旧运行没有标志位时只标「未记录」。 */}
            {evalJudgeStatus(runData.summary) !== 'ok' ? (
              <span className="rounded-lg border border-amber-300 px-2 py-0.5 text-xs text-amber-700 dark:border-amber-500/40 dark:text-amber-300">
                {evalJudgeStatusText(evalJudgeStatus(runData.summary))}
              </span>
            ) : (
              <span className="text-xs text-gray-500">
                {(() => {
                  const headline = evalHeadline(runData);
                  return `${headline.label} ${headline.value}`;
                })()}
              </span>
            )}
            {runData.mode !== 'EXTERNAL' &&
            typeof runData.summary?.validPassRate === 'number' ? (
              <span className="text-xs text-gray-500">
                有效通过率 {formatRate(runData.summary.validPassRate)}
                （只按已判定条目算）
              </span>
            ) : null}
            {runData.mode !== 'EXTERNAL' && runData.summary?.total != null ? (
              <span className="text-xs text-gray-500">
                已判定 {runData.summary.judged ?? '未记录'}
              </span>
            ) : null}
            {/* 覆盖率只属于外部运行（answer_accuracy 族）；旧运行没这个字段时
                显示「未记录」，不用 0 或推算值冒充。 */}
            {runData.mode === 'EXTERNAL' ? (
              <span className="text-xs text-gray-500">
                {typeof runData.summary?.coverage === 'number' &&
                typeof runData.summary?.judgedCases === 'number'
                  ? `已判 ${runData.summary.judgedCases} 条 · 覆盖率 ${formatRate(
                      runData.summary.coverage,
                    )}`
                  : '覆盖率 未记录'}
              </span>
            ) : null}
            {typeof runData.summary?.judgeErrorRate === 'number' ? (
              <span className="text-xs text-gray-500">
                判官失败率 {formatRate(runData.summary.judgeErrorRate)}
              </span>
            ) : null}
            {judgeKindEntries(runData.summary?.judgeErrorKinds).length > 0 ? (
              <span className="text-xs text-gray-500">
                判官失败类型{' '}
                {judgeKindEntries(runData.summary?.judgeErrorKinds)
                  .map((item) => `${item.kind} ${item.count}`)
                  .join(' · ')}
              </span>
            ) : null}
            <span className="text-xs text-gray-500">运行 ID：{runData.id}</span>
            {/* 钉住版本以运行时快照为准：回滚激活指针不会改写历史运行。 */}
            <span className="text-xs text-gray-500">
              钉住版本：
              {runData.pinnedVersions
                ? [
                    runData.pinnedVersions.datasetVersion
                      ? `数据集 v${runData.pinnedVersions.datasetVersion.version}`
                      : '数据集 未记录',
                    runData.pinnedVersions.variableMappingVersion
                      ? `映射 v${runData.pinnedVersions.variableMappingVersion.version}`
                      : '映射 未记录',
                    runData.pinnedVersions.evaluators.length > 0
                      ? `判官 ${runData.pinnedVersions.evaluators
                          .map(
                            (item) =>
                              `${item.evaluatorName ?? item.evaluatorKey ?? item.evaluatorVersionId} v${item.version ?? '—'}（${item.model ?? '—'}/${item.vendor ?? '—'} · ${item.scoreType ?? '—'}）`,
                          )
                          .join(' · ')}`
                      : runData.pinnedVersions.taskJudge
                        ? `判官 ${runData.pinnedVersions.taskJudge.specVersion}（${runData.pinnedVersions.taskJudge.model ?? '—'}/${runData.pinnedVersions.taskJudge.vendor ?? '—'}）`
                        : '判官 未记录',
                  ].join('；')
                : '未记录'}
            </span>
            {(() => {
              const agreement = runData.summary?.judgeModelAgreement;
              if (!agreement) return null;
              return (
                <span className="text-xs text-gray-500">
                  模型间一致率{' '}
                  {agreement.status === 'measured' &&
                  typeof agreement.value === 'number'
                    ? `${(agreement.value * 100).toFixed(1)}%（${agreement.sampleSize} 条可计算，${agreement.evaluators?.length ?? 0} 个判官版本）`
                    : '不可计算（参与判官不足 2 路或缺分数）'}
                </span>
              );
            })()}
            <span className="text-xs text-gray-500">
              运行范围：
              {runData.scope === 'full'
                ? '全量'
                : runData.scope === 'subset'
                  ? '受影响子集'
                  : '未记录'}
            </span>
            <span className="text-xs text-gray-500">
              指标族：{runData.metricFamily ?? '未记录'}
            </span>
            <span className="text-xs text-gray-500">
              已处理 {runData.summary?.processed ?? '未记录'} / 共{' '}
              {runData.summary?.total ?? '未记录'}
            </span>
            <span className="text-xs text-gray-500">
              失败类别：{runData.summary?.failureCategory ?? '未记录'}
            </span>
            {runData.executionErrorKind ? (
              <span className="text-xs text-gray-500">
                执行错误：
                {labeledCode(
                  EXECUTION_ERROR_LABELS,
                  runData.executionErrorKind,
                )}
              </span>
            ) : null}
            {runData.mode !== 'EXTERNAL' &&
            typeof runData.judgeSampleCount === 'number' ? (
              <span className="text-xs text-gray-500">
                判官采样 {runData.judgeSampleCount} 次/条
              </span>
            ) : null}
            {runData.status === 'RUNNING' && canWriteEval ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void cancel()}
                disabled={cancelling}
              >
                {cancelling ? '取消中…' : '取消运行'}
              </Button>
            ) : null}
            {runData.status !== 'RUNNING' ? (
              <Button
                size="sm"
                variant="outline"
                aria-expanded={showEvidence}
                onClick={() => {
                  if (showEvidence) {
                    setShowEvidence(false);
                  } else {
                    setShowEvidence(true);
                  }
                }}
              >
                {showEvidence ? '收起发布证据' : '查看发布证据'}
              </Button>
            ) : null}
            {runId && runData.status === 'COMPLETED' ? (
              <a
                href={`/ai-ops/annotations?runId=${encodeURIComponent(runId)}`}
                className="rounded-md border border-gray-200 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 dark:border-white/10 dark:text-gray-300 dark:hover:bg-white/5"
              >
                去标注该运行会话
              </a>
            ) : null}
            {runData.summary?.total != null ? (
              runData.mode === 'EXTERNAL' ? (
                <span className="text-xs text-gray-500">
                  共 {runData.summary.total} 条 · 正确{' '}
                  {runData.summary.correct ?? '未记录'} · 错误{' '}
                  {runData.summary.incorrect ?? '未记录'} · 判官失败{' '}
                  {runData.summary.judgeError ?? '未记录'}
                </span>
              ) : (
                <span className="text-xs text-gray-500">
                  共 {runData.summary.total} 条 · 解决{' '}
                  {runData.summary.solved ?? '未记录'} · 部分{' '}
                  {runData.summary.partial ?? '未记录'} · 未解决{' '}
                  {runData.summary.unsolved ?? '未记录'}
                </span>
              )
            ) : null}
            {typeof runData.summary?.judged === 'number' ? (
              <span className="text-xs text-gray-500">
                完成判定 {runData.summary.judged} 条
                {typeof runData.summary.judgeErrorRate === 'number'
                  ? ` · 判官失败率 ${(runData.summary.judgeErrorRate * 100).toFixed(1)}%`
                  : ''}
              </span>
            ) : null}
            {runData.status === 'COMPLETED' &&
            typeof runData.summary?.judged === 'number' &&
            runData.summary.judged < EVAL_SMALL_SAMPLE_THRESHOLD ? (
              // 小样本的百分比看起来精确，其实只是噪声：先标注再谈分数。
              <span
                role="status"
                className="text-xs text-amber-700 dark:text-amber-300"
              >
                样本不足（{runData.summary.judged} 条 &lt;{' '}
                {EVAL_SMALL_SAMPLE_THRESHOLD}），仅供参考，不构成发版证据
              </span>
            ) : null}
            {!runData.baselineRunId && !harnessDataset && canWriteEval ? (
              <Button
                size="sm"
                variant="outline"
                aria-label="选择对比基线"
                onClick={() =>
                  document
                    .getElementById('eval-start-controls')
                    ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                }
              >
                选择对比基线
              </Button>
            ) : null}
            {typeof runData.summary?.baselinePassRate === 'number' ? (
              <span className="text-xs text-gray-500">
                基线{' '}
                {formatPassRate({
                  passRate: runData.summary.baselinePassRate,
                })}{' '}
                · 变化 {formatDelta(runData.summary.delta)} · 新增失败{' '}
                {runData.summary.newFailures ?? '未记录'} · 修复{' '}
                {runData.summary.fixed ?? '未记录'}
              </span>
            ) : null}
            {typeof runData.summary?.baselineAccuracy === 'number' ? (
              <span className="text-xs text-gray-500">
                基线准确率 {formatRate(runData.summary.baselineAccuracy)} · 变化{' '}
                {formatDelta(runData.summary.delta)} · 新增错误{' '}
                {runData.summary.newFailures ?? '未记录'} · 修复{' '}
                {runData.summary.fixed ?? '未记录'}
              </span>
            ) : null}
          </div>
          {runData.baselineRunId && runDiff ? (
            <div className="mt-3 rounded-lg border p-3 dark:border-white/10">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">与基线差异</span>
                <span className="text-xs text-gray-500">
                  基线运行{' '}
                  <span className="font-mono">
                    {runDiff.baselineRunId.slice(0, 8)}
                  </span>{' '}
                  · 指标族 {runDiff.metricFamily}
                </span>
              </div>
              {runDiff.comparable === false ? (
                // 不可比：只给原因，不给任何差异数字——假 delta 比没有更糟。
                <div
                  data-testid="diff-incomparable"
                  className="mt-2 text-xs text-gray-400"
                >
                  <div>两次运行不可比，未计算差异数字</div>
                  <ul className="mt-1 list-disc pl-5">
                    {(runDiff.incomparableReasons ?? []).map((reason) => (
                      <li key={reason}>{diffReasonLabel(reason)}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <>
                  <div className="mt-2 flex flex-wrap gap-3 text-xs">
                    {(
                      [
                        'newFailure',
                        'fixed',
                        'regressed',
                        'stillFailing',
                      ] as const
                    ).map((klass) => (
                      <span key={klass} data-testid={`diff-${klass}`}>
                        {DIFF_CLASS_LABELS[klass]}{' '}
                        {runDiff.counts ? runDiff.counts[klass] : '未知'}
                      </span>
                    ))}
                  </div>
                  <div className="mt-1 text-xs text-gray-500">
                    {runDiff.drift ? (
                      <div
                        data-testid="diff-drift"
                        className="flex flex-wrap gap-3"
                      >
                        <span>样本 {runDiff.drift.sample} 条</span>
                        <span>
                          翻转 {runDiff.drift.flips} 条
                          {runDiff.drift.flipRate === null
                            ? ''
                            : `（翻转率 ${formatRate(runDiff.drift.flipRate)}）`}
                        </span>
                        <span>
                          方向 改善 {runDiff.drift.direction.improved} · 变差{' '}
                          {runDiff.drift.direction.worsened}
                        </span>
                        <span>
                          原始档位变化 {runDiff.drift.rawVerdictChanges.length}{' '}
                          条
                        </span>
                        {runDiff.drift.lowSample ? (
                          <span className="rounded border border-amber-300 px-2 py-0.5 text-amber-700 dark:border-amber-500/30 dark:text-amber-300">
                            样本不足（需 ≥20 条），不下结论
                          </span>
                        ) : null}
                        {runDiff.drift.judgeNondeterminismLikely ? (
                          <span className="rounded border border-amber-300 px-2 py-0.5 text-amber-700 dark:border-amber-500/30 dark:text-amber-300">
                            同输入翻转，疑判官不确定性
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      // 旧运行没记录抖动：显示「未记录」，不显示 0。
                      <span>翻转率 未记录</span>
                    )}
                  </div>
                  <div className="mt-1 text-xs text-gray-500">
                    可比对 {runDiff.comparability.compared} 条 · 判官未判定{' '}
                    {runDiff.comparability.undecided} 条 · 基线缺少{' '}
                    {runDiff.comparability.missingBaseline} 条
                  </div>
                  <div className="mt-1 text-xs text-gray-400">
                    {runDiff.note}
                  </div>
                </>
              )}
            </div>
          ) : null}
          {calibrationCard ? (
            <div
              data-testid="run-calibration"
              className="mt-3 rounded-lg border p-3 dark:border-white/10"
            >
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">判官校准</span>
                <span className="text-xs text-gray-500">
                  可比对人工标注 {calibrationCard.n} 条
                  {calibrationCard.status === 'ok' ? (
                    <>
                      {calibrationCard.humanPassRate != null
                        ? ` · 人工通过率 ${calibrationCard.humanPassRate}%`
                        : ''}
                      {calibrationCard.judgePassRate != null
                        ? ` · 判官通过率 ${calibrationCard.judgePassRate}%`
                        : ''}
                      {` · 一致率 ${calibrationCard.agreementRate}%`}
                    </>
                  ) : null}
                </span>
                {calibrationCard.status === 'insufficientSample' ? (
                  <span className="rounded border border-amber-300 px-2 py-0.5 text-xs text-amber-700 dark:border-amber-500/30 dark:text-amber-300">
                    样本不足（需 ≥{calibrationCard.threshold} 条），不下结论
                  </span>
                ) : null}
                {calibrationCard.excluded > 0 ? (
                  <span className="text-xs text-gray-500">
                    未纳入比对 {calibrationCard.excluded} 条
                  </span>
                ) : null}
              </div>
              {calibrationCard.disagreements.length > 0 ? (
                <CalibrationDisagreementList
                  disagreements={calibrationCard.disagreements}
                />
              ) : null}
              <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-gray-400">
                <span>判官结论来源：本次运行结果</span>
                <span>{calibrationCard.note}</span>
              </div>
            </div>
          ) : null}
          {runData.summary?.error ? (
            <div className="mt-2 text-xs text-red-600 dark:text-red-300">
              失败原因：{runData.summary.error}
            </div>
          ) : null}
          {runData.summary?.cancelled ? (
            <div className="mt-2 text-xs text-amber-600 dark:text-amber-300">
              本次运行已取消，未处理剩余用例。
            </div>
          ) : null}
          {showEvidence ? (
            <div className="mt-3 rounded-lg border p-3 dark:border-white/10">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">发布证据</span>
                {evidenceLoading ? (
                  <span className="text-xs text-gray-500">校验中…</span>
                ) : null}
                {evidenceError ? (
                  <Button size="sm" variant="outline" onClick={refreshEvidence}>
                    重试
                  </Button>
                ) : null}
                {runEvidence ? (
                  <span
                    className={
                      runEvidence.ok
                        ? 'rounded border border-emerald-200 px-2 py-0.5 text-xs text-emerald-700 dark:border-emerald-500/30 dark:text-emerald-300'
                        : 'rounded border border-red-200 px-2 py-0.5 text-xs text-red-700 dark:border-red-500/30 dark:text-red-300'
                    }
                  >
                    {runEvidence.ok
                      ? '证据通过，可用于发布'
                      : '证据不通过，不能用于发布'}
                  </span>
                ) : null}
              </div>
              {evidenceError ? (
                <div className="mt-2 text-xs text-red-600 dark:text-red-300">
                  证据校验失败，请重试。
                </div>
              ) : null}
              {runEvidence ? (
                <div className="mt-2 space-y-1 text-xs">
                  <div className="text-gray-500">
                    运行{' '}
                    <span className="font-mono">
                      {runEvidence.runId.slice(0, 8)}
                    </span>{' '}
                    · 代码版本 {runEvidence.codeVersion ?? '缺失'} · 语料指纹{' '}
                    {runEvidence.knowledgeFingerprint
                      ? runEvidence.knowledgeFingerprint.slice(0, 12)
                      : '缺失'}
                  </div>
                  {runEvidence.checks.map((check) => (
                    <div
                      key={check.id}
                      className="flex items-start gap-2 rounded border p-2 dark:border-white/10"
                    >
                      <span
                        className={
                          check.ok
                            ? 'text-emerald-600 dark:text-emerald-300'
                            : 'text-red-600 dark:text-red-300'
                        }
                      >
                        {check.ok ? '✓' : '✗'}
                      </span>
                      <div>
                        <div className="font-medium">
                          {EVIDENCE_CHECK_LABELS[check.id] ?? check.id}
                        </div>
                        <div className="text-gray-500">
                          {check.ok ? '通过' : check.message}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="mt-3 space-y-2 text-xs">
            {(runData.results ?? []).length === 0 ? (
              <div className="text-gray-400">
                {runData.status === 'RUNNING'
                  ? '运行中，暂无结果…'
                  : '暂无结果。'}
              </div>
            ) : (
              (runData.results ?? []).map((r) => {
                // EXTERNAL run 只有答案判定；内部 run 只有任务判定。两者不混算。
                const verdictLabels = r.answerVerdict
                  ? ANSWER_VERDICT_LABELS
                  : RESULT_VERDICT_LABELS;
                const verdict = r.answerVerdict ?? r.verdict;
                const score = r.answerScore ?? r.score;
                const judgeErrorKind = (r as any).judgeErrorKind as
                  | string
                  | undefined;
                const grounding = (r as any).grounding as string | undefined;
                // 低分结果需要能直接追到原始回答与预期答案，再决定是否重跑。
                const isLowScore =
                  verdict === 'unsolved' ||
                  verdict === 'partial' ||
                  r.answerVerdict === 'incorrect' ||
                  r.answerVerdict === 'incomplete';
                return (
                  <div
                    key={r.id}
                    className="rounded-lg border p-2 dark:border-white/10"
                  >
                    <div className="font-medium">
                      {labelOf(verdictLabels, verdict)} · 分数 {score ?? '-'} ·{' '}
                      {r.latencyMs ?? '-'}ms
                      {judgeErrorKind ? ` · 判官错误：${judgeErrorKind}` : ''}
                    </div>
                    <div>{r.case?.question}</div>
                    {r.actualAnswer ? (
                      <div className="text-gray-500">
                        实际回答：{r.actualAnswer}
                      </div>
                    ) : null}
                    {grounding ? (
                      <div className="text-gray-500">依据分型：{grounding}</div>
                    ) : runData.mode === 'EXTERNAL' ? (
                      <div className="text-gray-500">依据分型：未检查</div>
                    ) : null}
                    {r.retrievalEvidence ? (
                      <details className="text-gray-500">
                        <summary className="cursor-pointer">
                          检索依据：命中 {r.retrievalEvidence.hitCount} 条
                          {r.retrievalEvidence.attempted
                            ? ''
                            : '（本轮未检索）'}
                          {r.retrievalEvidence.timedOut
                            ? ' · 检索超时，结果未采纳'
                            : ''}
                        </summary>
                        {!r.retrievalEvidence.attempted &&
                        r.retrievalEvidence.skipReason ? (
                          <div>
                            未检索原因：{r.retrievalEvidence.skipReason}
                          </div>
                        ) : null}
                        {r.retrievalEvidence.attempted &&
                        r.retrievalEvidence.hitCount === 0 ? (
                          <div>检索已执行，但 0 命中</div>
                        ) : null}
                        {r.retrievalEvidence.chunks.map((chunk) => (
                          <div key={chunk.chunkId} className="truncate">
                            {chunk.title || chunk.documentId} · {chunk.score} ·{' '}
                            {chunk.chunkId}
                          </div>
                        ))}
                      </details>
                    ) : null}
                    <div className="text-gray-500">{r.reason}</div>
                    {isLowScore && r.case?.expectedAnswer ? (
                      <div className="text-gray-500">
                        预期答案：{r.case.expectedAnswer}
                      </div>
                    ) : null}
                    {isLowScore &&
                    runData.status !== 'RUNNING' &&
                    canWriteEval ? (
                      <div className="mt-1">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={starting}
                          onClick={() => void start()}
                        >
                          发起新运行
                        </Button>
                      </div>
                    ) : null}
                    {r.case?.id && runData.status !== 'RUNNING' ? (
                      <div className="mt-1">
                        <Button
                          size="sm"
                          variant="outline"
                          aria-expanded={historyCaseId === r.case.id}
                          onClick={() => toggleCaseHistory(r.case.id)}
                        >
                          {historyCaseId === r.case.id
                            ? '收起历史'
                            : '查看历史'}
                        </Button>
                        {historyCaseId === r.case.id ? (
                          <div className="mt-2 rounded border-l-2 border-gray-200 pl-2 dark:border-white/10">
                            {historyLoading ? (
                              <div className="text-gray-500">加载时间线…</div>
                            ) : null}
                            {historyError ? (
                              <div className="text-red-600 dark:text-red-300">
                                {historyError}{' '}
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    void loadCaseHistory(r.case.id)
                                  }
                                >
                                  重试
                                </Button>
                              </div>
                            ) : null}
                            {history?.caseId === r.case.id ? (
                              history.data.timeline.length === 0 ? (
                                <div className="text-gray-400">
                                  该用例还没有运行记录。
                                </div>
                              ) : (
                                <ol className="space-y-1">
                                  {history.data.timeline.map((point) => (
                                    <li key={point.runId}>
                                      <span className="font-mono">
                                        {point.runId.slice(0, 8)}
                                      </span>{' '}
                                      ·{' '}
                                      {new Date(
                                        point.startedAt,
                                      ).toLocaleString()}{' '}
                                      ·{' '}
                                      {labelOf(
                                        RUN_STATUS_LABELS,
                                        point.status,
                                      ) || point.status}
                                      {point.isBaseline ? ' · 基线' : ''} ·{' '}
                                      <span
                                        data-testid={`history-outcome-${point.runId}`}
                                        className={
                                          point.outcome === 'pass'
                                            ? 'text-emerald-600 dark:text-emerald-300'
                                            : point.outcome === 'fail'
                                              ? 'text-red-600 dark:text-red-300'
                                              : 'text-gray-500'
                                        }
                                      >
                                        {CASE_OUTCOME_LABELS[point.outcome] ??
                                          point.outcome}
                                      </span>
                                      {point.judgeErrorKind
                                        ? ` · 判官错误：${point.judgeErrorKind}`
                                        : ''}
                                    </li>
                                  ))}
                                </ol>
                              )
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
          {runData.status !== 'RUNNING' ? (
            <ResultPager
              page={resultsPage}
              total={
                typeof runData.resultsTotal === 'number'
                  ? runData.resultsTotal
                  : runData.results?.length
              }
              onChange={setResultsPage}
            />
          ) : null}
          <details className="mt-3">
            <summary className="cursor-pointer text-xs text-gray-500">
              原始输出（工程师）
            </summary>
            <pre className="mt-2 max-h-60 overflow-auto rounded-lg bg-gray-50 p-2 text-xs dark:bg-gray-800">
              {JSON.stringify(runData, null, 2)}
            </pre>
          </details>
        </div>
      ) : null}

      {deleteConfirmOpen && selectedId ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
          onClick={() => {
            if (!deletingDataset) setDeleteConfirmOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="确认删除数据集"
            className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl dark:bg-gray-900"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold">确认删除数据集</h3>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              确定删除数据集「{deleteTargetName}」吗？该数据集共有{' '}
              {selectedCaseCount}{' '}
              条用例，删除后列表不再显示，历史运行与版本仍可查看。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="outline"
                disabled={deletingDataset}
                onClick={() => setDeleteConfirmOpen(false)}
              >
                取消
              </Button>
              <Button
                disabled={deletingDataset}
                onClick={() => void handleDeleteDataset()}
              >
                {deletingDataset ? '删除中…' : '确认删除'}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/**
 * 新旧分块并排对比：旧版本在保留期内仍可读，按 chunkIndex 对齐。
 * 只做诊断，不判断内容对错；业务事实仍由人工抽检确认。
 */
