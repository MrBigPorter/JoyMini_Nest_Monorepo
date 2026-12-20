import { Logger } from '@nestjs/common';
import { convertToOpenAITool } from '@langchain/core/utils/function_calling';
import { incCounter } from '@api/common/metrics/metrics';
import {
  CONTEXT_BUDGET_PROFILES,
  ContextBudgetProfile,
  ContextPath,
  MIN_CONTEXT_MESSAGES,
} from '@api/client/ai-customer/graph/constants';
import {
  TokenEstimate,
  groupMessages,
  safeEstimateMessages,
  safeEstimateText,
  safeEstimateTokens,
  trimContextToBudget,
} from './context-manager';

/** 分段口径：与指标标签、结构化日志保持一致。 */
export type ContextSegment =
  | 'system'
  | 'tools'
  | 'task'
  | 'action'
  | 'memory'
  | 'summary'
  | 'history'
  | 'turn';

export interface ContextBudgetReport {
  path: ContextPath;
  /** 完整输入上限（不含输出预留）。 */
  inputTokenBudget: number;
  outputReserve: number;
  segments: Record<ContextSegment, number>;
  estimatedInputTokens: number;
  /** 被整组丢弃的历史消息组数。 */
  trimmedGroups: number;
  /** 被截断的文本段/注入段数量。 */
  trimmedSegments: number;
  /** 裁剪释放的 token 数。 */
  trimmedTokens: number;
  fallbackUsed: boolean;
  /** 保护项本身已超过输入预算。 */
  exceeded: boolean;
  /** 必答计划容量预算（仅 RAG 计划路径写入）。 */
  planTokenBudget?: number;
  /** 完整必答计划渲染文本的 token 估算。 */
  planTokensUsed?: number;
  /** 进入必答计划的 required 事实数。 */
  planRequiredFactCount?: number;
  /** 单独记账、不进入必答计划的 supporting 事实数。 */
  planSupportingFactCount?: number;
  /** required 渲染 token 超出单次调用容量时为 true。 */
  planRequiredOverflow?: boolean;
  /** required 超预算时分批生成+合并的批次数；未溢出为 0。 */
  planOverflowBatches?: number;
}

export type InjectionKind = 'summary' | 'action' | 'memory' | 'task';

export interface ContextInjection {
  kind: InjectionKind;
  content: string;
}

export interface AgentContextInput {
  path?: 'react';
  systemPrompt: string;
  tools?: unknown[];
  injections?: ContextInjection[];
  history: any[];
  profile?: ContextBudgetProfile;
  logger?: Logger;
}

export interface AgentContextResult {
  /** 裁剪后的历史消息；注入消息单独返回，不写回 state.messages。 */
  history: any[];
  injections: ContextInjection[];
  report: ContextBudgetReport;
}

export interface TextSegmentInput {
  kind: 'system' | 'task' | 'action' | 'memory' | 'summary' | 'history' | 'turn';
  content: string;
}

export interface TextSegmentsInput {
  path: Exclude<ContextPath, 'react'>;
  segments: TextSegmentInput[];
  profile?: ContextBudgetProfile;
  logger?: Logger;
}

export interface TextSegmentsResult {
  segments: TextSegmentInput[];
  report: ContextBudgetReport;
}

const TRUNCATION_MARKER = '…[truncated]';

/**
 * 组装 ReAct 路径的输入：先估算 system、工具、注入消息，再把剩余预算
 * 交给历史裁剪。工具调用/结果按组保留；最近 MIN_CONTEXT_MESSAGES 条
 * 消息所在的组不参与驱逐。
 */
