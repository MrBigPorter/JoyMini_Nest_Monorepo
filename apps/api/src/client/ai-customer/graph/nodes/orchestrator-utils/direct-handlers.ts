import { AIMessage } from '@langchain/core/messages';
import { StringOutputParser } from '@langchain/core/output_parsers';
import { createLlmFromConfig } from '@api/client/ai-customer/graph/llm-factory';
import type { LlmProviderConfig } from '@api/client/ai-customer/graph/llm-factory';
import {
  AgentState,
  ConversationContextState,
  OrchestratorStateUpdate,
  RagCitation,
} from '@api/client/ai-customer/graph/state';
import { extractUserInput } from '@api/client/ai-customer/graph/utils/extract-user-input';
import { formatMessage } from '@api/client/ai-customer/graph/utils/format-message-preview';
import { RagRetrievalService } from '@api/client/ai-customer/knowledge/rag-retrieval.service';
import type { RetrievedChunk } from '@api/client/ai-customer/knowledge/rag-retrieval.service';
import type { QueryRewriteService } from '@api/client/ai-customer/knowledge/query-rewrite.service';
import {
  estimateAnswerPlanTokens,
  splitAnswerPlanFactsByTokenBudget,
} from '@api/client/ai-customer/knowledge/answer-plan.service';
import type {
  AnswerPlan,
  AnswerPlanRelevanceFilter,
  AnswerPlanRetrievalHit,
  AnswerPlanService,
} from '@api/client/ai-customer/knowledge/answer-plan.service';
import {
  buildAnswerPlanTurnMetadata,
  COVERAGE_CHECKER_VERSION,
  CoverageGateService,
} from '@api/client/ai-customer/knowledge/coverage-gate.service';
import type {
  AnswerPlanTurnMetadata,
  CoverageGateOutcome,
} from '@api/client/ai-customer/knowledge/coverage-gate.service';
import { handoffReply } from '@api/client/ai-customer/ai-failure-handler';
import {
  buildRagFallbackPrompt,
  buildRagMergePrompt,
  buildRagPrompt,
} from '@api/client/ai-customer/graph/agents/prompts/rag-prompt';
import { buildGeneralChatPrompt } from '@api/client/ai-customer/graph/agents/prompts/general-chat-prompt';
import {
  computeRagPlanTokenBudget,
  estimateRagNonTurnTokens,
  formatContextSummary,
  safeEstimateText,
  trimContextToBudget,
} from '@api/client/ai-customer/graph/utils/context-manager';
import {
  ContextBudgetReport,
  fitTextSegments,
  reportContextBudget,
  truncateRagTextToTokenBudget,
} from '@api/client/ai-customer/graph/utils/context-budget';
import { CONTEXT_BUDGET_PROFILES } from '@api/client/ai-customer/graph/constants';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import { Logger } from '@nestjs/common';

const GENERAL_CHAT_HISTORY_TOKEN_BUDGET = 3_000;
// 核心事实分批生成的并发上限：批量多时缩短耗时，但避免一次放大模型请求。
const RAG_PLAN_BATCH_CONCURRENCY = 3;

/**
 * 有界并发执行并按输入下标返回结果，保证合并顺序不随完成先后变化。
 * 任一任务失败后不再派发新任务，等待已启动任务收尾后抛出首个错误。
 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;
  let firstError: unknown;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (!failed) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index], index);
      } catch (err) {
        if (!failed) {
          failed = true;
          firstError = err;
        }
        return;
      }
    }
  });
  await Promise.all(runners);
  if (failed) throw firstError;
  return results;
}

/**
 * 闲聊路径的文本段组装：记忆、结构化摘要、最近历史分别估算，超段预算才截断。
 * 单独抽出来是为了不经过 LLM 也能验证预算行为。
 *
 * `contextState` 用于同轮可见：编排器已把本轮抽取结果算进 nextContextState，
 * 但 state.contextState 还是上一轮的值；缺省时回退 state 上的旧值。
 */
export function buildGeneralChatContext(
  state: typeof AgentState.State,
  contextState: ConversationContextState | undefined = state.contextState,
): {
  conversationContext: string;
  report: ContextBudgetReport;
} {
  const contextMessages = trimContextToBudget(state.messages, {
    maxTokens: GENERAL_CHAT_HISTORY_TOKEN_BUDGET,
  })
    .filter((m: any) => m.type === 'human' || m.type === 'ai')
    .slice(0, -1);
  const historyText =
    contextMessages.length > 0
      ? contextMessages.map(formatMessage).join('\n')
      : '(no recent conversation)';

  const fitted = fitTextSegments({
    path: 'general_chat',
    segments: [
      {
        kind: 'task',
        content: formatContextSummary(contextState, state.pendingConfirm),
      },
      { kind: 'memory', content: state.userMemory ?? '' },
      { kind: 'summary', content: state.rollingSummary ?? '' },
      { kind: 'history', content: historyText },
    ],
  });

  return {
    conversationContext: fitted.segments
      .map((segment) => segment.content)
      .filter((content) => content.length > 0)
      .join('\n\n'),
    report: fitted.report,
  };
}

