/**
 * agent-factory.ts — 标准 Agent 执行工厂
 *
 * ── 是什么？ ──
 * 封装 orchestrator 流水线中"标准 Agent"的执行逻辑，消除每次循环中的重复代码。
 * 标准 Agent 的 5 步流程：
 *   ① 工具获取（getToolsByTag）
 *   ② 系统提示词构建（buildAgentPrompt）
 *   ③ 上下文预算裁剪（assembleAgentContext + buildInitialMessages）
 *   ④ Agent 循环执行（runAgentLoop）
 *   ⑤ 结果构建（buildAgentResult）
 *
 * ── 为什么不在 graph 节点层用？ ──
 * 参见 orchestrator.node.ts 的注释：
 * 所有 Agent 在 orchestrator 的 for-loop 中顺序执行，不是独立的 StateGraph 节点。
 * 所以工厂不是图节点工厂（像旧架构的 createOrderAgentNode），
 * 而是"一次 Agent 执行"的封装。
 *
 * ── 使用方法 ──
 * import { runStandardAgent } from './agent-factory';
 *
 * const result = await runStandardAgent({
 *   promptConfig: entry.promptConfig,
 *   tag: entry.tag,
 *   agentName: entry.label,
 *   userId: state.userId,
 *   messages: state.messages,
 *   llmConfig,
 *   registry,
 *   logger,
 * });
 *
 * ── 与 agent-tags.ts 的关系 ──
 * agent-tags.ts 定义"哪些 Agent 存在"（静态配置），
 * 此工厂定义"Agent 如何执行"（运行时逻辑）。
 */

import { BaseMessage, SystemMessage } from '@langchain/core/messages';
import { Logger } from '@nestjs/common';
import { DynamicStructuredTool } from '@langchain/core/tools';
import { AgentPromptConfig } from '@api/client/ai-customer/graph/agents/prompt-builder';
import { replyLanguageInstruction } from '@api/common/utils/language';
import { buildAgentPrompt } from '@api/client/ai-customer/graph/agents/prompt-builder';
import {
  buildInitialMessages,
  createAgentLLM,
  buildAgentResult,
} from '@api/client/ai-customer/graph/agents/agent-result';
import {
  runAgentLoop,
  AgentLoopResult,
  FlowDataAccumulator,
} from '@api/client/ai-customer/graph/agents/agent-runner';
import { ToolRegistryService } from '@api/client/ai-customer/graph/tools/tool-registry.service';
import { LlmProviderConfig } from '@api/client/ai-customer/graph/llm-factory';
import { CONTEXT_BUDGET_PROFILES } from '@api/client/ai-customer/graph/constants';
import { AgentNodeOutput } from '@api/client/ai-customer/graph/types/agent-types';
import { ConversationContextState } from '@api/client/ai-customer/graph/state';
import { formatContextSummary } from '@api/client/ai-customer/graph/utils/context-manager';
import {
  ContextBudgetReport,
  assembleAgentContext,
  reportContextBudget,
} from '@api/client/ai-customer/graph/utils/context-budget';
import {
  ActionContext,
  formatActionContext,
} from '@api/client/ai-customer/action-context';

// ============================================================
// Interfaces
// ============================================================

export interface RunStandardAgentOptions {
  /** 当前用户的 ID */
  userId: string;
  /** 完整对话消息列表 */
  messages: BaseMessage[];
  /** Agent 的 prompt 配置（不含 userId） */
  promptConfig: Omit<AgentPromptConfig, 'userId'>;
  /** 工具标签（对应 AGENT_BASE_MAP 的 key） */
  tag: string;
  /** Agent 名称（日志用） */
  agentName: string;
  /** LLM 配置 */
  llmConfig: LlmProviderConfig;
  /** 工具注册表 */
  registry: ToolRegistryService;
  /** Logger 实例 */
  logger: Logger;
  /** 额外工具（如 wallet 的 flow tools） */
  extraTools?: DynamicStructuredTool[];
  /**
   * 跨 Agent 共享的 flow 状态累加器。
   * 传入同一对象时，前一个 Agent 调用 updateFlowData/updateFlowStatus
   * 的结果会进入对象，orchestrator 在一个流水线结束后写回 state.flowState。
   */
  flowDataAccumulator?: FlowDataAccumulator;
  /** 对话内实体/纠正状态；会作为独立 SystemMessage 注入，不写进历史。 */
  contextState?: ConversationContextState;
  /** 当前待确认操作（用于摘要保护，不让确认信息被裁掉）。 */
  pendingConfirm?: { action?: string } | null;
  /** 服务端权威动作上下文；作为独立 SystemMessage 注入。 */
  actionContext?: ActionContext | null;
  /** 覆盖默认 token 预算（测试/特殊 Agent 用）。 */
  contextTokenBudget?: number;
  /** 用户长期记忆（已格式化，作为独立 system 消息注入）。 */
  userMemory?: string;
  /** 本轮滚动摘要（已格式化，作为独立 system 消息注入）。 */
  rollingSummary?: string;
}