export function assembleAgentContext(
  input: AgentContextInput,
): AgentContextResult {
  const profile = input.profile ?? CONTEXT_BUDGET_PROFILES.react;
  const segments = emptySegments();
  let fallbackUsed = false;
  let trimmedSegments = 0;
  let trimmedTokens = 0;

  const systemEstimate = safeEstimateText(input.systemPrompt);
  segments.system = systemEstimate.tokens;
  fallbackUsed = fallbackUsed || systemEstimate.fallback;

  const toolsEstimate = estimateToolsTokens(input.tools ?? []);
  segments.tools = toolsEstimate.tokens;
  fallbackUsed = fallbackUsed || toolsEstimate.fallback;

  const injections: ContextInjection[] = [];
  for (const injection of input.injections ?? []) {
    const estimate = safeEstimateText(injection.content);
    fallbackUsed = fallbackUsed || estimate.fallback;
    const budget = injectionBudget(injection.kind, profile);
    if (budget !== null && estimate.tokens > budget) {
      const truncated = truncateTextToTokenBudget(injection.content, budget);
      injections.push({ ...injection, content: truncated.text });
      const after = safeEstimateText(truncated.text);
      segments[injection.kind] += after.tokens;
      fallbackUsed = fallbackUsed || after.fallback;
      trimmedSegments += 1;
      trimmedTokens += Math.max(0, estimate.tokens - after.tokens);
    } else {
      injections.push(injection);
      segments[injection.kind] += estimate.tokens;
    }
  }

  const nonHistoryTokens =
    segments.system +
    segments.tools +
    segments.task +
    segments.action +
    segments.memory +
    segments.summary;

  const effectiveBudget = profile.inputTokenBudget - profile.safetyMargin;
  const historyBudget = Math.max(
    0,
    Math.min(profile.segmentBudgets.history, effectiveBudget - nonHistoryTokens),
  );

  const preparedHistory = truncateLongToolResults(
    input.history,
    profile.segmentBudgets.turn,
  );
  trimmedSegments += preparedHistory.truncatedCount;
  trimmedTokens += preparedHistory.freedTokens;

  const groupsBefore = groupMessages(preparedHistory.messages).length;
  const trimmedHistory = trimContextToBudget(preparedHistory.messages, {
    maxTokens: historyBudget,
    minRecent: MIN_CONTEXT_MESSAGES,
  });
  const groupsAfter = groupMessages(trimmedHistory).length;
  const trimmedGroups = Math.max(0, groupsBefore - groupsAfter);
  const historyBefore = safeEstimateMessages(preparedHistory.messages);
  const historyAfter = safeEstimateMessages(trimmedHistory);
  fallbackUsed = fallbackUsed || historyAfter.fallback;
  segments.history = historyAfter.tokens;
  trimmedTokens += Math.max(0, historyBefore.tokens - historyAfter.tokens);

  const estimatedInputTokens = nonHistoryTokens + segments.history;
  // 保护项（system + 工具定义）不能截断，但它们超过分段上限时也必须可见，
  // 否则运维调大/调小 systemAndTools 都不会有任何信号。
  const protectedSegmentOverBudget =
    segments.system + segments.tools >
    profile.segmentBudgets.systemAndTools;
  const exceeded =
    protectedSegmentOverBudget || estimatedInputTokens > effectiveBudget;

  return {
    history: trimmedHistory,
    injections,
    report: {
      path: input.path ?? 'react',
      inputTokenBudget: profile.inputTokenBudget,
      outputReserve: profile.outputReserve,
      segments,
      estimatedInputTokens,
      trimmedGroups,
      trimmedSegments,
      trimmedTokens,
      fallbackUsed,
      exceeded,
    },
  };
}

/**
 * 文本型路径（闲聊、RAG、答案合成）的裁剪入口：按分段上限截断文本。
 * 保护型分段（system/task/action）不截断；各分段上限之和等于
 * 「输入预算 - 安全余量」，因此正常路径不需要再做全局裁剪。
 */
export function fitTextSegments(input: TextSegmentsInput): TextSegmentsResult {
  const profile = input.profile ?? CONTEXT_BUDGET_PROFILES[input.path];
  const segments = emptySegments();
  const fitted: TextSegmentInput[] = [];
  let fallbackUsed = false;
  let trimmedSegments = 0;
  let trimmedTokens = 0;

  for (const segment of input.segments) {
    const estimate = safeEstimateText(segment.content);
    fallbackUsed = fallbackUsed || estimate.fallback;
    const budget = textSegmentBudget(segment.kind, profile);
    if (budget !== null && estimate.tokens > budget) {
      const truncated = truncateTextToTokenBudget(segment.content, budget);
      fitted.push({ ...segment, content: truncated.text });
      const after = safeEstimateText(truncated.text);
      segments[segment.kind] += after.tokens;
      fallbackUsed = fallbackUsed || after.fallback;
      trimmedSegments += 1;
      trimmedTokens += Math.max(0, estimate.tokens - after.tokens);
    } else {
      fitted.push(segment);
      segments[segment.kind] += estimate.tokens;
    }
  }

  const estimatedInputTokens = Object.values(segments).reduce(
    (sum, tokens) => sum + tokens,
    0,
  );
  const effectiveBudget = profile.inputTokenBudget - profile.safetyMargin;

  return {
    segments: fitted,
    report: {
      path: input.path,
      inputTokenBudget: profile.inputTokenBudget,
      outputReserve: profile.outputReserve,
      segments,
      estimatedInputTokens,
      trimmedGroups: 0,
      trimmedSegments,
      trimmedTokens,
      fallbackUsed,
      exceeded: estimatedInputTokens > effectiveBudget,
    },
  };
}

