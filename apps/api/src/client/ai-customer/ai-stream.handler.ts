import { HumanMessage } from '@langchain/core/messages';
import { Logger } from '@nestjs/common';
import { SocketEvents } from '@lucky/shared';
import { EventsGateway } from '@api/common/events/events.gateway';
import { ToolRegistryService } from '@api/client/ai-customer/graph/tools/tool-registry.service';
import { emitStage } from '@api/common/logger/structured-logger';
import { runWithContext } from '@api/common/logger/trace-context';
import { incCounter } from '@api/common/metrics/metrics';
import type { ActionContext } from '@api/client/ai-customer/action-context';
import { ATTRIBUTE_EXTRACT_TAG } from '@api/client/ai-customer/graph/utils/session-attribute-extractor';
import {
  type LlmSpanSummary,
  type ToolSpanSummary,
  resolveModelName,
  summarizeLlmOutput,
  summarizeMessages,
  summarizeToolArgs,
  summarizeToolOutput,
  summarizeTraceError,
  toolOutputStatus,
} from './ai-trace-capture';

export type { LlmSpanSummary, ToolSpanSummary };

const logger = new Logger('AiStreamHandler');

export interface StreamHandlerCallbacks {
  onToken: (token: string) => void;
  onStep: (step: string, data?: any) => void;
}

/** 一次对话的总 token 用量，回传给 chat.done 记 tokenTotal */
export interface StreamUsageSummary {
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  /** 本轮工具调用摘要，供 recordReplyTrace 写成 type=tool 的 span */
  toolSpans?: ToolSpanSummary[];
  /** 本轮每次 LLM 调用的输入/输出摘要，供 recordReplyTrace 写成 type=llm 的 span */
  llmSpans?: LlmSpanSummary[];
}

/**
 * 执行 LangGraph 事件流，逐事件推给前端
 * 独立抽出，避免事件处理逻辑混在主流程里
 *
 * ── 身份边界（重要）──
 * 进入 Agent 运行时前，把当前登录用户写进 AsyncLocalStorage。
 * 工具是启动时注册的全局单例，只能通过请求上下文知道"这次属于谁"；
 * 不能从模型参数拿 userId，也不能在启动时绑定固定用户。
 */