/**
 * handleGeneralChat — 无标签匹配时的 fallback 通用对话处理器
 */
export async function handleGeneralChat(
  state: typeof AgentState.State,
  llmConfig: LlmProviderConfig,
  logger: Logger = new Logger('Orchestrator'),
  contextState: ConversationContextState | undefined = state.contextState,
): Promise<OrchestratorStateUpdate> {
  const userInput = extractUserInput(state);
  const { conversationContext, report } = buildGeneralChatContext(
    state,
    contextState,
  );
  reportContextBudget(report, logger);
  const model = createLlmFromConfig(llmConfig, { temperature: 0.7 });
  const chain = buildGeneralChatPrompt(userInput)
    .pipe(model)
    .pipe(new StringOutputParser());
  const result = await chain.invoke({ input: userInput, conversationContext });
  return {
    messages: [...state.messages, new AIMessage(result)],
    previousIntent: state.intent,
    labels: [],
    pendingConfirm: null,
    // 通用闲聊走代码内置 prompt，没有 DB 版本可归因。
    promptBinding: {
      name: 'general-chat',
      version: null,
      source: 'code',
      agent: 'general-chat',
    },
    promptBindings: [],
    maxIterationsReached: false,
    answerPlan: null,
  };
}

/**
 * handleRagQuery — 知识库检索处理器
 */
const CITATION_PREVIEW_CHARS = 1500;

/** 把检索结果转成可下发/可落库的引用（内容截断，避免把整篇文档写进 meta）。 */
export function toRagCitations(results: RetrievedChunk[]): RagCitation[] {
  return results.map((r) => ({
    chunkId: r.chunkId,
    documentId: r.documentId,
    docId: r.docId,
    title: r.title,
    domain: r.domain,
    score: r.score,
    content: r.content.slice(0, CITATION_PREVIEW_CHARS),
  }));
}

export interface RagQueryOptions {
  /** 查询改写（中文 → 英文），失败时按 null 处理，不影响原问句检索 */
  queryRewriteService?: QueryRewriteService;
  /** 编排层已预取的检索结果；传入时不再检索一次 */
  prefetchedResults?: RetrievedChunk[];
  /** 本轮必答事实计划；存在时使用有计划提示词，否则沿用原 RAG_PROMPT */
  answerPlan?: AnswerPlan | null;
  /** 运行时 Planner；显式传入 answerPlan 时不调用。默认未注入，保持旧链路 */
  answerPlanService?: AnswerPlanService;
  /** 候选事实的问题相关性筛选器；仅注入 Planner 时使用 */
  answerPlanRelevanceFilter?: AnswerPlanRelevanceFilter;
  /** 覆盖闸门；仅当本轮有计划时运行。默认未注入，保持旧链路 */
  coverageGateService?: CoverageGateService;
}

/**
 * 把检索结果装进 RAG 段预算后逐条截断。
 * 标题/来源行始终保留；正文按句子或字符边界截断并带标记。
 *
 * 预算分配是「先给短结果它需要的，剩下的再分给长结果」，不是按条数一刀切：
 * 否则一篇 2,000 token 的文档和一篇 200 token 的文档各拿同样份额，短的那份
 * 会白白浪费，长的那份继续被切。
 */
export interface RagDocumentsDetailed {
  text: string;
  /** 仅包含正文未被预算截断、实际完整进入提示词的结果。 */
  deliveredHits: AnswerPlanRetrievalHit[];
}

/**
 * 构建 RAG 文档段，并同时报告实际完整交付的检索结果。
 * 泛问/broad 与检索层预装配结果直通；chunk 结果被截断时不报告交付，
 * 避免事实计划要求提示词里已经不存在的事实。
 */
