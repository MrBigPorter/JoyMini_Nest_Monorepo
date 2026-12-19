/**
 * AI 链路 span 采集的共享工具。
 *
 * 生产 SSE 链路（event stream）和评测链路（callback handler）拿到的对象形状不同：
 * - event stream 给的是 BaseMessage / AIMessage 实例和工具输出原文；
 * - callback handler 给的是 BaseMessage[][]、LLMResult 与工具序列化字符串。
 * 两边都在这里归一成「脱敏 + 截断后的快照」，保证落库的 span 结构化且不泄露 PII。
 */
import { redactPiiText } from '@api/common/utils/pii-redaction';
import { readLlmUsage } from '@api/common/ai/usage-collector';

export const TRACE_MESSAGE_MAX_CHARS = 2000;
export const TRACE_TOOL_ARGS_MAX_CHARS = 300;
export const TRACE_TOOL_OUTPUT_MAX_CHARS = 2000;
const TRACE_ERROR_MAX_CHARS = 500;
const TRACE_MAX_MESSAGES = 30;

export interface TraceToolCallSnapshot {
  name: string;
  argsSummary: string | null;
}

export interface TraceMessageSnapshot {
  role: string;
  content: string;
  name?: string;
  toolCallId?: string;
  toolCalls?: TraceToolCallSnapshot[];
}

export interface LlmSpanSummary {
  name: string;
  status: 'OK' | 'ERROR';
  model: string | null;
  node: string | null;
  /** 脱敏截断后的输入消息（system / user / assistant / tool）。 */
  messages: TraceMessageSnapshot[];
  /** 脱敏截断后的输出正文；工具调用轮次可能为空。 */
  content: string | null;
  toolCalls?: TraceToolCallSnapshot[];
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  error?: string | null;
  /** 属性抽取是旁路调用，token 不进用户流，但 trace 仍保留上下文。 */
  attributeExtraction?: boolean;
  startedAt: number;
  durationMs: number;
}

export interface ToolSpanSummary {
  name: string;
  status: 'OK' | 'ERROR';
  durationMs: number;
  /** 已脱敏、截断的参数摘要；绝不含完整手机号/邮箱/证件号。 */
  argsSummary: string | null;
  /** 已脱敏、截断的工具返回 payload。 */
  outputSummary?: string | null;
  /** 工具抛错时的脱敏错误文本。 */
  error?: string | null;
  node?: string | null;
  startedAt: number;
}

export function truncateRedacted(
  value: unknown,
  maxChars: number,
): string | null {
  if (value === undefined || value === null) return null;
  const raw = typeof value === 'string' ? value : stringifySafe(value);
  if (!raw) return null;
  const safe = redactPiiText(raw);
  if (!safe) return null;
  return safe.length > maxChars ? `${safe.slice(0, maxChars)}…` : safe;
}

function stringifySafe(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value instanceof Error) {
    return value.message || value.name || 'Error';
  }
  try {
    const seen = new WeakSet<object>();
    return JSON.stringify(value, (_key, val) => {
      if (val && typeof val === 'object') {
        if (seen.has(val)) return '[Circular]';
        seen.add(val);
      }
      if (typeof val === 'bigint') return val.toString();
      if (typeof val === 'function') return undefined;
      return val;
    });
  } catch {
    try {
      return String(value);
    } catch {
      return null;
    }
  }
}

/** 序列化工具参数并脱敏；循环引用等异常降级为 null。 */
export function summarizeToolArgs(input: unknown): string | null {
  if (input === undefined || input === null) return null;
  // 工具参数常是 JSON 字符串，直接透传避免二次转义。
  const raw =
    typeof input === 'string' ? input : (stringifySafe(input) ?? null);
  if (!raw) return null;
  const safe = redactPiiText(raw);
  if (!safe) return null;
  return safe.length > TRACE_TOOL_ARGS_MAX_CHARS
    ? `${safe.slice(0, TRACE_TOOL_ARGS_MAX_CHARS)}…`
    : safe;
}

/** 工具返回 payload 的脱敏截断摘要。 */
export function summarizeToolOutput(output: unknown): string | null {
  if (output === undefined || output === null) return null;
  return truncateRedacted(output, TRACE_TOOL_OUTPUT_MAX_CHARS);
}

/** 错误文本的脱敏截断摘要。 */
export function summarizeTraceError(error: unknown): string | null {
  return truncateRedacted(error, TRACE_ERROR_MAX_CHARS);
}