export interface RunStandardAgentResult {
  /** AgentLoop 原始结果 */
  result: AgentLoopResult;
  /** 构建好的 AgentNodeOutput */
  output: AgentNodeOutput;
  /** 使用的工具列表 */
  tools: DynamicStructuredTool[];
  /** 上下文消息数量 */
  contextMessagesCount: number;
  /** 本次执行期间累积的 flow 状态（可能被工具更新） */
  flowDataAccumulator?: FlowDataAccumulator;
  /** 本轮上下文分段估算与裁剪报告。 */
  contextBudgetReport: ContextBudgetReport;
}

/**
 * 组装注入给 agent 的独立 system 消息。
 *
 * 这些消息不写进 state.messages：下一轮不会伪装成用户/AI 原话重复出现。
 * 顺序固定为：结构化任务状态 → 权威动作状态 → 用户长期记忆 → 滚动摘要。
 */
export interface AgentInjectedSegment {
  kind: 'task' | 'summary' | 'action' | 'memory';
  message: SystemMessage;
}

export function buildAgentInjectedSegments(opts: {
  contextState?: ConversationContextState;
  pendingConfirm?: { action?: string } | null;
  actionContext?: ActionContext | null;
  userMemory?: string;
  rollingSummary?: string;
}): AgentInjectedSegment[] {
  const taskState = formatContextSummary(opts.contextState, opts.pendingConfirm);
  const actionContext = formatActionContext(opts.actionContext ?? null);
  const segments: AgentInjectedSegment[] = [];
  // 任务/实体状态属于保护项：优先级高于有损摘要，不能被摘要替代。
  if (taskState) {
    segments.push({ kind: 'task', message: new SystemMessage(taskState) });
  }
  if (actionContext) {
    segments.push({ kind: 'action', message: new SystemMessage(actionContext) });
  }
  if (opts.userMemory) {
    segments.push({ kind: 'memory', message: new SystemMessage(opts.userMemory) });
  }
  if (opts.rollingSummary) {
    segments.push({
      kind: 'summary',
      message: new SystemMessage(opts.rollingSummary),
    });
  }
  return segments;
}

export function buildAgentInjectedMessages(opts: {
  contextState?: ConversationContextState;
  pendingConfirm?: { action?: string } | null;
  actionContext?: ActionContext | null;
  userMemory?: string;
  rollingSummary?: string;
}): SystemMessage[] {
  return buildAgentInjectedSegments(opts).map((segment) => segment.message);
}

// ============================================================
// Factory: runStandardAgent
// ============================================================

/**
 * runStandardAgent — 执行一次标准 Agent 流水线
 *
 * 封装 orchestrator 中每个 Agent 的标准执行流程。
 * 适用于：order, coupon, user, product, lucky-draw, kyc 等标准 ReAct Agent。
 *
 * ── 不适用场景 ──
 * - wallet（需要 flow tools 特殊注入）— 使用 runStandardAgent 传入 extraTools 即可
 * - general/rag（type='direct'，不走 LLM+Tools）
 *
 * ── 5 步流程详解 ──
 * ① Handoff（工具获取）: registry.getToolsByTag(tag) 获取域工具
 * ② Prompt（系统提示词）: buildAgentPrompt（system 也计入输入预算）
 * ③ Filter（上下文预算）: 估算 system/工具/注入/历史，按分段预算裁剪
 * ④ Loop（ReAct 循环）: runAgentLoop
 * ⑤ Output（结果构建）: buildAgentResult
 */
