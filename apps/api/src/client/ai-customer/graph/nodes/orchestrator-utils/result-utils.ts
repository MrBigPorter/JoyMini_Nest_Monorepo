import { Logger } from '@nestjs/common';
import { StringOutputParser } from '@langchain/core/output_parsers';
import { createLlmFromConfig } from '@api/client/ai-customer/graph/llm-factory';
import type { LlmProviderConfig } from '@api/client/ai-customer/graph/llm-factory';
import { SYNTHESIZER_PROMPT } from '@api/client/ai-customer/graph/agents/prompts/synthesizer-prompt';
import {
  AgentState,
  DebugAgentExecution,
} from '@api/client/ai-customer/graph/state';
import { CONTEXT_BUDGET_PROFILES } from '@api/client/ai-customer/graph/constants';
import {
  ContextBudgetReport,
  fitTextSegments,
  reportContextBudget,
  truncateTextToTokenBudget,
} from '@api/client/ai-customer/graph/utils/context-budget';
import { safeEstimateText } from '@api/client/ai-customer/graph/utils/context-manager';
import { formatContextSummary } from '@api/client/ai-customer/graph/utils/context-manager';
import { detectLanguage } from '@api/common/utils/language';

/** 一个 Agent 的一轮输出；success/error 用于失败计数。 */
export interface AgentOutput {
  label: string;
  content: string;
  success?: boolean;
  error?: string;
}

/**
 * 可进入合成输出的判据：失败 Agent 的固定错误文案不是事实，不能当答案素材。
 * success 未显式设置时按成功处理（direct handler / 老调用方兼容）。
 */
function isUsableOutput(output: AgentOutput): boolean {
  return (
    output.success !== false &&
    typeof output.content === 'string' &&
    output.content.trim().length > 0
  );
}

/** 失败/无输出时的兜底话术，跟随用户输入语言。 */
function failureFallback(userInput: string): string {
  return detectLanguage(userInput) === 'zh'
    ? '抱歉，这部分内容暂时查询失败，请稍后重试或联系人工客服。'
    : "Sorry, I couldn't retrieve that right now. Please try again later or contact customer support.";
}

/** 部分 Agent 失败时追加的提示，避免用户以为问题已经全部回答。 */
function partialFailureNote(userInput: string): string {
  return detectLanguage(userInput) === 'zh'
    ? '\n\n（部分内容暂时无法查询，如需完整信息请稍后重试或转人工客服。）'
    : '\n\n(Some information could not be retrieved right now. Please try again later or contact customer support.)';
}

/**
 * 合成路径的文本段组装：先给每条 Agent 输出分均等上限，再对合计做段预算裁剪。
 * 标注（`[label]: `）不参与截断，保证截断后仍能看出内容来自哪个 Agent。
 */
export function prepareSynthesizerInput(
  agentOutputs: AgentOutput[],
  userMemory = '',
  options: {
    contextState?: any;
    pendingConfirm?: any;
    rollingSummary?: string;
  } = {},
): {
  agentOutput: string;
  memory: string;
  /** 任务状态 + 记忆 + 滚动摘要的合并文本，供 prompt 的 memory 占位符使用。 */
  context: string;
  report: ContextBudgetReport;
  /** 只有一路输出时直接返回正文（不含标注），与原行为一致。 */
  single?: string;
} {
  const valid = agentOutputs.filter(isUsableOutput);
  const turnBudget = CONTEXT_BUDGET_PROFILES.synthesizer.segmentBudgets.turn;
  const perOutputBudget = Math.max(
    1,
    Math.floor(turnBudget / Math.max(1, valid.length)),
  );

  const blocks = valid.map((output) => {
    if (valid.length === 1) {
      return truncateTextToTokenBudget(output.content, perOutputBudget).text;
    }
    const marker = `[${output.label}]: `;
    const bodyBudget = Math.max(
      1,
      perOutputBudget - safeEstimateText(marker).tokens,
    );
    return `${marker}${truncateTextToTokenBudget(output.content, bodyBudget).text}`;
  });

  const fitted = fitTextSegments({
    path: 'synthesizer',
    segments: [
      {
        kind: 'task',
        content: formatContextSummary(
          options.contextState,
          options.pendingConfirm,
        ),
      },
      { kind: 'memory', content: userMemory ?? '' },
      { kind: 'summary', content: options.rollingSummary ?? '' },
      { kind: 'turn', content: blocks.join('\n\n') },
    ],
  });
  const turn =
    fitted.segments.find((segment) => segment.kind === 'turn')?.content ?? '';
  const memory =
    fitted.segments.find((segment) => segment.kind === 'memory')?.content ??
    '';
  const context = ['task', 'memory', 'summary']
    .map(
      (kind) =>
        fitted.segments.find((segment) => segment.kind === kind)?.content ?? '',
    )
    .filter((content) => content.length > 0)
    .join('\n\n');
  return {
    agentOutput: turn,
    memory,
    context,
    report: fitted.report,
    single: valid.length === 1 ? turn : undefined,
  };
}