/** 从各种消息/内容结构里抽取纯文本（不脱敏，由调用方统一处理）。 */
function extractContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content === null || content === undefined) return '';
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const obj = part as Record<string, unknown>;
          if (typeof obj.text === 'string') return obj.text;
          if (typeof obj.content === 'string') return obj.content;
          return stringifySafe(part) ?? '';
        }
        return String(part);
      })
      .filter((part) => part !== '')
      .join('\n');
  }
  if (typeof content === 'object') {
    const obj = content as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
    return stringifySafe(content) ?? '';
  }
  return String(content);
}

function normalizeRole(message: Record<string, unknown>): string {
  let raw: unknown =
    typeof message._getType === 'function'
      ? (message._getType as () => unknown)()
      : (message.type ?? message.role ?? message.roleType);
  const lowered = typeof raw === 'string' ? raw.toLowerCase() : '';
  switch (lowered) {
    case 'human':
    case 'user':
      return 'user';
    case 'ai':
    case 'assistant':
      return 'assistant';
    case 'system':
      return 'system';
    case 'tool':
    case 'function':
      return 'tool';
    default:
      return lowered || 'unknown';
  }
}

function extractToolCalls(
  message: Record<string, unknown>,
): TraceToolCallSnapshot[] {
  const calls: TraceToolCallSnapshot[] = [];
  const push = (rawName: unknown, rawArgs: unknown) => {
    const name = typeof rawName === 'string' ? rawName : 'unknown';
    calls.push({ name, argsSummary: summarizeToolArgs(rawArgs) });
  };

  const direct = message.tool_calls;
  if (Array.isArray(direct)) {
    for (const item of direct) {
      if (!item || typeof item !== 'object') continue;
      const call = item as Record<string, unknown>;
      const fn = call.function as Record<string, unknown> | undefined;
      push(
        call.name ?? fn?.name,
        call.args ?? fn?.arguments ?? call.input ?? call.arguments,
      );
    }
  }

  const additional = message.additional_kwargs as
    | Record<string, unknown>
    | undefined;
  const rawCalls = additional?.tool_calls;
  if (Array.isArray(rawCalls)) {
    for (const item of rawCalls) {
      if (!item || typeof item !== 'object') continue;
      const call = item as Record<string, unknown>;
      const fn = call.function as Record<string, unknown> | undefined;
      push(fn?.name ?? call.name, fn?.arguments ?? call.args);
    }
  }
  return calls;
}

/** 把 BaseMessage / 序列化消息对象归一成脱敏快照。 */
export function summarizeMessage(input: unknown): TraceMessageSnapshot | null {
  if (input === undefined || input === null) return null;
  if (typeof input === 'string') {
    const content = truncateRedacted(input, TRACE_MESSAGE_MAX_CHARS);
    return { role: 'unknown', content: content ?? '' };
  }
  if (typeof input !== 'object') {
    return { role: 'unknown', content: String(input) };
  }
  const message = input as Record<string, unknown>;
  const contentText = extractContentText(message.content ?? message.text);
  const content = truncateRedacted(contentText, TRACE_MESSAGE_MAX_CHARS);
  const snapshot: TraceMessageSnapshot = {
    role: normalizeRole(message),
    content: content ?? '',
  };
  if (typeof message.name === 'string' && message.name) {
    snapshot.name = message.name;
  }
  if (typeof message.tool_call_id === 'string' && message.tool_call_id) {
    snapshot.toolCallId = message.tool_call_id;
  }
  const toolCalls = extractToolCalls(message);
  if (toolCalls.length > 0) snapshot.toolCalls = toolCalls;
  return snapshot;
}

/** 归一化消息数组；限制条数避免极端上下文把 span 撑爆。 */
export function summarizeMessages(messages: unknown): TraceMessageSnapshot[] {
  const list = Array.isArray(messages) ? messages : [messages];
  const normalized = list
    .map((item) => summarizeMessage(item))
    .filter((item): item is TraceMessageSnapshot => item !== null);
  if (normalized.length <= TRACE_MAX_MESSAGES) return normalized;
  const head = normalized.slice(0, 2);
  const tail = normalized.slice(normalized.length - (TRACE_MAX_MESSAGES - 2));
  return [...head, ...tail];
}

export interface SummarizedLlmOutput {
  content: string | null;
  toolCalls: TraceToolCallSnapshot[];
}