export function buildRagDocumentsDetailed(
  results: RetrievedChunk[],
  versionNotice?: string | null,
  tokenBudget: number = CONTEXT_BUDGET_PROFILES.rag.segmentBudgets.turn,
): RagDocumentsDetailed {
  if (results.length === 0) return { text: '', deliveredHits: [] };

  const turnBudget = tokenBudget;
  const separator = '\n\n---\n\n';
  const headers = results.map(
    (r: any) =>
      `## ${r.title} (domain: ${r.domain}, priority: ${r.priority})\n`,
  );
  const fixedTokens =
    headers.reduce((sum, header) => sum + safeEstimateText(header).tokens, 0) +
    Math.max(0, results.length - 1) * safeEstimateText(separator).tokens +
    (versionNotice
      ? safeEstimateText(`${versionNotice}${separator}`).tokens
      : 0);
  const available = Math.max(1, turnBudget - fixedTokens);

  const items = results.map((r: any, index) => {
    const sections = assembledSectionsOf(r);
    return {
      index,
      result: r,
      assembled: sections !== null,
      fullTokens: safeEstimateText(r.content ?? '').tokens,
      sections: sections ?? [],
      prefix:
        typeof r.contentSectionPrefix === 'string'
          ? r.contentSectionPrefix
          : '',
      separator:
        typeof r.contentSectionSeparator === 'string'
          ? r.contentSectionSeparator
          : '\n\n…\n\n',
      retrievalOmitted: Array.isArray(r.omittedSections)
        ? r.omittedSections.filter(
            (heading: unknown): heading is string =>
              typeof heading === 'string' && heading.trim().length > 0,
          )
        : [],
    };
  });

  // 没有已装配文档时完全保留原有 chunk 公平份额分配，避免改变既有路径。
  if (!items.some((item) => item.assembled)) {
    const chunkBudgets = distributeChunkBudget(results, available);
    const deliveredHits: AnswerPlanRetrievalHit[] = [];
    const blocks = results.map((r: any, index) => {
      const content = r.content ?? '';
      const bodyBudget = Math.max(
        1,
        Math.min(safeEstimateText(content).tokens, chunkBudgets.get(r) ?? 1),
      );
      const truncated = truncateRagTextToTokenBudget(content, bodyBudget);
      if (!truncated.truncated) deliveredHits.push(toDeliveredHit(r));
      return `${headers[index]}${truncated.text}`;
    });
    return {
      text: [versionNotice ?? null, ...blocks].filter(Boolean).join(separator),
      deliveredHits,
    };
  }

  // 统一预算：已装配文档（归并 / broad / 章节扩选）与普通 chunk 共用同一份
  // 剩余预算。主命中优先完整保留，其余按内容长度从小到大完整装入；已装配
  // 文档装不下整篇时按章节单元整节装入/省略，不再无条件直通，也不做静默
  // 字符截断（单篇首节都放不下时才按句/表格边界兜底截断并标记）。
  const plans: Array<ResultBudgetPlan | null> = results.map(() => null);
  const assignWithBudget = (index: number, budget: number): number => {
    const item = items[index];
    if (budget <= 0) {
      plans[index] = { kind: 'omitted' };
      return 0;
    }
    if (item.fullTokens <= budget) {
      plans[index] = { kind: 'full' };
      return item.fullTokens;
    }
    if (item.assembled) {
      const packed = packAssembledSections(item, budget);
      if (packed.selected.length > 0) {
        plans[index] = { kind: 'sections', ...packed };
        return safeEstimateText(packed.text).tokens;
      }
      const firstContent =
        item.sections[0]?.content ?? item.result.content ?? '';
      const truncated = truncateRagTextToTokenBudget(firstContent, budget);
      if (truncated.text) {
        plans[index] = {
          kind: 'truncated',
          text: truncated.text,
          delivered: false,
        };
        return budget;
      }
      plans[index] = { kind: 'omitted' };
      return 0;
    }
    const truncated = truncateRagTextToTokenBudget(
      item.result.content ?? '',
      budget,
    );
    if (truncated.text || !truncated.truncated) {
      plans[index] = {
        kind: 'truncated',
        text: truncated.text,
        delivered: !truncated.truncated,
      };
      return budget;
    }
    plans[index] = { kind: 'omitted' };
    return 0;
  };

  let remaining = available;
  const primary = items[0];
  if (primary.fullTokens <= remaining) {
    plans[0] = { kind: 'full' };
    remaining -= primary.fullTokens;
    const rest = items
      .slice(1)
      .sort((a, b) => a.fullTokens - b.fullTokens || a.index - b.index);
    for (const item of rest) {
      if (item.fullTokens <= remaining) {
        plans[item.index] = { kind: 'full' };
        remaining -= item.fullTokens;
        continue;
      }
      if (remaining > 0) {
        assignWithBudget(item.index, remaining);
      }
      break;
    }
  } else {
    const sorted = [...items].sort(
      (a, b) => a.fullTokens - b.fullTokens || a.index - b.index,
    );
    let left = sorted.length;
    for (const item of sorted) {
      if (remaining <= 0 || left <= 0) break;
      const share = Math.floor(remaining / left);
      if (share <= 0) break;
      const budget = Math.max(1, Math.min(item.fullTokens, share));
      const consumed = assignWithBudget(item.index, budget);
      remaining = Math.max(0, remaining - consumed);
      left -= 1;
    }
  }

  const deliveredHits: AnswerPlanRetrievalHit[] = [];
  const blocks: string[] = [];
  for (const item of items) {
    const plan = plans[item.index];
    if (!plan || plan.kind === 'omitted') continue;
    const r = item.result;
    if (plan.kind === 'full') {
      deliveredHits.push(toDeliveredHit(r));
      blocks.push(`${headers[item.index]}${r.content ?? ''}`);
      continue;
    }
    if (plan.kind === 'sections') {
      const hit = toSectionDeliveredHit(r, plan.selected);
      if (hit) deliveredHits.push(hit);
      blocks.push(`${headers[item.index]}${plan.text}`);
      continue;
    }
    if (plan.delivered) deliveredHits.push(toDeliveredHit(r));
    blocks.push(`${headers[item.index]}${plan.text}`);
  }

  return {
    text: [versionNotice ?? null, ...blocks].filter(Boolean).join(separator),
    deliveredHits,
  };
}