export async function runStandardAgent(
  opts: RunStandardAgentOptions,
): Promise<RunStandardAgentResult> {
  const logger = opts.logger;

  // ① Handoff — 获取域工具 + flow 状态工具 + 额外工具
  // updateFlowData/updateFlowStatus 注册在 'flow' 标签下，不是某个域独有；
  // 不注入的话 Agent 无法写 flow 状态，状态机就是死代码。
  const allDomainTools = opts.registry.getToolsByTag(opts.tag);
  const selected = opts.promptConfig.selectedTools;
  if (Array.isArray(selected) && selected.length > 0) {
    const known = new Set(allDomainTools.map((tool) => tool.name));
    const unknown = selected.filter((name) => !known.has(name));
    if (unknown.length > 0) {
      logger.warn(
        `[${opts.agentName}] selectedTools ignored unknown tools: ${unknown.join(', ')}`,
      );
    }
  }
  const domainTools =
    Array.isArray(selected) && selected.length > 0
      ? allDomainTools.filter((tool) => selected.includes(tool.name))
      : allDomainTools;
  const flowTools = opts.registry.getToolsByTag('flow');
  const seen = new Set<string>();
  const allTools = [
    ...domainTools,
    ...flowTools,
    ...(opts.extraTools ?? []),
  ].filter((tool) => {
    if (seen.has(tool.name)) return false;
    seen.add(tool.name);
    return true;
  });
  const llmWithTools = createAgentLLM(opts.llmConfig, allTools);

  // ② Prompt — 构建系统提示词（放在预算估算之前，system 也计入输入）
  // flowContext 由 promptConfig 声明（order/wallet/kyc 等需要），
  // 不再在这里强制关闭；当前值来自 accumulator，第二轮能看到第一轮状态。
  const lastHuman = [...opts.messages]
    .reverse()
    .find(
      (message) =>
        message._getType?.() === 'human' || message.type === 'human',
    );
  const lastHumanText =
    typeof lastHuman?.content === 'string'
      ? lastHuman.content
      : Array.isArray(lastHuman?.content)
        ? lastHuman.content
            .map((part: any) =>
              typeof part === 'string' ? part : String(part?.text ?? ''),
            )
            .join(' ')
        : '';

  const runtimeTools = allTools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
    kind: opts.registry.getCapability(tool.name)?.kind ?? 'write',
  }));
  const systemPrompt = `${buildAgentPrompt({
    ...opts.promptConfig,
    userId: opts.userId,
    runtimeTools,
    flowType: opts.flowDataAccumulator?.flowType ?? opts.promptConfig.flowType,
    flowStatus:
      opts.flowDataAccumulator?.flowStatus ?? opts.promptConfig.flowStatus,
  })}

${replyLanguageInstruction(lastHumanText)}`;

  // ③ Filter — 估算完整输入并按分段预算裁剪；工具调用与结果成组保留。
  const injectedSegments = buildAgentInjectedSegments({
    contextState: opts.contextState,
    pendingConfirm: opts.pendingConfirm,
    actionContext: opts.actionContext,
    userMemory: opts.userMemory,
    rollingSummary: opts.rollingSummary,
  });
  const profile = opts.contextTokenBudget
    ? {
        ...CONTEXT_BUDGET_PROFILES.react,
        inputTokenBudget: opts.contextTokenBudget,
      }
    : CONTEXT_BUDGET_PROFILES.react;
  const assembled = assembleAgentContext({
    path: 'react',
    systemPrompt,
    tools: allTools,
    injections: injectedSegments.map((segment) => ({
      kind: segment.kind,
      content: String(segment.message.content),
    })),
    history: opts.messages,
    profile,
    logger,
  });
  reportContextBudget(assembled.report, logger);

  // 结构化摘要 + 权威动作状态作为独立 system 消息注入：
  // 不写进 state.messages，下一轮不会伪装成用户/AI 原话重复出现。
  const injected = assembled.injections.map(
    (segment) => new SystemMessage(segment.content),
  );
  const initialMessages = buildInitialMessages(
    systemPrompt,
    assembled.history,
    injected.length > 0 ? { inject: injected } : undefined,
  );

  // ④ Loop — 执行 ReAct Agent 循环
  const result = await runAgentLoop({
    llmWithTools,
    initialMessages,
    tools: allTools,
    agentName: opts.agentName,
    logger,
    confirmRequiredTools: new Set(opts.registry.getWriteToolNames()),
    flowDataAccumulator: opts.flowDataAccumulator,
  });

  // ⑤ Output — 构建结果
  if (result.error) {
    logger.error(`[${opts.agentName}] agent error: ${result.error}`);
  }
  const output = buildAgentResult(opts.agentName).from(result, opts.messages);

  return {
    result,
    output,
    tools: allTools,
    contextMessagesCount: assembled.history.length,
    flowDataAccumulator: opts.flowDataAccumulator,
    contextBudgetReport: assembled.report,
  };
}