export async function handleEventStream(
  compiledGraph: any,
  threadId: string,
  message: string,
  userId: string,
  conversationId: string | undefined,
  entryPoint: string | undefined,
  metadata: Record<string, any> | undefined,
  registry: ToolRegistryService,
  eventsGateway: EventsGateway,
  callbacks: StreamHandlerCallbacks,
  /**
   * 会话成员 userId 列表，由调用方每轮查一次后传进来。
   * 用途：给 `user_X` 私有房间兜底推送（客户端重连不重放 join_chat 时仍能收到，见 #87 N-9）。
   * 不在这里查库，是因为这里每收到一个 token 都会调用，查库会把 DB 打爆。
   */
  memberUserIds: string[] = [],
  /**
   * 显式取消信号（可选）。作为 RunnableConfig.signal 传给 LangGraph：
   * Pregel 会把它并入每个节点的 config，底层 ChatOpenAI 再把它交给
   * OpenAI SDK 的 request options（见 @langchain/openai completions.js）。
   * 即使 provider 不响应，下面的循环也会在每次迭代检查并停止消费事件。
   *
   * 当前 Socket 生产链路尚未接入。注意：客户端断线不等于应取消——
   * AI 回复会落库并通过用户私有房间补推，继续生成可能是正确的。
   */
  signal?: AbortSignal,
  /**
   * 本轮注入的用户长期记忆（已格式化为 system 文本）。
   * 只作为数据传入，不写入 messages，避免污染对话与放大隐私数据。
   */
  userMemory = '',
  /**
   * 本轮从 DB 读取的最近一次写操作状态。只作为数据传入，不写进 messages。
   */
  actionContext: ActionContext | null = null,
  /**
   * 本轮滚动摘要（已格式化为 data-only 文本）。
   * 只作为独立 system 上下文注入，不写入 messages。
   */
  rollingSummary = '',
): Promise<StreamUsageSummary> {
  return runWithContext({ userId }, async () => {
    const config: Record<string, any> = {
      version: 'v2',
      configurable: { thread_id: threadId },
    };
    // 只有真的有 signal 时才放进 config，保持老调用方行为不变
    if (signal) config.signal = signal;

    const eventStream = await compiledGraph.streamEvents(
      {
        messages: [new HumanMessage(message)],
        userId,
        conversationId: conversationId ?? '',
        debug: false,
        entryPoint: entryPoint ?? '',
        entryMetadata: metadata ?? {},
        userMemory,
        actionContext,
        rollingSummary,
      },
      config,
    );

    // 用 run_id 记"开始时间"，等待对应的 end 事件到达后再相减得出耗时。
    // 比在每层手动传计时器干净：LangGraph 的 start/end 事件天然成对。
    const modelStartedAt = new Map<string, number>();
    const llmPending = new Map<
      string,
      {
        name: string;
        model: string | null;
        node: string | null;
        messages: LlmSpanSummary['messages'];
        attributeExtraction: boolean;
        startedAt: number;
      }
    >();
    const toolStartedAt = new Map<string, number>();
    const toolArgsSummary = new Map<string, string | null>();
    const toolSpans: ToolSpanSummary[] = [];
    const llmSpans: LlmSpanSummary[] = [];
    let totalTokens = 0;
    let promptTokensTotal = 0;
    let completionTokensTotal = 0;

    for await (const event of eventStream) {
      // 兜底：provider/图没响应 signal 时，至少不再消费事件、不再推 token
      if (signal?.aborted) {
        logger.log(
          `[stream] abort observed in handler loop, stop consuming events (thread=${threadId})`,
        );
        break;
      }
      const { event: eventName, data, name, metadata: meta, run_id, tags } =
        event;
      const node = meta?.langgraph_node as string | undefined;

      if (eventName === 'on_chat_model_stream') {
        // LLM 逐 token 输出 → 打字机效果
        if (node === 'intentGateway' || node === 'intentRouter') continue;
        // 属性抽取是旁路调用：token 只在内部解析，不能进用户可见流。
        // 只过滤 stream 事件；end 事件仍要放行，否则 usage 记账会漏。
        if (Array.isArray(tags) && tags.includes(ATTRIBUTE_EXTRACT_TAG)) {
          continue;
        }
        const chunk = data?.chunk;
        if (chunk?.content) {
          callbacks.onToken(chunk.content);
          if (conversationId) {
            eventsGateway.dispatchToConversation(
              conversationId,
              memberUserIds,
              SocketEvents.AI_TOKEN,
              { content: chunk.content },
            );
          }
        }
      } else if (eventName === 'on_chat_model_start') {
        const startedAt = Date.now();
        modelStartedAt.set(run_id, startedAt);
        const rawInput = (data as any)?.input;
        const rawMessages =
          rawInput && typeof rawInput === 'object' && 'messages' in rawInput
            ? rawInput.messages
            : rawInput;
        const model = resolveModelName(
          meta,
          rawInput && typeof rawInput === 'object'
            ? (rawInput as any).model
            : undefined,
        );
        llmPending.set(run_id, {
          name: name || 'llm-call',
          model,
          node: node ?? null,
          messages: summarizeMessages(rawMessages),
          attributeExtraction:
            Array.isArray(tags) && tags.includes(ATTRIBUTE_EXTRACT_TAG),
          startedAt,
        });
      } else if (eventName === 'on_chat_model_end') {
        // usage 来自 provider 的最后一条 chunk（依赖 streamUsage: true）
        const usage = (data?.output as any)?.usage_metadata;
        const promptTokens = usage?.input_tokens ?? 0;
        const completionTokens = usage?.output_tokens ?? 0;
        const eventTokens =
          usage?.total_tokens ?? promptTokens + completionTokens;
        totalTokens += eventTokens;
        promptTokensTotal += promptTokens;
        completionTokensTotal += completionTokens;

        incCounter('ai_llm_tokens_total', { type: 'prompt' }, promptTokens);
        incCounter(
          'ai_llm_tokens_total',
          { type: 'completion' },
          completionTokens,
        );
        incCounter('ai_llm_tokens_total', { type: 'total' }, eventTokens);

        const startAt = modelStartedAt.get(run_id);
        modelStartedAt.delete(run_id);
        const pending = llmPending.get(run_id);
        llmPending.delete(run_id);
        const model =
          pending?.model ??
          resolveModelName(
            meta,
            (data?.output as any)?.response_metadata?.model_name,
          );

        emitStage('llm.usage', {
          model: model ?? undefined,
          node: node ?? 'unknown',
          promptTokens,
          completionTokens,
          totalTokens: eventTokens,
          // provider 没带 usage（如本地 Ollama）时显式标注，便于区分"0"和"没数据"
          usageSource: usage ? 'provider' : 'unavailable',
          latencyMs: startAt ? Date.now() - startAt : undefined,
        });

        // LLM 输入上下文与输出一起落 span：排障/评测要能回看这次调用到底喂了什么。
        const output = summarizeLlmOutput(data?.output);
        const startedAt = pending?.startedAt ?? startAt ?? Date.now();
        const rawEndInput =
          pending === undefined
            ? (data as any)?.input
            : undefined;
        const fallbackMessages =
          pending === undefined
            ? summarizeMessages(
                rawEndInput &&
                  typeof rawEndInput === 'object' &&
                  'messages' in rawEndInput
                  ? rawEndInput.messages
                  : rawEndInput,
              )
            : [];
        const llmSpan: LlmSpanSummary = {
          name: pending?.name ?? (name || 'llm-call'),
          status: 'OK',
          model,
          node: pending?.node ?? node ?? null,
          messages: pending?.messages ?? fallbackMessages,
          content: output.content,
          startedAt,
          durationMs: Date.now() - startedAt,
        };
        if (output.toolCalls.length > 0) {
          llmSpan.toolCalls = output.toolCalls;
        }
        if (usage) {
          llmSpan.promptTokens = promptTokens;
          llmSpan.completionTokens = completionTokens;
          llmSpan.totalTokens = eventTokens;
        }
        if (pending?.attributeExtraction) {
          llmSpan.attributeExtraction = true;
        }
        llmSpans.push(llmSpan);
      } else if (eventName === 'on_tool_start') {
        // Agent 开始调工具
        toolStartedAt.set(run_id, Date.now());
        toolArgsSummary.set(run_id, summarizeToolArgs(data?.input));
        incCounter('ai_tool_calls_total', { tool: name });
        emitStage('tool.start', { tool: name, node });
        const displayName = registry.getDisplayName(name) ?? name;
        callbacks.onStep('tool_start', { tool: displayName });
        if (conversationId) {
          eventsGateway.dispatchToConversation(
            conversationId,
            memberUserIds,
            SocketEvents.AI_STEP,
            {
              step: 'tool_start',
              tool: displayName,
            },
          );
        }
      } else if (eventName === 'on_tool_end') {
        // Agent 调完工具
        const startAt = toolStartedAt.get(run_id);
        toolStartedAt.delete(run_id);
        const startedAt = startAt ?? Date.now();
        const durationMs = startAt ? Date.now() - startAt : 0;
        toolSpans.push({
          name,
          status: toolOutputStatus(data?.output),
          durationMs,
          argsSummary: toolArgsSummary.get(run_id) ?? null,
          outputSummary: summarizeToolOutput(data?.output),
          node: node ?? null,
          startedAt,
        });
        toolArgsSummary.delete(run_id);
        emitStage('tool.end', {
          tool: name,
          node,
          durationMs: startAt ? durationMs : undefined,
        });
        callbacks.onStep('tool_end', { tool: name });
        if (conversationId) {
          eventsGateway.dispatchToConversation(
            conversationId,
            memberUserIds,
            SocketEvents.AI_STEP,
            { step: 'tool_end', tool: name },
          );
        }
      } else if (eventName === 'on_tool_error') {
        // 工具抛错走单独事件；也必须落一条 ERROR span，否则时间线缺环。
        const startAt = toolStartedAt.get(run_id);
        toolStartedAt.delete(run_id);
        const startedAt = startAt ?? Date.now();
        const durationMs = startAt ? Date.now() - startAt : 0;
        toolSpans.push({
          name,
          status: 'ERROR',
          durationMs,
          argsSummary: toolArgsSummary.get(run_id) ?? null,
          outputSummary: null,
          error: summarizeTraceError((data as any)?.error) ?? 'Tool error',
          node: node ?? null,
          startedAt,
        });
        toolArgsSummary.delete(run_id);
        emitStage('tool.end', {
          tool: name,
          node,
          durationMs: startAt ? durationMs : undefined,
        });
        callbacks.onStep('tool_end', { tool: name });
        if (conversationId) {
          eventsGateway.dispatchToConversation(
            conversationId,
            memberUserIds,
            SocketEvents.AI_STEP,
            { step: 'tool_end', tool: name },
          );
        }
      }
    }

    return {
      totalTokens,
      promptTokens: promptTokensTotal,
      completionTokens: completionTokensTotal,
      toolSpans,
      llmSpans,
    };
  });
}