interface AssembledSectionUnit {
  headingPath?: string;
  content: string;
  complete?: boolean;
  chunkIds?: string[];
}

type ResultBudgetPlan =
  | { kind: 'full' }
  | {
      kind: 'sections';
      selected: AssembledSectionUnit[];
      dropped: AssembledSectionUnit[];
      text: string;
    }
  | { kind: 'truncated'; text: string; delivered: boolean }
  | { kind: 'omitted' };

interface AssembledBudgetItem {
  index: number;
  result: any;
  assembled: boolean;
  fullTokens: number;
  sections: AssembledSectionUnit[];
  prefix: string;
  separator: string;
  retrievalOmitted: string[];
}

/** 取结果的章节单元；旧调用方只带 broad/preassembled 标记时整段视为一个单元。 */
function assembledSectionsOf(r: any): AssembledSectionUnit[] | null {
  if (Array.isArray(r.contentSections) && r.contentSections.length > 0) {
    return r.contentSections.filter(
      (section: any): section is AssembledSectionUnit =>
        !!section && typeof section.content === 'string',
    );
  }
  if (r.resultKind === 'document' || r.preassembled === true) {
    return [
      {
        content: r.content ?? '',
        complete: r.resultKind === 'document',
        ...(r.includedSections?.length === 1
          ? { headingPath: r.includedSections[0] }
          : {}),
      },
    ];
  }
  return null;
}

function renderAssembledSections(
  item: AssembledBudgetItem,
  selected: AssembledSectionUnit[],
): string {
  if (selected.length === 0) return '';
  const body = selected
    .map((section) => section.content ?? '')
    .filter((content) => content.length > 0)
    .join(item.separator);
  return item.prefix ? `${item.prefix}${item.separator}${body}` : body;
}

function renderAssembledWithOmission(
  item: AssembledBudgetItem,
  selected: AssembledSectionUnit[],
  dropped: AssembledSectionUnit[],
): string {
  let text = renderAssembledSections(item, selected);
  const omittedLabels = [
    ...item.retrievalOmitted,
    ...dropped
      .map((section) => section.headingPath?.trim() || '')
      .filter(Boolean),
  ];
  const unnamedDropped = dropped.filter(
    (section) => !section.headingPath?.trim(),
  ).length;
  if (unnamedDropped > 0) omittedLabels.push(`${unnamedDropped} section(s)`);
  if (omittedLabels.length > 0) {
    const marker = `[omitted: ${omittedLabels.join('；')}]`;
    text = text ? `${text}${item.separator}${marker}` : marker;
  }
  return text;
}

/**
 * 在预算内按章节顺序整节装入（跳过放不下的章节继续尝试后续章节）；
 * 省略时附 `[omitted: ...]` 标记，且最终正文严格不超过预算。
 */
function packAssembledSections(
  item: AssembledBudgetItem,
  budget: number,
): {
  selected: AssembledSectionUnit[];
  dropped: AssembledSectionUnit[];
  text: string;
} {
  const selected: AssembledSectionUnit[] = [];
  for (const section of item.sections) {
    const candidate = [...selected, section];
    const text = renderAssembledSections(item, candidate);
    if (safeEstimateText(text).tokens <= budget) selected.push(section);
  }
  const selectedSet = new Set(selected);
  let dropped = item.sections.filter((section) => !selectedSet.has(section));
  let text = renderAssembledWithOmission(item, selected, dropped);
  while (selected.length > 0 && safeEstimateText(text).tokens > budget) {
    const removed = selected.pop() as AssembledSectionUnit;
    dropped = [removed, ...dropped];
    text = renderAssembledWithOmission(item, selected, dropped);
  }
  if (selected.length === 0) {
    return { selected: [], dropped, text: '' };
  }
  return { selected, dropped, text };
}

