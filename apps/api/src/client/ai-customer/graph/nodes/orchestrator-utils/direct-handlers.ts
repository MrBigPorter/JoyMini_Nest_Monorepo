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
  RAG_PROMPT,
  RAG_FALLBACK_PROMPT,
} from '@api/client/ai-customer/graph/agents/prompts/rag-prompt';
import { GENERAL_CHAT_PROMPT } from '@api/client/ai-customer/graph/agents/prompts/general-chat-prompt';
import {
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
import { Logger } from '@nestjs/common';

const GENERAL_CHAT_HISTORY_TOKEN_BUDGET = 3_000;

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
  const chain = GENERAL_CHAT_PROMPT.pipe(model).pipe(new StringOutputParser());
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
}

/**
 * 把检索结果按 topK 均分 RAG 段预算后逐条截断。
 * 标题/来源行始终保留；正文按句子或字符边界截断并带标记。
 */
export function buildRagDocuments(
  results: RetrievedChunk[],
  versionNotice?: string | null,
): string {
  if (results.length === 0) return '';

  const turnBudget = CONTEXT_BUDGET_PROFILES.rag.segmentBudgets.turn;
  const separator = '\n\n---\n\n';
  const headers = results.map(
    (r: any) => `## ${r.title} (domain: ${r.domain}, priority: ${r.priority})\n`,
  );
  // broad 文档结果已在检索层按 broadBudgetTokens 装配完成：
  // 它已只包含选中的整节并标注 omitted，这里不再二次均分或截断。
  const documentResults = results.filter(
    (r) => r.resultKind === 'document',
  );
  const chunkResults = results.filter((r) => r.resultKind !== 'document');
  const documentTokens = documentResults.reduce(
    (sum, r) => sum + safeEstimateText(r.content ?? '').tokens,
    0,
  );

  // 先扣固定开销（版本提示 + 分隔符 + 来源行），剩余预算按结果条数公平分配。
  // 短结果只拿自己需要的，长结果也不会再按条数被切成固定等分。
  const fixedTokens =
    headers.reduce((sum, header) => sum + safeEstimateText(header).tokens, 0) +
    Math.max(0, results.length - 1) *
      safeEstimateText(separator).tokens +
    (versionNotice
      ? safeEstimateText(`${versionNotice}${separator}`).tokens
      : 0);
  const available = Math.max(1, turnBudget - fixedTokens);
  // 文档结果已占用自己的预算，specific 片段只在剩余空间里均分。
  const chunkAvailable = Math.max(0, available - documentTokens);
  const fairShare = Math.max(
    1,
    chunkResults.length > 0
      ? Math.floor(chunkAvailable / chunkResults.length)
      : chunkAvailable,
  );

  const blocks = results.map((r: any, index: number) => {
    const content = r.content ?? '';
    if (r.resultKind === 'document') {
      // 直通：整节/整表不能在中途被切断。
      return `${headers[index]}${content}`;
    }
    const bodyBudget = Math.max(
      1,
      Math.min(safeEstimateText(content).tokens, fairShare),
    );
    const body = truncateRagTextToTokenBudget(content, bodyBudget).text;
    return `${headers[index]}${body}`;
  });

  return [versionNotice ?? null, ...blocks]
    .filter(Boolean)
    .join(separator);
}

/**
 * RAG 文本段组装：文档块和记忆分别受各自分段预算约束。
 * 空检索结果不做任何占位填充，由调用方走既有 fallback。
 */
export function prepareRagContext(
  state: typeof AgentState.State,
  results: RetrievedChunk[],
  versionNotice?: string | null,
  contextState: ConversationContextState | undefined = state.contextState,
): {
  documents: string;
  memory: string;
  summary: string;
  report: ContextBudgetReport;
} {
  const fitted = fitTextSegments({
    path: 'rag',
    segments: [
      {
        kind: 'task',
        content: formatContextSummary(contextState, state.pendingConfirm),
      },
      { kind: 'memory', content: state.userMemory ?? '' },
      { kind: 'summary', content: state.rollingSummary ?? '' },
      { kind: 'turn', content: buildRagDocuments(results, versionNotice) },
    ],
  });
  return {
    documents: fitted.segments.find((segment) => segment.kind === 'turn')?.content ?? '',
    memory: fitted.segments.find((segment) => segment.kind === 'memory')?.content ?? '',
    summary: joinContextSegments(fitted.segments),
    report: fitted.report,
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
    topK: 3,
    queryVariants: rewritten ? [rewritten] : undefined,
  });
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
          content: formatContextSummary(
            contextState,
            state.pendingConfirm,
          ),
        },
        { kind: 'memory', content: state.userMemory ?? '' },
        { kind: 'summary', content: state.rollingSummary ?? '' },
      ],
    });
    reportContextBudget(fallbackContext.report, logger);
    const model = createLlmFromConfig(llmConfig, { temperature: 0.3 });
    const chain = RAG_FALLBACK_PROMPT.pipe(model).pipe(
      new StringOutputParser(),
    );
    const result = await chain.invoke({
      input: userInput,
      memory: joinContextSegments(fallbackContext.segments),
    });
    return {
      messages: [...state.messages, new AIMessage(result)],
      previousIntent: state.intent,
      labels: [],
      pendingConfirm: null,
      ragSources: [],
      promptBinding: {
        name: 'rag-fallback',
        version: null,
        source: 'code',
        agent: 'rag',
      },
      promptBindings: [],
      maxIterationsReached: false,
    };
  }
  const prepared = prepareRagContext(
    state,
    results,
    versionNotice,
    contextState,
  );
  reportContextBudget(prepared.report, logger);
  const model = createLlmFromConfig(llmConfig, { temperature: 0.3 });
  const chain = RAG_PROMPT.pipe(model).pipe(new StringOutputParser());
  const result = await chain.invoke({
    input: userInput,
    documents: prepared.documents,
    memory: prepared.summary,
  });
  return {
    messages: [...state.messages, new AIMessage(result)],
    previousIntent: state.intent,
    labels: [],
    pendingConfirm: null,
    ragSources: toRagCitations(results),
    promptBinding: {
      name: 'rag',
      version: null,
      source: 'code',
      agent: 'rag',
    },
    promptBindings: [],
    maxIterationsReached: false,
  };
}