/**
 * 估算工具定义（name + description + 真实 JSON Schema）。
 *
 * 不能直接 JSON.stringify(Zod schema)：实测只会剩下 `_def.typeName`，
 * 字段名/类型/describe 全部丢失，会系统性低估工具分段的 token。
 * 这里复用 LangChain bindTools 同一条转换链路，拿到真正下发的 schema。
 */
export function estimateToolsTokens(tools: unknown[]): TokenEstimate {
  const parts: string[] = [];
  for (const tool of tools) {
    const item = tool as any;
    try {
      parts.push(safeJson(convertToOpenAITool(item)));
    } catch {
      // 非标准工具对象：退回 name/description/parameters 的宽松估算。
      parts.push(
        `${item?.name ?? ''}\n${item?.description ?? ''}\n${safeJson(
          item?.schema ?? item?.parameters ?? '',
        )}`,
      );
    }
  }
  return safeEstimateText(parts.join('\n'));
}

/**
 * 按 token 预算截断文本：优先在句号/换行/分号等边界切，找不到合适边界
 * 时按字符硬切，并追加固定标记。空字符串保持为空，不产生占位内容。
 */
export function truncateTextToTokenBudget(
  text: string,
  maxTokens: number,
): { text: string; truncated: boolean } {
  if (!text || maxTokens <= 0) {
    return { text: text ?? '', truncated: false };
  }
  const current = safeEstimateText(text);
  if (current.tokens <= maxTokens) {
    return { text, truncated: false };
  }

  const markerTokens = safeEstimateText(TRUNCATION_MARKER).tokens;
  if (maxTokens <= markerTokens) {
    return { text: '', truncated: true };
  }

  const contentMaxTokens = maxTokens - markerTokens;
  const maxChars = Math.max(
    1,
    Math.floor((contentMaxTokens - 8) * 2.5),
  );
  const slice = text.slice(0, maxChars);
  const boundary = findBoundary(slice);
  const cutAt =
    boundary >= Math.floor(maxChars * 0.6) ? boundary + 1 : maxChars;
  return {
    text: `${text.slice(0, cutAt)}${TRUNCATION_MARKER}`,
    truncated: true,
  };
}

/**
 * RAG 结果正文截断：优先在空行（章节/段落）边界收口，其次整块表格。
 *
 * 与通用截断的区别：表格块一旦放不下就整块省略，绝不在表格中间切开
 * ——半张表比没有表更容易让模型读错。
 */
export function truncateRagTextToTokenBudget(
  text: string,
  maxTokens: number,
): { text: string; truncated: boolean } {
  if (!text || maxTokens <= 0) {
    return { text: text ?? '', truncated: false };
  }
  if (safeEstimateText(text).tokens <= maxTokens) {
    return { text, truncated: false };
  }

  const markerTokens = safeEstimateText(TRUNCATION_MARKER).tokens;
  if (maxTokens <= markerTokens) {
    return { text: '', truncated: true };
  }

  const capacity = maxTokens - markerTokens;
  const blocks = text.split(/\n{2,}/);
  const kept: string[] = [];
  let used = 0;
  let truncated = false;

  for (const block of blocks) {
    const tokens = safeEstimateText(block).tokens;
    if (used + tokens <= capacity) {
      kept.push(block);
      used += tokens;
      continue;
    }

    if (isMarkdownTableBlock(block)) {
      // 整表放不下 → 整表省略，不切半张
      truncated = true;
      break;
    }

    const remaining = capacity - used;
    if (remaining > 0) {
      const partial = truncateTextToTokenBudget(block, remaining);
      if (partial.text) kept.push(partial.text);
    }
    truncated = true;
    break;
  }

  const body = kept.join('\n\n');
  const truncatedText =
    truncated && !body.endsWith(TRUNCATION_MARKER)
      ? `${body}${TRUNCATION_MARKER}`
      : body;
  return { text: truncatedText, truncated };
}

/** Markdown 表格块：多数非空行以 `|` 开头。 */
function isMarkdownTableBlock(block: string): boolean {
  const lines = block
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  const tableRows = lines.filter((line) => line.startsWith('|')).length;
  return tableRows >= Math.max(1, Math.ceil(lines.length * 0.6));
}

