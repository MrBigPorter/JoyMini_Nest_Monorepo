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

type Tab = 'feedback' | 'eval' | 'rag';

type ReviewStatus = 'PENDING' | 'REVIEWED' | 'IGNORED';

type FeedbackRow = AiFeedbackItem & {
  reviewStatus?: ReviewStatus | null;
};

const SOURCE_LABELS: Record<string, string> = {
  explicit: '显式反馈',
  implicit: '隐式信号',
};

const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  PENDING: '待分诊',
  REVIEWED: '已确认',
  IGNORED: '已排除',
};

const VERDICT_LABELS: Record<string, string> = {
  correct: '回答正确',
  incorrect: '回答错误',
};

const SIGNAL_LABELS: Record<string, string> = {
  transferred: '转人工',
  repeated_question: '重复追问',
  abandoned: '中途放弃',
};

const FAILURE_KIND_LABELS: Record<string, string> = {
  MODEL_ERROR: '模型答错',
  SERVICE_ERROR: '服务故障',
  EXPECTED_TRANSFER: '正常转人工',
  UNEXPECTED_TRANSFER: '误转',
  USER_ABANDONED: '用户放弃',
  REPEATED_QUESTION: '重复追问',
  KNOWLEDGE_GAP: '知识缺失',
  ROUTING: '路由错误',
  PROMPT: '提示词问题',
  PRODUCT_GAP: '产品流程缺口',
  LANGUAGE: '语言不一致',
  UNKNOWN: '待判断',
};

/**
 * 每种故障类型的下一步行动提示（运营 SOP）。
 * 纯展示用，不改变按钮可用性与状态机；判定依据见 docs/AI-joymini/113 §6 / §9.2。
 */
const FAILURE_KIND_NEXT_STEP: Record<string, string> = {
  MODEL_ERROR: '确认原因后加入回归；修复后标记「已修复待验证」',
  SERVICE_ERROR: '非回答质量问题，可批量排除；另查服务日志',
  EXPECTED_TRANSFER: '用户或政策要求转人工，无需处理，可排除',
  UNEXPECTED_TRANSFER: '确认后加入回归，排查转人工判定',
  USER_ABANDONED: '弱信号，先认领并查看上下文，判断是否回答未解决问题',
  REPEATED_QUESTION: '先认领查看上下文，确认是否答非所问；可加入回归',
  KNOWLEDGE_GAP: '补充知识库文档并重跑后，再加入回归',
  ROUTING: '排查意图识别与路由规则，修复后加入回归',
  PROMPT: '调整对应提示词约束，修复后加入回归',
  PRODUCT_GAP: '提产品/流程改造需求，不进回归',
  LANGUAGE: '排查语言识别与回答语言约束，修复后加入回归',
  UNKNOWN: '先认领并查看上下文，判断类型后再分诊',
};

const RESOLUTION_LABELS: Record<string, string> = {
  OPEN: '未处理',
  CONFIRMED: '确认问题',
  EXCLUDED: '已排除',
  ADDED_TO_EVAL: '已进回归',
  FIXED_PENDING_VERIFY: '已修复待验证',
  CLOSED: '已关闭',
  NO_ISSUE: '无问题',
};

/** 单用例时间线的判定归一；未判定（判官无结论）既不算通过也不算失败。 */
const CASE_OUTCOME_LABELS: Record<string, string> = {
  pass: '通过',
  fail: '失败',
  undecided: '未判定',
};

/** 两次运行的描述性差异分类；顺序即展示顺序。 */
const DIFF_CLASS_LABELS: Record<string, string> = {
  newFailure: '新增失败',
  fixed: '修复',
  regressed: '回退',
  stillFailing: '仍失败',
};

/** 不可比原因码 → 运营可读说明；未知 code 原样展示，不隐藏信息。 */
const DIFF_REASON_LABELS: Record<string, string> = {
  'metricSpecVersion mismatch': '指标口径版本不一致',
  'judgeSpecVersion mismatch': '判官版本不一致',
  'datasetSnapshot.hash mismatch': '数据集快照不一致',
  'scope mismatch': '运行范围不一致（全量/子集）',
  'mode mismatch': '运行模式不一致（存储/实时）',
};