/** 从 AIMessage / LLMResult / 文本里抽输出正文与工具调用。 */
export function summarizeLlmOutput(output: unknown): SummarizedLlmOutput {
  let candidate: unknown = output;
  if (output && typeof output === 'object') {
    const obj = output as Record<string, unknown>;
    const generations = obj.generations as
      | Array<Array<Record<string, unknown>>>
      | undefined;
    if (Array.isArray(generations)) {
      const generation = generations[0]?.[0];
      if (generation) {
        if (generation.message !== undefined) {
          candidate = generation.message;
        } else if (typeof generation.text === 'string') {
          candidate = generation.text;
        }
      }
    }
  }
  if (candidate === null || candidate === undefined) {
    return { content: null, toolCalls: [] };
  }
  if (typeof candidate === 'string') {
    return {
      content: truncateRedacted(candidate, TRACE_MESSAGE_MAX_CHARS),
      toolCalls: [],
    };
  }
  if (typeof candidate === 'object') {
    const msg = candidate as Record<string, unknown>;
    const text = extractContentText(msg.content ?? msg.text);
    return {
      content: truncateRedacted(text, TRACE_MESSAGE_MAX_CHARS),
      toolCalls: extractToolCalls(msg),
    };
  }
  return { content: null, toolCalls: [] };
}

export interface LlmTokenSummary {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/** 读取 usage：兼容 LLMResult 与直接 AIMessage（streamEvents 的 output）。 */
export function readLlmTokens(output: unknown): LlmTokenSummary | null {
  const fromResult = readLlmUsage(output);
  if (fromResult) return fromResult;
  if (output && typeof output === 'object') {
    const usage = (output as Record<string, unknown>).usage_metadata as
      | Record<string, unknown>
      | undefined;
    if (usage && typeof usage === 'object') {
      const promptTokens =
        typeof usage.input_tokens === 'number' ? usage.input_tokens : 0;
      const completionTokens =
        typeof usage.output_tokens === 'number' ? usage.output_tokens : 0;
      if (
        typeof usage.input_tokens === 'number' ||
        typeof usage.output_tokens === 'number'
      ) {
        return {
          promptTokens,
          completionTokens,
          totalTokens:
            typeof usage.total_tokens === 'number'
              ? usage.total_tokens
              : promptTokens + completionTokens,
        };
      }
    }
  }
  return null;
}

/** 从模型对象/元数据里猜模型名，供 span 展示；只做展示用。 */
export function resolveModelName(
  metadata?: Record<string, unknown> | null,
  fallback?: unknown,
): string | null {
  if (metadata && typeof metadata.ls_model_name === 'string') {
    return metadata.ls_model_name;
  }
  if (typeof fallback === 'string' && fallback) return fallback;
  return null;
}

interface PendingToolCall {
  name: string;
  argsSummary: string | null;
  node: string | null;
  startedAt: number;
}

interface PendingLlmCall {
  name: string;
  model: string | null;
  node: string | null;
  messages: TraceMessageSnapshot[];
  attributeExtraction: boolean;
  startedAt: number;
}

/**
 * LangChain callback 采集器：给不走 SSE 事件流的链路（评测 LIVE / testChat）
 * 收集每次 LLM 调用的输入上下文与输出、每次工具调用的参数与返回。
 *
 * 必须有自有 name，否则 LangChain ensureHandler 会丢掉原型方法（同 LlmUsageCollector）。
 */
export class AiTraceCollector {
  readonly name = 'ai-trace-collector';
  private readonly llmCalls = new Map<string, PendingLlmCall>();
  private readonly toolCalls = new Map<string, PendingToolCall>();
  private readonly completedLlm: LlmSpanSummary[] = [];
  private readonly completedTools: ToolSpanSummary[] = [];

  handleChatModelStart(
    llm: unknown,
    messages: unknown[][],
    runId: string,
    _parentRunId?: string,
    _extraParams?: Record<string, unknown>,
    tags?: string[],
    metadata?: Record<string, unknown>,
    runName?: string,
  ): void {
    try {
      const llmObj =
        llm && typeof llm === 'object' ? (llm as Record<string, unknown>) : {};
      const model = resolveModelName(
        metadata,
        llmObj.ls_model_name ??
          llmObj.model ??
          llmObj.model_name ??
          llmObj.modelName,
      );
      const node =
        typeof metadata?.langgraph_node === 'string'
          ? metadata.langgraph_node
          : typeof metadata?.node === 'string'
            ? metadata.node
            : null;
      const group = Array.isArray(messages) ? (messages[0] ?? []) : messages;
      this.llmCalls.set(runId, {
        name:
          runName ||
          (typeof llmObj.name === 'string' && llmObj.name) ||
          'llm-call',
        model,
        node,
        messages: summarizeMessages(group),
        attributeExtraction: Array.isArray(tags)
          ? tags.includes('attribute-extraction')
          : false,
        startedAt: Date.now(),
      });
    } catch {
      // 采集失败不能打断模型链
    }
  }