/** 截断历史中单条超长工具结果；保留 ToolMessage 身份与 tool_call_id。 */
export function truncateLongToolResults(
  messages: any[],
  maxTokensPerResult: number,
): { messages: any[]; truncatedCount: number; freedTokens: number } {
  if (!maxTokensPerResult || maxTokensPerResult <= 0) {
    return { messages, truncatedCount: 0, freedTokens: 0 };
  }
  let truncatedCount = 0;
  let freedTokens = 0;
  const next = (messages ?? []).map((message) => {
    if (!isToolMessage(message)) return message;
    const estimate = safeEstimateTokens(message);
    if (estimate.tokens <= maxTokensPerResult) return message;
    const content =
      typeof message.content === 'string'
        ? message.content
        : String(message.content ?? '');
    const truncated = truncateTextToTokenBudget(content, maxTokensPerResult);
    if (!truncated.truncated) return message;
    const after = safeEstimateTokens({ ...message, content: truncated.text });
    truncatedCount += 1;
    freedTokens += Math.max(0, estimate.tokens - after.tokens);
    return cloneMessageWithContent(message, truncated.text);
  });
  return { messages: next, truncatedCount, freedTokens };
}

/**
 * 上报分段指标并打一条结构化日志。日志只含计数/枚举/耗时，
 * 不记录消息正文、用户输入或业务字段。
 */
export function reportContextBudget(
  report: ContextBudgetReport,
  logger?: Logger,
): void {
  for (const [segment, tokens] of Object.entries(report.segments)) {
    if (tokens > 0) {
      incCounter(
        'ai_context_tokens_total',
        { segment, path: report.path },
        tokens,
      );
    }
  }

  if (report.trimmedGroups > 0 || report.trimmedSegments > 0) {
    incCounter('ai_context_trim_total', {
      reason: 'budget',
      path: report.path,
    });
    incCounter(
      'ai_context_trimmed_groups_total',
      {},
      report.trimmedGroups,
    );
    incCounter(
      'ai_context_trimmed_tokens_total',
      {},
      report.trimmedTokens,
    );
  }

  if (report.fallbackUsed) {
    incCounter('ai_context_estimate_fallback_total', { path: report.path });
  }
  if (report.exceeded) {
    incCounter('ai_context_budget_exceeded_total', { path: report.path });
  }

  const plan =
    report.planTokenBudget !== undefined ||
    report.planTokensUsed !== undefined
      ? {
          planTokenBudget: report.planTokenBudget,
          planTokensUsed: report.planTokensUsed,
          planRequiredFactCount: report.planRequiredFactCount,
          planSupportingFactCount: report.planSupportingFactCount,
          planRequiredOverflow: report.planRequiredOverflow,
          planOverflowBatches: report.planOverflowBatches,
        }
      : undefined;
  const log = {
    event: 'context.budget',
    path: report.path,
    segments: report.segments,
    estimatedInputTokens: report.estimatedInputTokens,
    inputTokenBudget: report.inputTokenBudget,
    trimmedGroups: report.trimmedGroups,
    trimmedSegments: report.trimmedSegments,
    trimmedTokens: report.trimmedTokens,
    fallbackUsed: report.fallbackUsed,
    exceeded: report.exceeded,
    ...(plan ? { plan } : {}),
  };
  const line = JSON.stringify(log);
  if (report.exceeded) {
    logger?.warn?.(line);
  } else {
    logger?.log?.(line);
  }
}

function emptySegments(): Record<ContextSegment, number> {
  return {
    system: 0,
    tools: 0,
    task: 0,
    action: 0,
    memory: 0,
    summary: 0,
    history: 0,
    turn: 0,
  };
}

function injectionBudget(
  kind: InjectionKind,
  profile: ContextBudgetProfile,
): number | null {
  if (kind === 'memory') return profile.segmentBudgets.memory;
  if (kind === 'summary') return profile.segmentBudgets.summary;
  return null;
}

function textSegmentBudget(
  kind: TextSegmentInput['kind'],
  profile: ContextBudgetProfile,
): number | null {
  if (kind === 'memory') return profile.segmentBudgets.memory;
  if (kind === 'summary') return profile.segmentBudgets.summary;
  if (kind === 'history') return profile.segmentBudgets.history;
  if (kind === 'turn') return profile.segmentBudgets.turn;
  return null;
}

function findBoundary(text: string): number {
  const boundaries = ['。', '！', '？', '\n', '；', ';', '.', '!', '?'];
  let best = -1;
  for (const boundary of boundaries) {
    const index = text.lastIndexOf(boundary);
    if (index > best) best = index;
  }
  return best;
}

function isToolMessage(message: any): boolean {
  return message?.type === 'tool' || message?._getType?.() === 'tool';
}

function cloneMessageWithContent(message: any, content: string): any {
  try {
    const clone = Object.create(Object.getPrototypeOf(message));
    return Object.assign(clone, message, { content });
  } catch {
    return { ...message, content };
  }
}

function safeJson(value: any): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}