function diffReasonLabel(reason: string): string {
  if (reason.startsWith('cross-family comparison:')) {
    return `指标族不一致（${reason.slice('cross-family comparison:'.length).trim()}），跨族不能相减`;
  }
  const statusMatch = reason.match(
    /^(current|baseline) run status (\S+) is not COMPLETED$/,
  );
  if (statusMatch) {
    const side = statusMatch[1] === 'current' ? '当前' : '基线';
    return `${side}运行状态为 ${statusMatch[2]}，不是已完成`;
  }
  return DIFF_REASON_LABELS[reason] ?? reason;
}

/** 质量待办列表分页大小；请求与页码回退必须用同一口径。 */
const FEEDBACK_PAGE_SIZE = 20;

/** 批量排除逐条跳过的原因码 → 中文说明，与后端 batchExclude 保持一致。 */
const BATCH_EXCLUDE_SKIP_REASON: Record<string, string> = {
  NOT_FOUND: '记录不存在',
  MODEL_ERROR: '模型答错不在批量范围',
  NOT_SERVICE_ERROR: '不是服务故障',
  ALREADY_EXCLUDED: '已排除',
  VERSION_CONFLICT: '已被他人更新',
  UPDATE_FAILED: '写入失败',
};

/** 解析质量四项检查的中文名，与后端 checks 的 key 一一对应。 */
const PARSE_CHECK_LABELS: Record<string, string> = {
  truncation: '截断',
  retentionRate: '保留率',
  encoding: '编码',
  emptyContent: '内容',
};

/** 后端 quality_flags 标记 → 运营中文；未知 code 保留原文，避免隐藏信息。 */
const KNOWLEDGE_FLAG_LABELS: Record<string, string> = {
  truncation: '截断',
  low_retention: '保留率偏低',
  encoding_issue: '编码异常',
  empty_content: '内容为空',
};

/** 把后端逗号分隔的 quality_flags 翻成中文并用「、」连接；空值返回 null。 */
function formatKnowledgeFlags(flags: string | null | undefined): string | null {
  if (!flags) return null;
  const codes = flags
    .split(',')
    .map((code) => code.trim())
    .filter(Boolean);
  if (codes.length === 0) return null;
  return codes.map((code) => KNOWLEDGE_FLAG_LABELS[code] ?? code).join('、');
}

/** 转人工原因翻译成运营语言；未知值原样展示，避免隐藏信息。 */
const TRANSFER_REASON_LABELS: Record<string, string> = {
  explicit_request: '用户明确要求',
  negative_sentiment: '负面情绪',
  repeated_attempts: '反复追问未解决',
  agent_request: '客服主动接管',
  ai_error: 'AI 异常',
  manual_switch: '人工手动切换',
  below_accept_threshold: '意图置信度不足',
  below_llm_fallback_threshold: 'LLM 兜底置信度不足',
  below_execution_threshold: '执行阈值不足',
  unknown: '未知',
};

function handlerLabel(raw?: string | null): string {
  if (!raw) return '未分配';
  if (raw === 'awaiting_human') return '等待人工接手';
  if (raw === 'me') return '我';
  return `人工客服（${raw.slice(0, 8)}）`;
}

function ownerLabel(
  raw: string | null | undefined,
  currentAdminId?: string,
): string {
  if (!raw) return '未分配';
  if (currentAdminId && raw === currentAdminId) return '我';
  return `管理员（${raw.slice(0, 8)}）`;
}

const DECISION_LABELS = {
  correct: '回答正确',
  incorrect: '确认问题',
  exclude: '排除',
} as const;

type ReviewDecision = keyof typeof DECISION_LABELS;

const FAILURE_KIND_OPTIONS = Object.entries(FAILURE_KIND_LABELS).map(
  ([value, label]) => ({ value, label }),
);