function toSectionDeliveredHit(
  r: any,
  delivered: AssembledSectionUnit[],
): AnswerPlanRetrievalHit | null {
  const includedSections = [
    ...new Set(
      delivered
        .filter(
          (section) =>
            section.complete &&
            typeof section.headingPath === 'string' &&
            section.headingPath.trim().length > 0,
        )
        .map((section) => section.headingPath!.trim()),
    ),
  ];
  const chunkIds = [
    ...new Set(
      delivered
        .flatMap((section) => section.chunkIds ?? [])
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];
  if (includedSections.length === 0 && chunkIds.length === 0) return null;
  return {
    chunkId: '',
    documentId: r.documentId,
    resultKind: r.resultKind,
    ...(includedSections.length > 0 ? { includedSections } : {}),
    ...(chunkIds.length > 0 ? { chunkIds } : {}),
  };
}

function toDeliveredHit(r: any): AnswerPlanRetrievalHit {
  return {
    chunkId: r.chunkId,
    documentId: r.documentId,
    resultKind: r.resultKind,
    includedSections: r.includedSections,
    ...(Array.isArray(r.matchedChunkIds) && r.matchedChunkIds.length > 0
      ? { chunkIds: r.matchedChunkIds }
      : {}),
  };
}

export function buildRagDocuments(
  results: RetrievedChunk[],
  versionNotice?: string | null,
  tokenBudget: number = CONTEXT_BUDGET_PROFILES.rag.segmentBudgets.turn,
): string {
  return buildRagDocumentsDetailed(results, versionNotice, tokenBudget).text;
}

/**
 * 按内容长度从小到大分配预算：短结果只拿自己需要的，余量滚给后面的长结果。
 * 同一篇文档（已合并后的结果）拿到的是**上限**，下游再从头部截断。
 *
 * 主命中结果（检索顺序第一条）优先完整保留：合并结果若被截断，不仅丢失尾部章节，
 * 还会因「截断即不交付」被排除出事实计划候选。主结果单独超预算时回退到均分，
 * 避免挤占其他结果。
 */
function distributeChunkBudget(
  chunks: RetrievedChunk[],
  available: number,
): Map<RetrievedChunk, number> {
  const budgets = new Map<RetrievedChunk, number>();
  if (chunks.length === 0) return budgets;

  const sized = chunks.map((chunk) => ({
    chunk,
    tokens: safeEstimateText(chunk.content ?? '').tokens,
  }));
  const remainingBudget = Math.max(0, available);
  const primary = sized[0];

  if (primary.tokens <= remainingBudget) {
    budgets.set(primary.chunk, primary.tokens);
    allocateCompactRemainder(
      sized.slice(1),
      remainingBudget - primary.tokens,
      budgets,
    );
  } else {
    allocateSmallFirst(sized, remainingBudget, budgets);
  }

  return budgets;
}

/**
 * 主结果保留后，剩余预算优先让短结果「完整装入」，避免均分把每个结果都切一点、
 * 结果全部变成截断而不交付事实计划；装不下的最长结果拿剩余额度截断。
 */
function allocateCompactRemainder(
  items: Array<{ chunk: RetrievedChunk; tokens: number }>,
  available: number,
  budgets: Map<RetrievedChunk, number>,
): void {
  const sized = [...items].sort((a, b) => a.tokens - b.tokens);
  let remaining = Math.max(0, available);
  for (const item of sized) {
    if (item.tokens <= remaining) {
      budgets.set(item.chunk, item.tokens);
      remaining -= item.tokens;
      continue;
    }
    if (remaining > 0) {
      budgets.set(item.chunk, remaining);
    }
    break;
  }
}

function allocateSmallFirst(
  items: Array<{ chunk: RetrievedChunk; tokens: number }>,
  available: number,
  budgets: Map<RetrievedChunk, number>,
): void {
  const sized = [...items].sort((a, b) => a.tokens - b.tokens);
  let remaining = Math.max(0, available);
  let left = sized.length;
  for (const item of sized) {
    const share = Math.floor(remaining / left);
    const budget = Math.max(1, Math.min(item.tokens, share));
    budgets.set(item.chunk, budget);
    remaining = Math.max(0, remaining - budget);
    left -= 1;
  }
}

/**
 * RAG 文本段组装：文档块和记忆分别受各自分段预算约束。
 * 空检索结果不做任何占位填充，由调用方走既有 fallback。
 *
 * 文档预算不是固定 2,500：memory/summary 用不完的额度会让给文档段，
 * 否则多轮对话为空时 2,100 token 预算闲置，文档却仍被切。
 */
export function prepareRagContext(
  state: typeof AgentState.State,
  results: RetrievedChunk[],
  versionNotice?: string | null,
  contextState: ConversationContextState | undefined = state.contextState,
  options?: { turnTokenBudget?: number },
): {
  documents: string;
  memory: string;
  summary: string;
  report: ContextBudgetReport;
  /** 实际完整进入 turn 段的结果；turn 段被截断时清空。 */
  deliveredHits: AnswerPlanRetrievalHit[];
} {
  const profile = CONTEXT_BUDGET_PROFILES.rag;
  const taskContent = formatContextSummary(contextState, state.pendingConfirm);
  const memoryContent = state.userMemory ?? '';
  const summaryContent = state.rollingSummary ?? '';
  // 按「截断后」占用估算：memory/summary 超过各自上限时只占上限。
  const nonTurnTokens = estimateRagNonTurnTokens({
    taskContent,
    memoryContent,
    summaryContent,
    profile,
  });
  const effectiveBudget = profile.inputTokenBudget - profile.safetyMargin;
  const turnBudget =
    options?.turnTokenBudget !== undefined
      ? Math.max(0, Math.floor(options.turnTokenBudget))
      : Math.max(profile.segmentBudgets.turn, effectiveBudget - nonTurnTokens);
  const built = buildRagDocumentsDetailed(results, versionNotice, turnBudget);
  const fitted = fitTextSegments({
    path: 'rag',
    profile: {
      ...profile,
      segmentBudgets: { ...profile.segmentBudgets, turn: turnBudget },
    },
    segments: [
      { kind: 'task', content: taskContent },
      { kind: 'memory', content: memoryContent },
      { kind: 'summary', content: summaryContent },
      {
        kind: 'turn',
        content: built.text,
      },
    ],
  });
  const turnContent =
    fitted.segments.find((segment) => segment.kind === 'turn')?.content ?? '';
  return {
    documents: turnContent,
    memory:
      fitted.segments.find((segment) => segment.kind === 'memory')?.content ??
      '',
    summary: joinContextSegments(fitted.segments),
    report: fitted.report,
    deliveredHits: turnContent === built.text ? built.deliveredHits : [],
  };
}

/** 把受预算约束的上下文分段按固定顺序拼成一段文本（保持空段不占位）。 */
function joinContextSegments(
  segments: Array<{ kind: string; content: string }>,
): string {
  return ['task', 'memory', 'summary']
    .map(
      (kind) =>
        segments.find((segment) => segment.kind === kind)?.content ?? '',
    )
    .filter((content) => content.length > 0)
    .join('\n\n');
}

/**
 * 回答阶段交给模型的知识片段数。
 *
 * 候选池通常 30–65 条，固定 3 条会漏掉文档中段的事实（退货损坏、退券、
 * COD 拒收都吃过这个亏）。默认 5，配置中心可调，回滚只需改回 3。
 */
function answerTopK(): number {
  const configured = getAiConfig('retrieval.answerTopK');
  return typeof configured === 'number' && Number.isFinite(configured)
    ? Math.max(1, Math.floor(configured))
    : 5;
}

/**
 * 检索知识库：原问句 + 英文改写变体。
 *
 * 单独抽出来是为了让「预取」和「真正生成回答」共用同一次检索，
 * 而不是在编排收尾再查一遍。
 */
export async function retrieveKnowledge(
  userInput: string,
  ragRetrievalService: RagRetrievalService,
  queryRewriteService?: QueryRewriteService,
): Promise<RetrievedChunk[]> {
  const rewritten = queryRewriteService
    ? await queryRewriteService.rewrite(userInput).catch(() => null)
    : null;
  return ragRetrievalService.retrieve(userInput, {
    topK: answerTopK(),
    queryVariants: rewritten ? [rewritten] : undefined,
  });
}

export interface KnowledgeAnswerResult {
  answer: string | null;
  ragSources: RagCitation[];
  answerPlan: AnswerPlanTurnMetadata | null;
  failClosedReason: string | null;
  promptName: 'rag' | 'rag-fallback';
}

/**
 * 生成知识库回答，只负责「这次草稿能不能发布」，不决定整轮是否转人工。
 * 主知识回答出口与编排层补充知识共用，避免补充失败被误升级为整轮转人工。
 */
export async function generateKnowledgeAnswer(
  state: typeof AgentState.State,
  llmConfig: LlmProviderConfig,
  ragRetrievalService: RagRetrievalService,
  versionNotice?: string | null,
  options?: RagQueryOptions,
  contextState: ConversationContextState | undefined = state.contextState,
): Promise<KnowledgeAnswerResult> {
  const logger = new Logger('Orchestrator');
  const userInput = extractUserInput(state);
  const results =
    options?.prefetchedResults ??
    (await retrieveKnowledge(
      userInput,
      ragRetrievalService,
      options?.queryRewriteService,
    ));
  if (results.length === 0) {
    logger.log(
      '[orchestrator] RAG: no relevant documents found, using fallback',
    );
    const fallbackContext = fitTextSegments({
      path: 'rag',
      segments: [
        {
          kind: 'task',
          content: formatContextSummary(contextState, state.pendingConfirm),
        },
        { kind: 'memory', content: state.userMemory ?? '' },
        { kind: 'summary', content: state.rollingSummary ?? '' },
      ],
    });
    reportContextBudget(fallbackContext.report, logger);
    const model = createLlmFromConfig(llmConfig, { temperature: 0.3 });
    const chain = buildRagFallbackPrompt(userInput)
      .pipe(model)
      .pipe(new StringOutputParser());
    const result = await chain.invoke({
      input: userInput,
      memory: joinContextSegments(fallbackContext.segments),
    });
    return {
      answer: result,
      ragSources: [],
      answerPlan: null,
      failClosedReason: null,
      promptName: 'rag-fallback',
    };
  }
  const taskContent = formatContextSummary(contextState, state.pendingConfirm);
  const nonTurnTokens = estimateRagNonTurnTokens({
    taskContent,
    memoryContent: state.userMemory ?? '',
    summaryContent: state.rollingSummary ?? '',
  });
  const planCapacity = computeRagPlanTokenBudget({
    userInput,
    nonTurnTokens,
  });
  let prepared = prepareRagContext(state, results, versionNotice, contextState);

  // 运行时计划：优先使用调用方显式传入的计划；否则在注入 Planner 时按本轮
  // 检索命中生成。Planner 失败/无 ready 事实集 → 无计划，沿用旧 RAG_PROMPT。
  let plan: AnswerPlan | null = options?.answerPlan ?? null;
  if (options?.answerPlan === undefined && options?.answerPlanService) {
    plan = await options.answerPlanService
      .planForQuestion({
        question: userInput,
        retrievedHits: prepared.deliveredHits,
        ...(options.answerPlanRelevanceFilter
          ? { relevanceFilter: options.answerPlanRelevanceFilter }
          : {}),
        planTokenBudget: planCapacity.planTokenBudget,
      })
      .catch((err: any) => {
        logger.warn(
          `[orchestrator] RAG planner failed, continue without plan: ${err?.message ?? err}`,
        );
        return null;
      });
  }

  const planTokens = plan ? estimateAnswerPlanTokens(plan.facts) : 0;
  const needsBatch = !!plan && planTokens > planCapacity.planTokenBudget;
  const batches =
    needsBatch && plan
      ? splitAnswerPlanFactsByTokenBudget(
          plan.facts,
          planCapacity.planTokenBudget,
        )
      : [];
  const overflowBatches = needsBatch ? Math.max(1, batches.length) : 0;
  const maxPlanCallTokens = needsBatch
    ? Math.max(0, ...batches.map((batch) => estimateAnswerPlanTokens(batch)))
    : planTokens;
  if (plan) {
    // 计划文本计入输入预算：文档预算 = 留给文档+计划的总预算 - 本次单次调用
    // 实际装载的计划 token；初始文档超出时才按该预算重建文档段。
    const docsBudget = Math.max(
      0,
      planCapacity.availableForDocsAndPlan - maxPlanCallTokens,
    );
    if (safeEstimateText(prepared.documents).tokens > docsBudget) {
      prepared = prepareRagContext(
        state,
        results,
        versionNotice,
        contextState,
        { turnTokenBudget: docsBudget },
      );
    }
    prepared.report.planTokenBudget = planCapacity.planTokenBudget;
    prepared.report.planTokensUsed = planTokens;
    prepared.report.planRequiredFactCount =
      plan.budget?.requiredFactCount ?? plan.facts.length;
    prepared.report.planSupportingFactCount =
      plan.budget?.supportingFactIds.length ?? 0;
    prepared.report.planRequiredOverflow =
      plan.budget?.requiredOverflow ?? needsBatch;
    prepared.report.planOverflowBatches = overflowBatches;
  }
  reportContextBudget(prepared.report, logger);

  const model = createLlmFromConfig(llmConfig, { temperature: 0 });
  let draft: string;
  if (needsBatch && plan && batches.length > 1) {
    const drafts = await mapWithConcurrency(
      batches,
      RAG_PLAN_BATCH_CONCURRENCY,
      async (batch) => {
        const batchPlan: Pick<AnswerPlan, 'factIds' | 'facts'> = {
          factIds: batch.map((fact) => fact.factId),
          facts: batch,
        };
        const batchChain = buildRagPrompt(batchPlan, userInput)
          .pipe(model)
          .pipe(new StringOutputParser());
        return batchChain.invoke({
          input: userInput,
          documents: prepared.documents,
          memory: prepared.summary,
        });
      },
    );
    logger.log(
      `[orchestrator] RAG plan overflow: required facts generated in ${drafts.length} batches then merged`,
    );
    const mergeChain = buildRagMergePrompt(userInput)
      .pipe(model)
      .pipe(new StringOutputParser());
    draft = await mergeChain.invoke({
      question: userInput,
      drafts: drafts
        .map((content, index) => `### Draft ${index + 1}\n${content}`)
        .join('\n\n'),
    });
  } else {
    const chain = buildRagPrompt(plan, userInput)
      .pipe(model)
      .pipe(new StringOutputParser());
    draft = await chain.invoke({
      input: userInput,
      documents: prepared.documents,
      memory: prepared.summary,
    });
  }

  let finalContent = draft;
  let answerPlanMetadata: AnswerPlanTurnMetadata | null = null;
  let failClosedReason: string | null = null;

  // 覆盖闸门：仅当有计划且注入了闸门时运行；未注入时行为与旧链路完全一致。
  if (plan && options?.coverageGateService) {
    let outcome: CoverageGateOutcome;
    try {
      outcome = await options.coverageGateService.enforce({
        plan,
        question: userInput,
        draftAnswer: draft,
      });
    } catch (err: any) {
      logger.warn(
        `[orchestrator] coverage gate threw unexpectedly: ${err?.message ?? err}`,
      );
      outcome = {
        gateStatus: 'degraded_checker_unavailable',
        published: false,
        finalAnswer: null,
        missingFactIds: [],
        repairAttempts: 0,
        degradedReason: 'checker_unavailable',
        checkerVersion: COVERAGE_CHECKER_VERSION,
        verdicts: [],
      };
    }
    answerPlanMetadata = buildAnswerPlanTurnMetadata(plan, outcome);
    if (outcome.published && outcome.finalAnswer !== null) {
      // passed 时 finalAnswer 与草稿逐字一致；repaired 时发布补写后的受约束答案。
      finalContent = outcome.finalAnswer;
    } else {
      // fail-closed：不发布草稿；是否转人工由调用方按回答依据分型决定。
      failClosedReason =
        outcome.gateStatus === 'degraded_missing_facts'
          ? 'coverage_gate_missing_facts'
          : `coverage_gate_${outcome.degradedReason ?? 'degraded'}`;
    }
  }

  return {
    answer: failClosedReason ? null : finalContent,
    ragSources: failClosedReason ? [] : toRagCitations(results),
    answerPlan: answerPlanMetadata,
    failClosedReason,
    promptName: 'rag',
  };
}

export async function handleRagQuery(
  state: typeof AgentState.State,
  llmConfig: LlmProviderConfig,
  ragRetrievalService: RagRetrievalService,
  /**
   * 跨版本告知（可选）：上一轮用的是旧版政策时，提醒模型以本次为准。
   * 放在文档块最前面，模型会把它当作本次检索的上下文提示。
   */
  versionNotice?: string | null,
  options?: RagQueryOptions,
  contextState: ConversationContextState | undefined = state.contextState,
): Promise<OrchestratorStateUpdate> {
  const userInput = extractUserInput(state);
  const generated = await generateKnowledgeAnswer(
    state,
    llmConfig,
    ragRetrievalService,
    versionNotice,
    options,
    contextState,
  );
  const finalContent = generated.failClosedReason
    ? handoffReply('no_evidence', userInput)
    : (generated.answer ?? '');
  const base: OrchestratorStateUpdate = {
    messages: [...state.messages, new AIMessage(finalContent)],
    previousIntent: state.intent,
    labels: [],
    pendingConfirm: null,
    ragSources: generated.ragSources,
    promptBinding: {
      name: generated.promptName,
      version: null,
      source: 'code',
      agent: 'rag',
    },
    promptBindings: [],
    maxIterationsReached: false,
    answerPlan: generated.answerPlan,
  };
  if (generated.failClosedReason) {
    base.transferToHuman = true;
    base.transferReason = generated.failClosedReason;
  }
  return base;
}