  handleLLMEnd(output: unknown, runId: string): void {
    try {
      const pending = this.llmCalls.get(runId);
      this.llmCalls.delete(runId);
      const startedAt = pending?.startedAt ?? Date.now();
      const { content, toolCalls } = summarizeLlmOutput(output);
      const tokens = readLlmTokens(output);
      const span: LlmSpanSummary = {
        name: pending?.name ?? 'llm-call',
        status: 'OK',
        model: pending?.model ?? null,
        node: pending?.node ?? null,
        messages: pending?.messages ?? [],
        content,
        startedAt,
        durationMs: Date.now() - startedAt,
      };
      if (toolCalls.length > 0) span.toolCalls = toolCalls;
      if (tokens) {
        span.promptTokens = tokens.promptTokens;
        span.completionTokens = tokens.completionTokens;
        span.totalTokens = tokens.totalTokens;
      }
      if (pending?.attributeExtraction) span.attributeExtraction = true;
      this.completedLlm.push(span);
    } catch {
      // ignore
    }
  }

  handleLLMError(error: unknown, runId: string): void {
    try {
      const pending = this.llmCalls.get(runId);
      this.llmCalls.delete(runId);
      const startedAt = pending?.startedAt ?? Date.now();
      this.completedLlm.push({
        name: pending?.name ?? 'llm-call',
        status: 'ERROR',
        model: pending?.model ?? null,
        node: pending?.node ?? null,
        messages: pending?.messages ?? [],
        content: null,
        error: summarizeTraceError(error) ?? 'LLM error',
        attributeExtraction: pending?.attributeExtraction || undefined,
        startedAt,
        durationMs: Date.now() - startedAt,
      });
    } catch {
      // ignore
    }
  }

  handleToolStart(
    tool: unknown,
    input: unknown,
    runId: string,
    _parentRunId?: string,
    _tags?: string[],
    metadata?: Record<string, unknown>,
    runName?: string,
  ): void {
    try {
      const toolObj =
        tool && typeof tool === 'object'
          ? (tool as Record<string, unknown>)
          : null;
      const name =
        typeof tool === 'string'
          ? tool
          : (typeof toolObj?.name === 'string' && toolObj.name) ||
            runName ||
            'tool';
      const node =
        typeof metadata?.langgraph_node === 'string'
          ? metadata.langgraph_node
          : null;
      this.toolCalls.set(runId, {
        name,
        argsSummary: summarizeToolArgs(input),
        node,
        startedAt: Date.now(),
      });
    } catch {
      // ignore
    }
  }

  handleToolEnd(output: unknown, runId: string): void {
    try {
      const pending = this.toolCalls.get(runId);
      this.toolCalls.delete(runId);
      const startedAt = pending?.startedAt ?? Date.now();
      this.completedTools.push({
        name: pending?.name ?? 'tool',
        status: toolOutputStatus(output),
        durationMs: Date.now() - startedAt,
        argsSummary: pending?.argsSummary ?? null,
        outputSummary: summarizeToolOutput(output),
        node: pending?.node ?? null,
        startedAt,
      });
    } catch {
      // ignore
    }
  }

  handleToolError(error: unknown, runId: string): void {
    try {
      const pending = this.toolCalls.get(runId);
      this.toolCalls.delete(runId);
      const startedAt = pending?.startedAt ?? Date.now();
      this.completedTools.push({
        name: pending?.name ?? 'tool',
        status: 'ERROR',
        durationMs: Date.now() - startedAt,
        argsSummary: pending?.argsSummary ?? null,
        outputSummary: null,
        error: summarizeTraceError(error) ?? 'Tool error',
        node: pending?.node ?? null,
        startedAt,
      });
    } catch {
      // ignore
    }
  }

  llmSpans(): LlmSpanSummary[] {
    return [...this.completedLlm];
  }

  toolSpans(): ToolSpanSummary[] {
    return [...this.completedTools];
  }

  tokenTotals(): {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  } {
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;
    for (const span of this.completedLlm) {
      promptTokens += span.promptTokens ?? 0;
      completionTokens += span.completionTokens ?? 0;
      totalTokens += span.totalTokens ?? 0;
    }
    return { promptTokens, completionTokens, totalTokens };
  }
}

/** 工具输出是否表示失败：兼容 ToolResult JSON 字符串、Error: 文本与对象。 */
export function toolOutputStatus(output: unknown): 'OK' | 'ERROR' {
  if (typeof output === 'string') {
    if (output.startsWith('Error:') || /"ok"\s*:\s*false/.test(output)) {
      return 'ERROR';
    }
    return 'OK';
  }
  if (output && typeof output === 'object') {
    if ((output as any).ok === false) return 'ERROR';
    if (output instanceof Error) return 'ERROR';
    const content = (output as any).content;
    if (typeof content === 'string') return toolOutputStatus(content);
  }
  return 'OK';
}