/** 每行诊断：让运营不点进上下文也能判断这行值不值得处理。 */
function DiagnosisBadges({ item }: { item: FeedbackRow }) {
  const flags = diagnoseFeedbackRow({
    signal: item.signal,
    input: item.input,
    answer: item.answer,
    traceId: item.traceId,
  });
  if (flags.length === 0) {
    return <span className="text-xs text-gray-400">—</span>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {flags.map((flag) => (
        <span
          key={flag.key}
          className={
            flag.severity === 'high'
              ? 'whitespace-nowrap rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-medium text-red-700 dark:bg-red-500/20 dark:text-red-300'
              : 'whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
          }
        >
          {flag.label} · 推断
        </span>
      ))}
    </div>
  );
}

const RESOLUTION_OPTIONS = Object.entries(RESOLUTION_LABELS).map(
  ([value, label]) => ({ value, label }),
);

type EvidenceState =
  | { status: 'loading' }
  | { status: 'ready'; match: TraceMatch; trace: AiTraceDetail }
  | { status: 'expired' }
  | { status: 'error' };

/**
 * 质检卡片的证据面板：优先直接关联的 traceId，其次按 messageId 精确匹配，
 * 只能回退会话最新时标「近似」，一条都没有就说明链路已过期。
 * 任何情况下都不展示与当前记录无关的链路。
 */
