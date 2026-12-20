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
import {
  canManageKnowledge,
  canTriageFeedback,
  useAiOpsRole,
} from '@/lib/ai-ops-permissions';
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
  FAILURE_KIND_OPTIONS,
  FEEDBACK_PAGE_SIZE,
  HARNESS_DATASET_PREFIX,
  PARSE_CHECK_LABELS,
  formatKnowledgeFlags,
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
} from './quality-shared';
import type {
  EvidenceState,
  FeedbackRow,
  ReviewDecision,
  ReviewStatus,
  Tab,
} from './quality-shared';
export function ChunkVersionDiff({
  documentId,
  title,
  onClose,
}: {
  documentId: string;
  title: string;
  onClose: () => void;
}) {
  const { data, loading, error, refresh } = useRequest(
    () => knowledgeApi.getChunksDiff(documentId),
    { refreshDeps: [documentId] },
  );

  // 差异由服务端按两版本 chunkIndex 并集计算；页面只负责展示。
  const diff = data as DocumentChunkDiff | undefined;
  const changes = diff?.changes ?? [];
  const hasTwoVersions =
    diff?.currentVersion != null && diff?.previousVersion != null;
  const changeLabels: Record<DocumentChunkDiffEntry['change'], string> = {
    added: '新增',
    removed: '删除',
    modified: '变化',
    unchanged: '相同',
  };

  return (
    <div className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">新旧分块 · {title}</h3>
        <Button size="sm" variant="outline" onClick={onClose}>
          关闭
        </Button>
      </div>

      {error ? (
        <div className="mt-2">
          <AiErrorBanner message="分块加载失败，请重试" onRetry={refresh} />
        </div>
      ) : loading ? (
        <div className="mt-2 text-xs text-gray-500">加载中…</div>
      ) : !hasTwoVersions ? (
        <div className="mt-2 text-xs text-gray-500">
          当前只保留一个版本，暂无可对比的旧版本。旧分块只在更新后的 7
          天保留期内可读。
        </div>
      ) : (
        <>
          <div className="mt-2 text-xs text-gray-500">
            旧版本 v{diff!.previousVersion} → 当前版本 v{diff!.currentVersion} ·
            新增 {diff!.summary.added} · 删除 {diff!.summary.removed} · 修改{' '}
            {diff!.summary.modified}
          </div>
          <div className="mt-2 space-y-2">
            {changes.map((row) => (
              <div
                key={row.chunkIndex}
                className="rounded-lg border p-2 text-xs dark:border-white/10"
              >
                <div className="mb-1 flex items-center gap-2 text-gray-500">
                  <span>分块 {row.chunkIndex}</span>
                  <span className="rounded border px-1 py-0.5 dark:border-white/10">
                    {changeLabels[row.change]}
                  </span>
                </div>
                <div className="grid gap-2 md:grid-cols-2">
                  <div>
                    <div className="mb-1 text-gray-400">旧版本</div>
                    <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded bg-red-50/60 p-2 dark:bg-red-500/5">
                      {row.previous?.content ?? '（该版本没有这个分块）'}
                    </div>
                  </div>
                  <div>
                    <div className="mb-1 text-gray-400">当前版本</div>
                    <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded bg-emerald-50/60 p-2 dark:bg-emerald-500/5">
                      {row.current?.content ?? '（该版本没有这个分块）'}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function RagPanel() {
  const [query, setQuery] = useState('');
  const [domain, setDomain] = useState('');
  const [result, setResult] = useState<any>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [diffDoc, setDiffDoc] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [actionError, setActionError] = useState('');
  const [actionInfo, setActionInfo] = useState('');
  const [pendingAction, setPendingAction] = useState<{
    id: string;
    kind: 'recompute' | 'review';
  } | null>(null);
  const role = useAiOpsRole();
  const canWrite = canManageKnowledge(role);
  const {
    data: stats,
    loading: statsLoading,
    error: statsError,
    refresh: refreshStats,
  } = useRequest(() => knowledgeApi.qualityStats());

  const runQualityAction = async (
    documentId: string,
    kind: 'recompute' | 'review',
  ) => {
    setPendingAction({ id: documentId, kind });
    setActionError('');
    setActionInfo('');
    try {
      if (kind === 'recompute') {
        await knowledgeApi.recomputeQuality(documentId);
        setActionInfo('已按当前正文重算四项解析检查，原复核标记已清除。');
      } else {
        await knowledgeApi.reviewQuality(documentId);
        setActionInfo('已标记当前版本为已复核；正文更新后复核会自动失效。');
      }
      refreshStats();
    } catch (err: any) {
      setActionError(err?.message ?? '操作失败，请重试');
    } finally {
      setPendingAction(null);
    }
  };

  const search = async () => {
    if (!query.trim()) return;
    setSearchLoading(true);
    setSearchError('');
    setResult(null);
    try {
      setResult(
        await aiQualityApi.ragSearch({
          query: query.trim(),
          ...(domain ? { domain } : {}),
          topK: 5,
          debug: true,
        }),
      );
    } catch (err: any) {
      setSearchError(err?.message ?? '检索失败，请重试');
    } finally {
      setSearchLoading(false);
    }
  };

  const byScore = stats?.byScore;
  const parseQuality = stats?.parseQuality;
  const cards = [
    ['文档总数', stats?.total],
    ['有标记', stats?.flagged],
    ['待复核文档', stats?.needReview],
    ['优秀', byScore?.excellent],
    ['良好', byScore?.good],
    ['一般', byScore?.fair],
    ['可疑', byScore?.suspicious],
  ] as const;
  // 解析质量与有效性单独一组：解析只统计有明细快照的文档，
  // 有效性来自已完成的评测检索证据——两者都不能混进上面的评分分档。
  const parseCards = [
    ['解析通过', parseQuality?.passed],
    ['解析未通过', parseQuality?.failed],
    ['解析未采集', parseQuality?.notCollected],
  ] as const;
  const recentFlags = stats?.recentFlags ?? [];
  const recentUpdated = stats?.recentUpdated ?? [];
  const effectiveness = stats?.effectiveness;
  const effectivenessCollected = effectiveness?.collected === true;
  const percentText = (value?: number | null) =>
    typeof value === 'number' ? `${(value * 100).toFixed(1)}%` : '—';
  const reviewState = (row: {
    reviewed?: boolean;
    reviewedAt?: string | null;
    reviewedBy?: string | null;
    reviewNote?: string | null;
  }) =>
    row.reviewed ? (
      <span
        className="rounded border border-emerald-200 px-1 text-xs text-emerald-700 dark:border-emerald-500/30 dark:text-emerald-300"
        title={[
          row.reviewedBy,
          row.reviewedAt ? formatDateTime(row.reviewedAt) : null,
          row.reviewNote,
        ]
          .filter(Boolean)
          .join(' · ')}
      >
        已复核
      </span>
    ) : (
      <span className="rounded border border-amber-200 px-1 text-xs text-amber-700 dark:border-amber-500/30 dark:text-amber-300">
        待复核
      </span>
    );
  const rowActions = (documentId: string) => {
    const recomputing =
      pendingAction?.id === documentId && pendingAction.kind === 'recompute';
    const reviewing =
      pendingAction?.id === documentId && pendingAction.kind === 'review';
    const busy = pendingAction?.id === documentId;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="text-primary-600 hover:underline"
          onClick={() =>
            setDiffDoc({
              id: documentId,
              title:
                recentUpdated.find((d) => d.documentId === documentId)?.title ??
                recentFlags.find((d) => d.documentId === documentId)?.title ??
                documentId,
            })
          }
        >
          新旧分块
        </button>
        {canWrite ? (
          <>
            <button
              type="button"
              className="text-primary-600 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              disabled={busy}
              onClick={() => void runQualityAction(documentId, 'recompute')}
            >
              {recomputing ? '重算中…' : '重算'}
            </button>
            <button
              type="button"
              className="text-primary-600 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              disabled={busy}
              onClick={() => void runQualityAction(documentId, 'review')}
            >
              {reviewing ? '标记中…' : '标记已复核'}
            </button>
          </>
        ) : null}
      </div>
    );
  };
  const results: any[] = result?.results ?? [];
  const debug = result?.debug as
    | {
        rerank?: boolean;
        relevanceGate?: {
          applied: boolean;
          blocked: number | boolean;
          reason?: string;
        } | null;
      }
    | undefined;
  // blocked 是被拦掉的候选数（与 stage 日志同口径），>0 才算拦截。
  const gateLabel = !debug?.relevanceGate
    ? '未启用'
    : !debug.relevanceGate.applied
      ? '未启用'
      : debug.relevanceGate.blocked
        ? '拦截'
        : '通过';

  return (
    <section className="space-y-4">
      {statsError ? (
        <AiErrorBanner
          message="知识质量统计加载失败，请重试"
          onRetry={refreshStats}
        />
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

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {parseCards.map(([label, value]) => (
          <div
            key={label}
            className="rounded-xl border p-3 dark:border-white/10"
          >
            <div className="text-xs text-gray-500">{label}</div>
            <div className="text-lg font-semibold">
              {value != null ? value : statsLoading ? '加载中…' : '未知'}
            </div>
          </div>
        ))}
        <div className="rounded-xl border p-3 dark:border-white/10">
          <div className="text-xs text-gray-500">有效性</div>
          {stats && effectivenessCollected ? (
            <div className="space-y-0.5 text-sm font-semibold">
              <div>检索命中 {percentText(effectiveness?.retrievalHitRate)}</div>
              <div>
                引用正确 {percentText(effectiveness?.citationCorrectRate)}
              </div>
              {typeof effectiveness?.sampleCount === 'number' ? (
                <div className="text-xs font-normal text-gray-500">
                  样本 {effectiveness.sampleCount} 条
                </div>
              ) : null}
            </div>
          ) : (
            <div className="text-lg font-semibold">
              {stats ? '未采集' : statsLoading ? '加载中…' : '未知'}
            </div>
          )}
        </div>
      </div>

      {stats?.effectiveness ? (
        <p className="text-xs text-gray-500">
          有效性口径：{stats.effectiveness.note}
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-7">
        {cards.map(([label, value]) => (
          <div
            key={label}
            className="rounded-xl border p-3 dark:border-white/10"
          >
            <div className="text-xs text-gray-500">{label}</div>
            <div className="text-lg font-semibold">
              {value != null ? value : statsLoading ? '加载中…' : '未知'}
            </div>
          </div>
        ))}
      </div>

      {!statsLoading && !statsError && stats?.total === 0 ? (
        <div className="rounded-xl border border-dashed p-6 text-center text-sm text-gray-400 dark:border-white/10">
          暂无知识库文档质量数据。
        </div>
      ) : null}

      <div className="rounded-xl border border-gray-100 dark:border-white/10">
        <div className="border-b px-4 py-2 text-sm font-semibold dark:border-white/10">
          最近更新文档
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 text-left dark:bg-white/5">
              <tr>
                {[
                  '文档',
                  '评分',
                  '标记',
                  '解析检查',
                  '版本',
                  '更新时间',
                  '复核',
                  '操作',
                ].map((h) => (
                  <th key={h} className="px-3 py-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {statsLoading ? (
                <tr>
                  <td
                    colSpan={8}
                    className="px-3 py-6 text-center text-gray-400"
                  >
                    加载中…
                  </td>
                </tr>
              ) : statsError ? (
                <tr>
                  <td
                    colSpan={8}
                    className="px-3 py-6 text-center text-red-500"
                  >
                    加载失败
                  </td>
                </tr>
              ) : recentUpdated.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="px-3 py-6 text-center text-gray-400"
                  >
                    暂无更新记录
                  </td>
                </tr>
              ) : (
                recentUpdated.map((doc) => (
                  <tr
                    key={`${doc.documentId}-${doc.version}`}
                    className="border-t border-gray-100 dark:border-white/5"
                  >
                    <td className="px-3 py-2" title={doc.documentId}>
                      {doc.title}
                    </td>
                    <td className="px-3 py-2">{doc.score ?? '-'}</td>
                    <td className="px-3 py-2 text-gray-600 dark:text-gray-300">
                      {formatKnowledgeFlags(doc.flags) ?? '无标记'}
                    </td>
                    <td className="px-3 py-2">
                      {doc.parseChecks ? (
                        <div className="flex flex-wrap gap-1">
                          {Object.entries(PARSE_CHECK_LABELS).map(
                            ([key, label]) => {
                              const entry = (
                                doc.parseChecks as Record<
                                  string,
                                  { passed: boolean; detail?: string }
                                >
                              )[key];
                              return (
                                <span
                                  key={key}
                                  data-testid={`parse-check-${key}`}
                                  title={entry?.detail}
                                  className={
                                    entry?.passed
                                      ? 'rounded border border-emerald-200 px-1 text-xs text-emerald-700 dark:border-emerald-500/30 dark:text-emerald-300'
                                      : 'rounded border border-red-200 px-1 text-xs text-red-700 dark:border-red-500/30 dark:text-red-300'
                                  }
                                >
                                  {label}
                                  {entry?.passed ? '通过' : '未通过'}
                                </span>
                              );
                            },
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-gray-400">未采集</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs text-gray-600 dark:text-gray-300">
                      生效 v{doc.activeVersion} · 最新 v{doc.version}
                    </td>
                    <td className="px-3 py-2">
                      {formatDateTime(doc.updatedAt)}
                    </td>
                    <td className="px-3 py-2">{reviewState(doc)}</td>
                    <td className="px-3 py-2">{rowActions(doc.documentId)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-xl border border-gray-100 dark:border-white/10">
        <div className="border-b px-4 py-2 text-sm font-semibold dark:border-white/10">
          最近标记文档
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 text-left dark:bg-white/5">
              <tr>
                {['文档', '评分', '标记', '复核', '上传时间', '操作'].map(
                  (h) => (
                    <th key={h} className="px-3 py-2">
                      {h}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {statsLoading ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-3 py-6 text-center text-gray-400"
                  >
                    加载中…
                  </td>
                </tr>
              ) : statsError ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-3 py-6 text-center text-red-500"
                  >
                    加载失败
                  </td>
                </tr>
              ) : recentFlags.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-3 py-6 text-center text-gray-400"
                  >
                    暂无标记文档
                  </td>
                </tr>
              ) : (
                recentFlags.map((flag) => (
                  <tr
                    key={`${flag.documentId}-${flag.parsedAt}`}
                    className="border-t border-gray-100 dark:border-white/5"
                  >
                    <td className="px-3 py-2" title={flag.documentId}>
                      {flag.title}
                    </td>
                    <td className="px-3 py-2">{flag.score ?? '-'}</td>
                    <td className="px-3 py-2 text-gray-600 dark:text-gray-300">
                      {formatKnowledgeFlags(flag.flags) ?? '-'}
                    </td>
                    <td className="px-3 py-2">{reviewState(flag)}</td>
                    <td className="px-3 py-2">
                      {formatDateTime(flag.parsedAt)}
                    </td>
                    <td className="px-3 py-2">{rowActions(flag.documentId)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {diffDoc ? (
        <ChunkVersionDiff
          documentId={diffDoc.id}
          title={diffDoc.title}
          onClose={() => setDiffDoc(null)}
        />
      ) : null}

      <div className="flex flex-wrap gap-2">
        <input
          className="min-w-[280px] rounded-lg border px-3 py-2 text-sm dark:border-white/10 dark:bg-gray-800"
          placeholder="检索问题"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <input
          className="rounded-lg border px-3 py-2 text-sm dark:border-white/10 dark:bg-gray-800"
          placeholder="domain（可选）"
          value={domain}
          onChange={(e) => setDomain(e.target.value)}
        />
        <Button onClick={search} disabled={searchLoading}>
          {searchLoading ? '检索中…' : '检索'}
        </Button>
      </div>

      {searchError ? (
        <AiErrorBanner message={searchError} onRetry={search} />
      ) : null}

      {searchLoading ? (
        <div className="rounded-xl border border-dashed p-6 text-center text-sm text-gray-400 dark:border-white/10">
          检索中…
        </div>
      ) : result ? (
        <div className="space-y-3">
          {debug ? (
            <div className="text-xs text-gray-500">
              {`检索调试——rerank：${debug.rerank ? '开' : '关'} · 相关性门卫：${gateLabel}`}
            </div>
          ) : null}
          {results.length === 0 ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 text-sm dark:border-amber-500/30 dark:bg-amber-500/5">
              <div className="font-medium text-amber-800 dark:text-amber-200">
                没有检索到相关文档
              </div>
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                按顺序检查下面几项，通常能定位到原因：
              </p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-gray-600 dark:text-gray-300">
                <li>文档缺失：知识库里还没有这个主题的文档，先上传或补充。</li>
                <li>
                  文档未启用：确认文档已发布；草稿、停用或解析失败的文档不会参与检索。
                </li>
                <li>
                  领域不匹配：确认文档所属领域与检索时填写的 domain 一致。
                </li>
                <li>
                  问题过窄或口语化：换一种更标准的问法，或给文档补同义词和常见问法。
                </li>
              </ul>
              <Link
                href="/knowledge"
                className="mt-3 inline-block text-xs text-blue-600 hover:underline dark:text-blue-400"
              >
                去知识库检查/补充文档
              </Link>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-gray-100 dark:border-white/10">
              <table className="min-w-full text-sm">
                <thead className="bg-gray-50 text-left dark:bg-white/5">
                  <tr>
                    {['标题', '分数', '摘要', '领域'].map((h) => (
                      <th key={h} className="px-3 py-2">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {results.map((row, index) => (
                    <tr
                      key={row.chunkId ?? row.documentId ?? index}
                      className="border-t border-gray-100 dark:border-white/5"
                    >
                      <td className="px-3 py-2">{row.title ?? '-'}</td>
                      <td className="px-3 py-2">
                        {typeof row.score === 'number'
                          ? row.score.toFixed(4)
                          : '-'}
                      </td>
                      <td
                        className="max-w-[420px] truncate px-3 py-2 text-gray-600 dark:text-gray-300"
                        title={row.contentPreview ?? ''}
                      >
                        {row.contentPreview ?? '-'}
                      </td>
                      <td className="px-3 py-2">{row.domain ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