/**
 * synthesizeAnswers — 将多个 Agent 的输出合并为一条最终回复
 * 三路逻辑：空→fallback、单个→直接返回、多个→LLM 合成
 */
export async function synthesizeAnswers(
  llmConfig: LlmProviderConfig,
  agentOutputs: AgentOutput[],
  userInput: string,
  userMemory = '',
  logger?: Logger,
  context: {
    contextState?: any;
    pendingConfirm?: any;
    rollingSummary?: string;
  } = {},
): Promise<string> {
  // 失败 Agent 的固定错误文案不是事实：不送进合成器，也不当作答案。
  const usableOutputs = agentOutputs.filter(isUsableOutput);
  const hasFailedAgent = agentOutputs.some(
    (o) => o.success === false && !!o.content?.trim(),
  );

  if (usableOutputs.length === 0) {
    return failureFallback(userInput);
  }

  const prepared = prepareSynthesizerInput(usableOutputs, userMemory, context);
  reportContextBudget(prepared.report, logger);

  let answer: string;
  if (prepared.single !== undefined) {
    answer = prepared.single;
  } else {
    const model = createLlmFromConfig(llmConfig, { temperature: 0.5 });
    const chain = SYNTHESIZER_PROMPT.pipe(model).pipe(
      new StringOutputParser(),
    );
    answer = await chain.invoke({
      agentOutput: prepared.agentOutput || 'No results found.',
      userInput,
      memory: prepared.context,
    });
  }

  // 有 Agent 失败但仍有可用输出：给用户一句提示，避免误以为问题已全部回答。
  return hasFailedAgent ? `${answer}${partialFailureNote(userInput)}` : answer;
}

/** 生成标准 Agent 错误提示文案 */
export function AGENT_ERROR_MSG(label: string): string {
  return `Sorry, I encountered an issue processing your ${label} request.`;
}

/**
 * pushDirectResult — 将 direct handler 的结果推入 agentOutputs + debugAgents
 */
export function pushDirectResult(
  label: string,
  result: Partial<typeof AgentState.State>,
  agentOutputs: AgentOutput[],
  debugAgents?: DebugAgentExecution[],
): void {
  const lastMsg = result.messages?.[result.messages.length - 1];
  const content = typeof lastMsg?.content === 'string' ? lastMsg.content : '';
  agentOutputs.push({ label, content, success: true });
  if (debugAgents) {
    debugAgents.push({
      label,
      tools: [],
      contextMessages: 0,
      lastMsg: '',
      status: 'OK',
      resultPreview: content.slice(0, 200),
    });
  }
}

/**
 * pushAgentResult — 将标准 Agent 的执行结果推入 agentOutputs + debugAgents
 */
export function pushAgentResult(
  label: string,
  result: { content?: string; error?: string },
  agentOutputs: AgentOutput[],
  debugAgents: DebugAgentExecution[] | undefined,
  toolNames: string,
  contextMessagesCount: number,
  logger?: Logger,
): { forceTransfer: boolean } {
  const isError = !!result.error;
  let content = isError ? AGENT_ERROR_MSG(label) : (result.content ?? '');
  const forceTransfer = content.includes('[TRANSFER_TO_HUMAN]');
  if (forceTransfer) {
    content = content.replace('[TRANSFER_TO_HUMAN]', '').trim();
  }
  agentOutputs.push({
    label,
    content,
    success: result.error ? false : true,
    ...(result.error ? { error: result.error } : {}),
  });
  if (debugAgents) {
    debugAgents.push({
      label,
      tools: toolNames.split(', ').filter(Boolean),
      contextMessages: contextMessagesCount,
      lastMsg: '',
      status: isError ? 'ERROR' : 'OK',
      resultPreview: content.slice(0, 200),
    });
  }
  return { forceTransfer };
}