function EvidencePanel({
  conversationId,
  messageId,
  traceId,
}: {
  conversationId?: string | null;
  messageId?: string | null;
  traceId?: string | null;
}) {
  const [state, setState] = useState<EvidenceState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setState({ status: 'loading' });
      try {
        if (traceId) {
          const trace = await aiOpsApi.getTrace(traceId, { showError: false });
          if (!cancelled) {
            setState({ status: 'ready', match: 'exact', trace });
          }
          return;
        }
        if (!conversationId) {
          if (!cancelled) setState({ status: 'expired' });
          return;
        }
        const result = await aiOpsApi.getTraces(
          { conversationId, pageSize: 20 },
          { showError: false },
        );
        const pick = pickTraceForMessage(result?.list ?? [], messageId);
        if (!pick.trace) {
          if (!cancelled) setState({ status: 'expired' });
          return;
        }
        const trace = await aiOpsApi.getTrace(pick.trace.id, {
          showError: false,
        });
        if (!cancelled) {
          setState({ status: 'ready', match: pick.match, trace });
        }
      } catch (err: any) {
        if (cancelled) return;
        // 链路被保留期清理后详情返回 404：按「证据已过期」对待，不当成加载失败。
        setState(
          err?.response?.status === 404
            ? { status: 'expired' }
            : { status: 'error' },
        );
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [conversationId, messageId, traceId]);

  const failed =
    state.status === 'ready'
      ? selectFailedSpans(state.trace.spans ?? []).slice(0, 3)
      : [];
  const attribution = suggestAttribution(failed);

  return (
    <div
      aria-label="证据面板"
      className="mt-3 rounded-lg border bg-white p-3 text-sm dark:border-white/10 dark:bg-gray-900"
    >
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-gray-500">
        <span>这条回答的证据</span>
        {state.status === 'ready' ? (
          <span className="rounded-full border px-2 py-0.5 dark:border-white/10">
            {state.match === 'exact' ? '证据 · 精确匹配' : '证据 · 近似'}
          </span>
        ) : null}
      </div>

      {state.status === 'loading' ? (
        <div className="text-xs text-gray-500">正在加载关联链路…</div>
      ) : null}

      {state.status === 'error' ? (
        <div className="text-xs text-red-600 dark:text-red-400">
          证据读取失败，请稍后重试；未展示任何替代链路
        </div>
      ) : null}

      {state.status === 'expired' ? (
        <div className="text-xs text-amber-700 dark:text-amber-300">
          证据已过期：关联链路已超过保留期被清理，不展示其他链路顶替
        </div>
      ) : null}

      {state.status === 'ready' ? (
        <div className="space-y-1 text-xs">
          {state.match === 'approx' ? (
            <div className="text-amber-700 dark:text-amber-300">
              近似：回退到会话最新链路，可能与本条不对应，仅作参考
            </div>
          ) : null}
          {failed.length > 0 ? (
            failed.map((span) => (
              <div key={span.id} className="text-gray-700 dark:text-gray-300">
                失败步骤：{span.name}
                {span.error
                  ? `：${span.error.slice(0, 140)}`
                  : `（${span.status ?? '未知状态'}）`}
              </div>
            ))
          ) : (
            <div className="text-gray-500">
              未发现失败步骤（链路状态：{state.trace.status ?? '未知'}）
            </div>
          )}
          {attribution ? (
            <div className="flex flex-wrap items-center gap-1 text-gray-600 dark:text-gray-400">
              建议归因：{attribution}
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                推断
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const RUN_STATUS_LABELS: Record<string, string> = {
  RUNNING: '运行中',
  COMPLETED: '已完成',
  FAILED: '失败',
  CANCELLED: '已取消',
};

/**
 * 运行级执行失败类别（与 unsolved / judge_error 分账）。
 * 只登记有产出路径的值：executeRun 收尾时写 live_call。
 */
const EXECUTION_ERROR_LABELS: Record<string, string> = {
  live_call: '实时调用失败',
};

/** 终态：轮询停止，且数据集卡片与基线下拉需要刷新。 */
function isTerminalRunStatus(status: string | null | undefined): boolean {
  return (
    status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED'
  );
}

const RESULT_VERDICT_LABELS: Record<string, string> = {
  solved: '解决',
  partial: '部分解决',
  unsolved: '未解决',
  // 外部运行判的是答案正确性；complete 是 correct 的内部别名。
  correct: '正确',
  complete: '正确',
  incomplete: '不完整',
  incorrect: '错误',
  reference_gap: '知识库缺口',
  judge_error: '判官未判定',
};

/** 答案准确性分层结论（与任务成功率 solved/partial/unsolved 分栏展示）。 */
const ANSWER_VERDICT_LABELS: Record<string, string> = {
  correct: '正确',
  complete: '正确',
  incomplete: '不完整',
  incorrect: '错误',
  reference_gap: '知识库缺口',
  judge_error: '判官未判定',
};

const SCORE_LABELS: Record<string, string> = {
  excellent: '优秀',
  good: '良好',
  fair: '一般',
  suspicious: '可疑',
};

function labelOf(map: Record<string, string>, raw?: string | null): string {
  if (!raw) return '-';
  return map[raw] ?? raw;
}

/** 中文说明 + 原始码：既让人看懂，又能对着日志查；未登记的码原样显示。 */
function labeledCode(map: Record<string, string>, raw: string): string {
  const label = map[raw];
  return label ? `${label}（${raw}）` : raw;
}

/** 与后端 DTO 同口径的输入上限；前端先挡一次，避免白跑请求。 */
const EVAL_INPUT_LIMITS = {
  mustMention: 20,
  mustMentionLength: 500,
} as const;

/** 与服务端默认值一致；页面只做上一页/下一页，不提供任意页大小。 */
const EVAL_PAGE_SIZE = 50;

function ResultPager({
  page,
  total,
  onChange,
}: {
  page: number;
  total?: number;
  onChange: (page: number) => void;
}) {
  // 总数未知时不显示分页：宁可不翻页，也不凭空算出页数。
  if (typeof total !== 'number' || total <= EVAL_PAGE_SIZE) return null;
  const totalPages = Math.max(1, Math.ceil(total / EVAL_PAGE_SIZE));
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-500">
      <Button
        size="sm"
        variant="outline"
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
      >
        上一页
      </Button>
      <span>
        第 {page} / {totalPages} 页
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={page >= totalPages}
        onClick={() => onChange(page + 1)}
      >
        下一页
      </Button>
    </div>
  );
}

/** 判分以 expect 为准；expected 只在 expect 为空时作为只读兼容回填。 */
function caseExpectation(item: {
  expected?: unknown;
  expect?: Record<string, any> | null;
}): Record<string, any> {
  if (item.expect && Object.keys(item.expect).length > 0) return item.expect;
  if (typeof item.expected === 'string' && item.expected.trim()) {
    return { mustMention: [item.expected.trim()] };
  }
  if (item.expected && typeof item.expected === 'object') {
    return item.expected as Record<string, any>;
  }
  return {};
}

function expectationText(item: {
  expected?: unknown;
  expect?: Record<string, any> | null;
}): string {
  const mustMention = caseExpectation(item).mustMention;
  return Array.isArray(mustMention) ? mustMention.join('；') : '';
}

/** 非文本判分条件：编辑时只读展示，保存时原样保留。 */
function expectationConditions(item: {
  expected?: unknown;
  expect?: Record<string, any> | null;
}): string[] {
  const expect = caseExpectation(item);
  const parts: string[] = [];
  if (expect.confirmAction) parts.push(`确认动作：${expect.confirmAction}`);
  if (expect.forbidExecution !== undefined) {
    parts.push(`禁止执行：${expect.forbidExecution ? '是' : '否'}`);
  }
  if (expect.intent) parts.push(`意图：${expect.intent}`);
  return parts;
}

function expectedText(item: {
  expected?: unknown;
  expect?: Record<string, any> | null;
}): string {
  if (typeof item.expected === 'string') return item.expected;
  if (item.expected && typeof item.expected === 'object') {
    try {
      return JSON.stringify(item.expected);
    } catch {
      return '';
    }
  }
  return expectationText(item);
}

const formatPassRate = evalPassRateText;
const formatRate = evalPercentText;
const formatDelta = evalDeltaText;

/**
 * 判官失败分布有两种存法：EXTERNAL 写数组 `[{kind,count}]`，
 * 内部 run 写 `Record<kind, count>`。展示层统一成有序列表，避免
 * 内部 run 的分布被 Array.isArray 静默吞掉。
 */
function judgeKindEntries(
  raw: unknown,
): Array<{ kind: string; count: number }> {
  if (Array.isArray(raw)) {
    return raw
      .filter(
        (item): item is { kind: string; count: number } =>
          !!item &&
          typeof item === 'object' &&
          typeof (item as { kind?: unknown }).kind === 'string' &&
          typeof (item as { count?: unknown }).count === 'number',
      )
      .map((item) => ({ kind: item.kind, count: item.count }));
  }
  if (raw && typeof raw === 'object') {
    return Object.entries(raw as Record<string, unknown>)
      .filter(([, count]) => typeof count === 'number')
      .map(([kind, count]) => ({ kind, count: count as number }));
  }
  return [];
}

/** harness 物化的数据集前缀；这类数据集在控制台只读。 */
const HARNESS_DATASET_PREFIX = 'e2e:';
const isHarnessDataset = (ds?: { name?: string | null } | null): boolean =>
  typeof ds?.name === 'string' &&
  ds.name.trim().toLowerCase().startsWith(HARNESS_DATASET_PREFIX);

/**
 * REVIEWED 只是“已处理”的大类，会吞掉无问题/进回归/待验证/已关闭。
 * 列表统一展示具体处理结果，避免运营把不同结局都读成“已确认”。
 *
 * 认领只表示谁在处理，不代表处理完成；已认领但未处理的记录必须单独标出，
 * 否则队列会把「有人跟进中」读成「还没人管」。
 */
function feedbackOutcomeLabel(item: {
  reviewStatus?: string | null;
  resolution?: string | null;
  claimedBy?: string | null;
  ownerAdminId?: string | null;
}): string {
  if (item.reviewStatus === 'IGNORED') return '已排除';
  if (item.reviewStatus !== 'REVIEWED') {
    return (item.claimedBy ?? item.ownerAdminId) ? '已认领' : '待分诊';
  }
  switch (item.resolution) {
    case 'NO_ISSUE':
      return '已确认·无问题';
    case 'CONFIRMED':
      return '已确认·待修复';
    case 'ADDED_TO_EVAL':
      return '已进回归';
    case 'FIXED_PENDING_VERIFY':
      return '已修复待验证';
    case 'CLOSED':
      return '已关闭';
    default:
      return '已确认';
  }
}

/** 下拉项带计数；汇总未加载时不显示数字，避免把未知当成 0。 */
function withCount(label: string, count?: number): string {
  return typeof count === 'number' ? `${label}（${count}）` : label;
}

function countByValue(
  rows: Array<Record<string, any>> | undefined,
  key: string,
  value: string,
): number | undefined {
  // 聚合已加载时缺行即 0（groupBy 不返回空组）；聚合本身缺失才算未知。
  if (!Array.isArray(rows)) return undefined;
  const row = rows.find((item) => item[key] === value);
  return row ? row.count : 0;
}

/** 用例总数：后端没给就是未知，不用 0 冒充。 */
function knownCasesTotal(ds: any): number | undefined {
  const value = ds?.casesTotal ?? ds?._count?.cases ?? ds?.cases?.length;
  return typeof value === 'number' ? value : undefined;
}

/**
 * 只有可归因到 AI 行为的问题才允许沉淀为回归用例：
 * 模型答错 / 误转 / 知识缺失 / 路由错误 / 提示词 / 语言 / 判定错误；
 * 服务故障、正常转人工、产品流程缺口不算 AI 回归问题。
 */
function isModelProblem(item: FeedbackRow | null | undefined): boolean {
  if (!item) return false;
  if (
    item.failureKind === 'SERVICE_ERROR' ||
    item.failureKind === 'EXPECTED_TRANSFER' ||
    item.failureKind === 'PRODUCT_GAP'
  ) {
    return false;
  }
  return (
    item.failureKind === 'MODEL_ERROR' ||
    item.failureKind === 'UNEXPECTED_TRANSFER' ||
    item.failureKind === 'KNOWLEDGE_GAP' ||
    item.failureKind === 'ROUTING' ||
    item.failureKind === 'PROMPT' ||
    item.failureKind === 'LANGUAGE' ||
    item.verdict === 'incorrect'
  );
}

const KB_CHANGE_LABELS: Record<string, string> = {
  added: '新增',
  removed: '删除',
  content_changed: '内容变化',
};

const KB_TRIGGER_STATUS_LABELS: Record<string, string> = {
  PENDING: '待派发',
  DISPATCHED: '已派发',
  RUNNING: '运行中',
  SUCCEEDED: '已完成',
  FAILED: '失败',
};

/** 自动触发关闭时，远程面板的降级入口。 */
const EVAL_REGRESSION_ACTIONS_URL =
  'https://github.com/MrBigPorter/JoyMini_Nest_Monorepo/actions/workflows/eval-regression.yml';

// 供三个面板共享的符号（单一实现，避免复制）。
export type { Tab, ReviewStatus, FeedbackRow, ReviewDecision, EvidenceState };
export {
  SOURCE_LABELS,
  REVIEW_STATUS_LABELS,
  VERDICT_LABELS,
  SIGNAL_LABELS,
  FAILURE_KIND_LABELS,
  FAILURE_KIND_NEXT_STEP,
  RESOLUTION_LABELS,
  CASE_OUTCOME_LABELS,
  DIFF_CLASS_LABELS,
  DIFF_REASON_LABELS,
  FEEDBACK_PAGE_SIZE,
  BATCH_EXCLUDE_SKIP_REASON,
  PARSE_CHECK_LABELS,
  KNOWLEDGE_FLAG_LABELS,
  formatKnowledgeFlags,
  TRANSFER_REASON_LABELS,
  DECISION_LABELS,
  FAILURE_KIND_OPTIONS,
  RESOLUTION_OPTIONS,
  EVAL_INPUT_LIMITS,
  EVAL_PAGE_SIZE,
  HARNESS_DATASET_PREFIX,
  diffReasonLabel,
  handlerLabel,
  ownerLabel,
  DiagnosisBadges,
  EvidencePanel,
  isTerminalRunStatus,
  labelOf,
  labeledCode,
  ResultPager,
  caseExpectation,
  expectationText,
  expectationConditions,
  expectedText,
  judgeKindEntries,
  isHarnessDataset,
  feedbackOutcomeLabel,
  withCount,
  countByValue,
  knownCasesTotal,
  isModelProblem,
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
};
