/**
 * Orchestrator Node — Pipeline Executor
 *
 * ── 是什么？ ──
 * 替换 Supervisor + answerSynthesizer + agentDoneRouter + supervisorRouter。
 * 从 state.labels[] 读取多标签分类结果，按分数降序 + 依赖排序，
 * 依次调用每个 Agent（流水线模式），最后合成最终回复。
 *
 * ── 和旧架构的区别 ──
 * 旧架构: intentRouter → supervisorNode → Router → Agent 1 → Router → Agent 2 → answerSynthesizer
 * 新架构: intentRouter → orchestrator → (for loop: Agent 1 → Agent 2 → ... ) → 合成 → END
 *
 * ── 为什么用 for loop 而不是 StateGraph 边？ ──
 * 1. StateGraph 的 Node 是"原子"操作，每个 Agent 是一个 Node。
 *    多个 Agent 需要多条条件边（65 行 → 2 行）。
 * 2. for loop 天然有序，依赖解析（product→coupon）容易实现。
 * 3. 所有 Agent 共享完整上下文（state.messages），无需按话题过滤。
 *    每个 Agent 的 Scope Restriction 自己处理"什么事能做"。
 *
 * ── 生活类比 ──
 * 就像流水线生产车间：
 * - 流水线主管（orchestrator）有一张任务清单（labels）
 * - 按优先级排序后，一个一个工位（Agent）传下去
 * - 每个工位只做自己擅长的事（Scope Restriction 自控）
 * - 最后质检合成最终产品（synthesizeFinalAnswer）
 */

import {
  AIMessage,
  SystemMessage,
  HumanMessage,
} from '@langchain/core/messages';
import { StringOutputParser } from '@langchain/core/output_parsers';
import { ChatPromptTemplate } from '@langchain/core/prompts';
import { Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '@api/common/prisma/prisma.service';
import {
  AgentState,
  DebugAgentExecution,
  OrchestratorStateUpdate,
  PromptBinding,
  RagCitation,
} from '@api/client/ai-customer/graph/state';
import { ToolRegistryService } from '@api/client/ai-customer/graph/tools/tool-registry.service';
import { extractUserInput } from '@api/client/ai-customer/graph/utils/extract-user-input';
import { formatMessage } from '@api/client/ai-customer/graph/utils/format-message-preview';
import { RagRetrievalService } from '@api/client/ai-customer/knowledge/rag-retrieval.service';
import { PromptResolverService } from '@api/client/ai-customer/knowledge/prompt-resolver.service';
import type {
  AnswerPlanTurnMetadata,
  CoverageGateService,
} from '@api/client/ai-customer/knowledge/coverage-gate.service';
import type {
  AnswerPlanService,
  AnswerPlanRelevanceFilter,
} from '@api/client/ai-customer/knowledge/answer-plan.service';
import {
  RAG_PROMPT,
  RAG_FALLBACK_PROMPT,
} from '@api/client/ai-customer/graph/agents/prompts/rag-prompt';

import { createLlmFromConfig } from '@api/client/ai-customer/graph/llm-factory';
import type { LlmProviderConfig } from '@api/client/ai-customer/graph/llm-factory';
import { incCounter } from '@api/common/metrics/metrics';
import { detectLanguage } from '@api/common/utils/language';
import { SYNTHESIZER_PROMPT } from '@api/client/ai-customer/graph/agents/prompts/synthesizer-prompt';
import { GENERAL_CHAT_PROMPT } from '@api/client/ai-customer/graph/agents/prompts/general-chat-prompt';
import { runStandardAgent } from '@api/client/ai-customer/graph/nodes/agent-factory';
import {
  AGENT_MAP,
  DEPENDENCY_MAP,
} from '@api/client/ai-customer/graph/config/orchestrator.config';
import {
  intentExecutionMinScore,
  intentScoreMargin,
  meetsExecutionThreshold,
} from '@api/client/ai-customer/graph/config/intent-thresholds';

import { resolveExecutionOrder } from './orchestrator-utils/dependency-resolver';
import {
  awaitWithTimeout,
  readPrefetchWaitMs,
} from './orchestrator-utils/await-with-timeout';
import {
  mapToolToAction,
  buildConfirmSummary,
  NEGATIVE_KEYWORDS,
} from './orchestrator-utils/confirm-utils';
import { decideMultiIntentWithLLM } from './orchestrator-utils/multi-intent-decider';
import {
  generateKnowledgeAnswer,
  handleGeneralChat,
  handleRagQuery,
  retrieveKnowledge,
} from './orchestrator-utils/direct-handlers';
import type { RetrievedChunk } from '@api/client/ai-customer/knowledge/rag-retrieval.service';
import type { QueryRewriteService } from '@api/client/ai-customer/knowledge/query-rewrite.service';
import {
  synthesizeAnswers,
  pushAgentResult,
  pushDirectResult,
  AGENT_ERROR_MSG,
  AgentOutput,
} from './orchestrator-utils/result-utils';
import {
  isInformationalQuestion,
  KNOWLEDGE_CONSULT_INTENTS,
  shouldConsultKnowledge,
  shouldUseKnowledgeFallback,
} from './orchestrator-utils/knowledge-fallback';
import {
  evaluateTurnFailure,
  nextRepeatCount,
} from './orchestrator-utils/turn-failure';
import {
  applySemanticTransferSignals,
  detectTransferRequest,
} from './orchestrator-utils/transfer-detector';
import {
  classifyTurnSemanticSignals,
  type TurnSemanticSignals,
} from '@api/client/ai-customer/graph/utils/semantic-turn-gate';
import { injectionDetectionMode } from '@api/client/ai-customer/injection-detector';
import { supportChannelGuide } from './orchestrator-utils/support-channel-guide';
import { selectSensitiveDomainReply } from './orchestrator-utils/sensitive-domain-replies';
import { updateContextState } from '@api/client/ai-customer/graph/utils/context-state-utils';
import { resolveSessionAttributes } from '@api/client/ai-customer/graph/utils/session-attribute-extractor';
import { collectToolFacts } from '@api/client/ai-customer/graph/utils/tool-facts';
import {
  createFlowAccumulator,
  finalizeFlowState,
  preserveFlowState,
  resolveTargetFlowType,
} from './orchestrator-utils/flow-state-utils';
import { emitStage } from '@api/common/logger/structured-logger';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';

// (AGENT_MAP + DEPENDENCY_MAP 已抽离到 config/orchestrator.config.ts)

/**
 * 工具循环触顶时的固定说明。
 *
 * 触顶说明「模型还想继续调工具，但步数用完了」，此时不能把截断当正常完成：
 * 用户至少要知道这条回答不完整、可以补充信息或转人工。文案静态生成 ——
 * 与兜底话术同理，不依赖已经走到上限的模型再写一句道歉。
 */
const MAX_ITERATIONS_NOTICE: { zh: string; en: string } = {
  zh: '抱歉，这个问题我处理到一半，没能给出完整答复。你可以补充更具体的信息，或转人工客服继续处理。',
  en: 'Sorry, I could not finish this answer within the allowed steps. Please add more details, or ask to be transferred to a human agent.',
};

// ============================================================
// Orchestrator Node Factory
// ============================================================

/**
 * createOrchestratorNode — 创建流水线执行器
 *
 * ── 做什么？ ──
 * 1. 读取 state.labels[]（多标签分类结果）
 * 2. 按分数降序排序
 * 3. 解决依赖关系（product→coupon, order→coupon 等）
 * 4. 依次调用每个 Agent（流水线）
 * 5. 合成最终回复
 *
 * ════════════════════════════════════════════════════════════════
 * 【运行示例 — "那我要买Women Crossbody Bag Set，团购价格多少，加上优惠券，我还有多少钱"]
 * ════════════════════════════════════════════════════════════════
 *
 * 第1步: 读取 labels（来自 intentRouter）
 *   state.labels = [
 *     {label:'product', score:0.86},
 *     {label:'coupon',  score:0.60},
 *     {label:'wallet',  score:0.59}
 *   ]
 *
 * 第2步: 按分数降序排序
 *   sortedLabels = [
 *     {label:'product', score:0.86},
 *     {label:'coupon',  score:0.60},
 *     {label:'wallet',  score:0.59}
 *   ]
 *   labelNames = ['product', 'coupon', 'wallet']
 *
 * 第3步: 依赖解析 resolveExecutionOrder(['product','coupon','wallet'])
 *   DEPENDENCY_MAP = { product: ['coupon','wallet'], order: ['coupon','wallet'] }
 *   遍历: 找到 product → 它的依赖 [coupon,wallet] 都在 labelNames 中
 *   重排: [product, coupon, wallet] (前置依赖 first, 然后是依赖者, 最后其他)
 *   executionOrder = ['product', 'coupon', 'wallet']
 *
 * 第4步: 流水线循环 for (const label of executionOrder)
 *
 *   迭代 #1: label='product'
 *     entry = AGENT_MAP['product'] = { label:'product', tag:'product', ... }
 *     tools = registry.getToolsByTag('product')
 *     → [searchProducts, getProductDetail, getGroupBuyProducts, ...]
 *     buildAgentPrompt(entry.promptConfig) → systemPrompt
 *     contextMessages = assembleAgentContext(...) 按分段预算裁剪后的历史
 *     runAgentLoop({ llmWithTools, initialMessages, tools, agentName:'product', ... })
 *     → LLM 思考: "用户要买 Women Crossbody Bag Set，查团购价"
 *     → tool_call: searchProducts({ query: "Women Crossbody Bag Set" })
 *     → 返回: [Women Crossbody Bag Set, group buy price: $29.99]
 *     → LLM: "这款包团购价 $29.99"
 *     agentOutputs.push({ label:'product', content: "Women Crossbody Bag Set 团购价 $29.99" })
 *
 *   迭代 #2: label='coupon'
 *     tools = registry.getToolsByTag('coupon') → [getMyCoupons, claimCoupon, ...]
 *     runAgentLoop(...)
 *     → LLM: "用户有优惠券可用，查一下"
 *     → tool_call: getMyCoupons({ userId: '123' })
 *     → 返回: [{ code: 'JOY10', discount: '10%', validUntil: '2026-07-31' }]
 *     → LLM: "您有 JOY10 优惠券可用"
 *     agentOutputs.push({ label:'coupon', content: "您有 JOY10 优惠券" })
 *
 *   迭代 #3: label='wallet'
 *     tools = registry.getToolsByTag('wallet') → [getWalletBalance, ...]
 *     runAgentLoop(...)
 *     → LLM: "用户问余额，查钱包"
 *     → tool_call: getWalletBalance({ userId: '123' })
 *     → 返回: { balance: 105.50 }
 *     → agentOutputs.push({ label:'wallet', content: "钱包余额 $105.50" })
 *
 * 第5步: 合成回复 synthesizeAnswers(llmConfig, agentOutputs, userInput)
 *   agentOutput = 三段拼接:
 *     [product]: Women Crossbody Bag Set 团购价 $29.99
 *     [coupon]: 您有 10% 优惠券 JOY10 可用
 *     [wallet]: 您的钱包余额为 $105.50
 *   LLM 合成: "Women Crossbody Bag Set 团购价 $29.99 起! 您还有 JOY10 优惠券可叠加使用，
 *              钱包余额 $105.50 完全够支付，请问需要下单吗?"
 *
 * 第6步: 返回 stateUpdate（debug=true 时含 debugInfo.execution）
 *   {
 *     messages: [new AIMessage(finalContent)],
 *     labels: [],         ← 清空，下一轮重新分类
 *     previousIntent: 'product',
 *     debugInfo: {
 *       embedding: { ... },    ← 来自 intentRouter
 *       execution: {
 *         executionOrder: ['product', 'coupon', 'wallet'],
 *         agents: [
 *           { label:'product', tools:['searchProducts',...], status:'OK', ... },
 *           { label:'coupon',  tools:['getMyCoupons',...],   status:'OK', ... },
 *           { label:'wallet',  tools:['getWalletBalance',...],status:'OK', ... }
 *         ]
 *       }
 *     }
 *   }
 * ════════════════════════════════════════════════════════════════
 *
 * @param llmConfig - LLM 配置
 * @param registry - 工具注册表
 * @param ragRetrievalService - RAG 检索服务（可选）
 * @param promptResolver - Prompt 运行时合并服务（可选，向后兼容）
 */
export const createOrchestratorNode = (
  llmConfig: LlmProviderConfig,
  registry: ToolRegistryService,
  ragRetrievalService?: RagRetrievalService,
  promptResolver?: PromptResolverService,
  /**
   * 跨版本告知：返回该用户需要被提醒的话（没有则 null）。
   * 只有 RAG 分支会用；拿不到（Redis 故障）就当没有。
   */
  getKbVersionNotice?: (userId: string) => Promise<string | null>,
  /** 查询改写（中文 → 英文）；不传则只用原问句检索 */
  queryRewriteService?: QueryRewriteService,
  /** 运行时必答事实计划；仅当答案事实契约开关开启时传入 handleRagQuery */
  answerPlanService?: AnswerPlanService,
  /** 覆盖闸门；仅当答案事实契约开关开启且本轮有计划时生效 */
  coverageGateService?: CoverageGateService,
  /** 候选事实问题相关性筛选器；仅当答案事实契约开关开启时注入 */
  answerPlanRelevanceFilter?: AnswerPlanRelevanceFilter,
  /** 用于语义注入命中落 AiSecurityEvent（失败不阻断回答） */
  prismaService?: PrismaService,
) => {
  const runOrchestratorNode = async (
    state: typeof AgentState.State,
  ): Promise<OrchestratorStateUpdate> => {
    // 意图决策耗时从这里开始算（#89 FR-3：进入节点 → 决策完成）
    const nodeStartedAt = Date.now();
    const logger = new Logger('Orchestrator');
    const labels = state.labels ?? [];

    /**
     * 本轮检索元信息。默认「没检索」，每一条返回路径都必须显式带走，
     * 否则上一轮的 attempted=true 会残留到这一轮的 trace 里。
     */
    let retrievalMeta: {
      attempted: boolean;
      skipReason: string | null;
      timedOut?: boolean;
    } = {
      attempted: false,
      // 提前返回的原因按「服务 / 意图 / 问句」逐级判定，不再让所有
      // 非检索路径共用 not_informational；下方各分支会再覆盖成更精确的值。
      skipReason: !ragRetrievalService
        ? 'service_unavailable'
        : !shouldConsultKnowledge(state.intent)
          ? 'general_chat'
          : 'not_informational',
    };

    /**
     * 本轮提示词归因：
     * - promptBindings 收集所有标准 agent（按执行顺序）；
     * - mainPromptBinding 取第一个成功执行的标准 agent，或 direct handler 的绑定；
     * - 每条返回路径都必须显式带走，防止上一轮绑定跨轮残留。
     */
    let mainPromptBinding: PromptBinding | null = null;
    let promptBindings: PromptBinding[] = [];
    /**
     * 本轮覆盖闸门元数据：仅 RAG direct handler 产出；每条返回路径显式带走，
     * 防止上一轮的 answerPlan 跨轮残留到 trace。
     */
    let answerPlanMeta: AnswerPlanTurnMetadata | null = null;

    /**
     * 答案事实契约开关（默认关闭）。关闭时不传 Planner/闸门，handleRagQuery
     * 的 options 与旧链路逐字一致；热读取配置中心，切换无需重启。
     *
     * 已搁置（2026-12-20）：方向 A 定向诊断净负（同批 complete 14/15 → 9/15），
     * 按退出判据保留代码但保持关闭；不要再靠改筛选 prompt 重启，如要上线走方向 B
     * （用 golden must_have/supporting 标注校准 requiredness），见 docs/AI-joymini/138。
     */
    const answerFactContractEnabled =
      getAiConfig('switches.answerFactContractEnabled') === true;
    const answerScopeServices =
      answerFactContractEnabled && answerPlanService && coverageGateService
        ? {
            answerPlanService,
            coverageGateService,
            ...(answerPlanRelevanceFilter ? { answerPlanRelevanceFilter } : {}),
          }
        : {};

    // ── flowState 的真正写入起点 ──
    // 上一轮状态在这里恢复；本轮 Agent 的 updateFlowData/updateFlowStatus
    // 都写进同一个 accumulator，最后在每条返回路径落回 state。
    const targetFlowType = resolveTargetFlowType(state.intent, labels);
    const flowAccumulator = createFlowAccumulator(state);

    /** 标签压成 top3、两位小数：labels 可能被 BM25 + 向量各送一份，全量会撑爆日志 */
    const top3 = (list: { label: string; score: number }[]) =>
      [...list]
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map((l) => ({ label: l.label, score: Number(l.score.toFixed(2)) }));

    logger.log(
      `[orchestrator] processing labels: ${labels.map((l) => `${l.label}:${l.score.toFixed(2)}`).join(', ')}`,
    );

    // ================================================================
    // 0. 转人工检测（必须放在所有 fallback 之前）
    // ================================================================
    //
    // ── 为什么放在最前？ ──
    // 转人工是"用户的明确指令"，不依赖意图分类的质量。
    // 如果放在 INTENT_EXECUTION_MIN_SCORE 过滤之后，会出现反常识的结果：
    //   用户越着急、句子越不完整 → 意图分数越低 → 越早被当成闲聊 return
    //   → "我要转人工" 反而永远转不出去。
    // 所以先看"是不是要找人工"，再看他"要办什么业务"。
    const userInput = extractUserInput(state);
    // 正则闸门未命中时的语义兜底：并发启动，失败/超时由各闸门沿用正则结果。
    const semanticPromise = classifyTurnSemanticSignals(userInput, llmConfig);
    let semantic: TurnSemanticSignals | null = null;

    /**
     * 闲聊兜底之前的知识库兜底。
     *
     * 场景：意图分类器把这句话判成业务/知识意图（`state.intent`），但向量
     * 标签分数低于执行门槛，编排落到 generalChat —— 此时模型是凭自带知识
     * 回答政策题，正是「无依据作答」。2026-11-24 shadow 全量里 29 条
     * `none` 有 7 条属于这种「明明是信息题却因分数低走了闲聊」。
     *
     * 只要问句是信息类、知识库有命中，就先走 RAG；命不中保持原闲聊路径，
     * `retrievalMeta` 记为「检索了、0 候选」，与「没检索」可区分。
     */
    const consultKnowledgeBeforeGeneralChat = async (opts?: {
      force?: boolean;
    }): Promise<OrchestratorStateUpdate | null> => {
      if (!ragRetrievalService) return null;
      // force：咨询客服渠道类问句无论意图标签和信息题判定如何都要检索一次。
      // 它们常被分类成 general（分数低/无业务意图），普通兜底不会触发检索。
      if (!opts?.force) {
        if (!state.intent || !KNOWLEDGE_CONSULT_INTENTS.has(state.intent)) {
          return null;
        }
        if (!isInformationalQuestion(userInput, semantic)) return null;
      }
      try {
        const result = await handleRagQuery(
          state,
          llmConfig,
          ragRetrievalService,
          null,
          { queryRewriteService, ...answerScopeServices },
          nextContextState,
        );
        retrievalMeta = { attempted: true, skipReason: null };
        const sources = result.ragSources ?? [];
        if (sources.length === 0 && !result.transferToHuman) return null;
        return { ...result, ragSources: sources, retrievalMeta };
      } catch (err: any) {
        logger.warn(
          `[orchestrator] general-chat knowledge consult failed: ${err?.message ?? err}`,
        );
        retrievalMeta = { attempted: false, skipReason: 'service_error' };
        return null;
      }
    };

    // 结构化对话状态每轮更新：改口覆盖旧实体，旧实体只进 corrections。
    //
    // ── 为什么先启动 Promise，再算同步基线？ ──
    // 属性抽取要调用模型（硬超时 2.5s）。先发出去，转人工检测、澄清判断
    // 这些不依赖属性值的分支可以同时进行；每条出口在 return 前 await，
    // 保证「同轮可见」。同步基线只用于实体/改口判断，不用于最终槽位。
    const sessionAttributesPromise = resolveSessionAttributes(
      state.contextState,
      userInput,
      { llmConfig },
    );
    const contextUpdate = updateContextState(state.contextState, userInput);
    let nextContextState = contextUpdate.state;
    const semanticResult = await semanticPromise;
    semantic = semanticResult.ok ? semanticResult.signals : null;

    // ── 语义注入兜底（正则未命中时）──
    // 档位与 intentRouter 保持一致：enforce 降级普通问答，log 只记录，off 忽略。
    // 只记录类型与长度，不落用户原文。
    const injectionMode = injectionDetectionMode();
    if (injectionMode !== 'off' && semantic?.injectionAttempt) {
      incCounter('ai_injection_detected_total', {
        type: 'semantic',
        mode: injectionMode,
      });
      emitStage(
        'injection.detected',
        {
          type: 'semantic',
          source: 'semantic',
          length: userInput.length,
          mode: injectionMode,
        },
        'warn',
      );
      logger.warn(
        `[orchestrator] semantic injection detected: mode=${injectionMode}, length=${userInput.length}`,
      );
      // 与正则路径观测对齐：异步落库，失败不阻断回答；不存原文。
      void prismaService?.aiSecurityEvent
        .create({
          data: {
            type: 'semantic',
            mode: injectionMode,
            length: userInput.length,
            conversationId: state.conversationId || null,
            userIdHash: state.userId
              ? createHash('sha256').update(state.userId).digest('hex')
              : null,
          },
        })
        .catch((err: any) =>
          logger.warn(
            `[orchestrator] semantic injection persist failed: ${err?.message ?? err}`,
          ),
        );
      if (injectionMode === 'enforce') {
        emitStage('intent', {
          intent: 'general',
          labels: top3(labels),
          fallback: 'injection_semantic',
          executionOrder: [],
          latencyMs: Date.now() - nodeStartedAt,
        });
        const generalReply = await handleGeneralChat(
          state,
          llmConfig,
          logger,
          state.contextState,
        );
        return {
          ...generalReply,
          answerPlan: null,
          transferToHuman: false,
          transferReason: '',
          previousIntent: state.intent,
          repeatCount: 0,
          pendingConfirm: null,
          ragSources: [],
          retrievalMeta: {
            attempted: false,
            skipReason: 'injection_semantic',
          },
          flowState: preserveFlowState(state),
          contextState: state.contextState,
        };
      }
    }

    let transfer = applySemanticTransferSignals(
      detectTransferRequest(userInput, state),
      semantic,
    );

    // ── 咨询式 / 负面情绪：先给知识库一次机会（统一出口）──
    //
    // 两类输入都可能带着「人工客服」「投诉」这类词，但用户要的是答案：
    //   - 咨询式（怎么联系人工客服/客服电话多少）：要渠道信息，不是要接管
    //   - 负面情绪（遇到骗子卖家怎么投诉）：要举报/处理路径，不是要换人
    // 旧逻辑在检索之前直接转人工，正确答案整轮缺席。这里统一改成
    // 「先检索，命中就作答」；未命中时再按各自语义决定是否转人工。
    if (
      transfer.reason === 'support_consultation' ||
      (transfer.shouldTransfer && transfer.reason === 'negative_sentiment')
    ) {
      const kbAnswer = await consultKnowledgeBeforeGeneralChat({
        force: transfer.reason === 'support_consultation',
      });
      if (kbAnswer) {
        emitStage('intent', {
          intent: state.intent,
          labels: top3(labels),
          fallback: 'knowledge_before_transfer',
          executionOrder: ['rag'],
          latencyMs: Date.now() - nodeStartedAt,
        });
        // 必须显式清掉转人工标记：LangGraph 对返回值里缺失的键不调 reducer，
        // 上一轮转人工留下的 transferToHuman=true 会原样残留到这一轮，
        // 服务端据此走 routeTransfer，把刚拿到的知识答案又推进离线留言。
        return {
          ...kbAnswer,
          answerPlan: kbAnswer.answerPlan ?? null,
          transferToHuman: false,
          transferReason: '',
        };
      }

      if (transfer.reason === 'support_consultation') {
        if (transfer.negativeSentiment) {
          // 咨询 + 明确情绪 + 未命中：情绪兜底优先，按负面情绪转人工
          transfer = { shouldTransfer: true, reason: 'negative_sentiment' };
        } else {
          // 咨询未命中或检索服务异常：固定站内指引，不转人工。
          // retrievalMeta 已由 helper / 初始化按「检索过 / 服务不可用 / 异常」
          // 写好了，这里原样带走（D4：attempted 与 skipReason 保持可区分）。
          emitStage('intent', {
            intent: state.intent,
            labels: top3(labels),
            fallback: 'support_channel_guide',
            executionOrder: [],
            latencyMs: Date.now() - nodeStartedAt,
          });
          nextContextState = (await sessionAttributesPromise).update.state;
          return {
            messages: [
              ...state.messages,
              new AIMessage(supportChannelGuide(userInput)),
            ],
            transferToHuman: false,
            transferReason: '',
            previousIntent: state.intent,
            repeatCount: 0,
            labels: [],
            pendingConfirm: null,
            ragSources: [],
            retrievalMeta,
            flowState: preserveFlowState(state),
            contextState: nextContextState,
            promptBinding: {
              name: 'support_channel_guide',
              version: null,
              source: 'code',
              agent: 'transfer',
            },
            promptBindings: [],
            maxIterationsReached: false,
            answerPlan: null,
          };
        }
      }
    }

    if (transfer.shouldTransfer) {
      logger.log(
        `[orchestrator] transfer request detected: ${transfer.reason}`,
      );

      // 转人工也是一条出口，必须补 intent 事件：
      // 否则按 intent 统计的意图分布会漏掉全部转人工对话（#89 AC-2）
      emitStage('intent', {
        intent: 'transfer',
        labels: top3(labels),
        fallback: 'transfer_request',
        executionOrder: ['transfer'],
        latencyMs: Date.now() - nodeStartedAt,
      });
      emitStage('transfer', {
        source: 'orchestrator',
        reason: transfer.reason,
      });

      try {
        const model = createLlmFromConfig(llmConfig, { temperature: 0.5 });
        const transferInput = extractUserInput(state);
        const response = await model.invoke([
          new SystemMessage(
            'The user has requested to speak with a human agent. ' +
              'Generate a brief, warm acknowledgment (1-2 sentences) confirming their request ' +
              'and telling them you are transferring them to a human representative. ' +
              'Be empathetic and professional. Do not ask questions or continue the conversation.',
          ),
          new HumanMessage(transferInput),
        ]);
        const content =
          typeof response.content === 'string'
            ? response.content
            : 'I understand you want to speak with a human agent. Let me transfer you now.';
        nextContextState = (await sessionAttributesPromise).update.state;
        return {
          messages: [...state.messages, new AIMessage(content)],
          answerPlan: null,
          transferToHuman: true,
          transferReason: transfer.reason,
          previousIntent: state.intent,
          repeatCount: 0,
          labels: [],
          pendingConfirm: null,
          ragSources: [],
          retrievalMeta: { attempted: false, skipReason: 'transfer_to_human' },
          flowState: preserveFlowState(state),
          contextState: nextContextState,
          promptBinding: {
            name: 'transfer',
            version: null,
            source: 'code',
            agent: 'transfer',
          },
          promptBindings: [],
          maxIterationsReached: false,
        };
      } catch (err) {
        logger.warn(
          `[orchestrator] LLM transfer message failed, using fallback: ${err}`,
        );
        nextContextState = (await sessionAttributesPromise).update.state;
        return {
          answerPlan: null,
          transferToHuman: true,
          transferReason: transfer.reason,
          previousIntent: state.intent,
          repeatCount: 0,
          labels: [],
          pendingConfirm: null,
          ragSources: [],
          retrievalMeta: { attempted: false, skipReason: 'transfer_to_human' },
          flowState: preserveFlowState(state),
          contextState: nextContextState,
          promptBinding: null,
          promptBindings: [],
          maxIterationsReached: false,
        };
      }
    }

    // ================================================================
    // 0.5 指代不明 → 先澄清，不进入 Agent
    // ================================================================
    // 例：先说苹果手机，改口包包，再说“说说手机”。
    // 旧实体仍在 corrections 里，但当前有效实体是包包；此时猜哪个都错。
    if (contextUpdate.clarification) {
      logger.log(
        `[orchestrator] clarification required: activeEntity=${nextContextState.activeEntity}`,
      );
      nextContextState = (await sessionAttributesPromise).update.state;
      return {
        messages: [
          ...state.messages,
          new AIMessage(contextUpdate.clarification),
        ],
        previousIntent: state.intent,
        repeatCount: 0,
        labels: [],
        pendingConfirm: null,
        ragSources: [],
        retrievalMeta: {
          attempted: false,
          skipReason: 'clarification_required',
        },
        flowState: preserveFlowState(state),
        contextState: nextContextState,
        // 澄清文案由规则生成，没有调用提示词。
        promptBinding: null,
        promptBindings: [],
        maxIterationsReached: false,
        answerPlan: null,
      };
    }

    // 主路径：属性抽取与转人工/澄清判断并行；进入意图路由前收口，
    // 让后续每个出口都带本轮最新的槽位。日志只含键名、来源、原因与耗时。
    const resolvedAttributes = await sessionAttributesPromise;
    nextContextState = resolvedAttributes.update.state;
    logger.log(
      `[orchestrator] session facts: ${JSON.stringify({
        stage: 'extract',
        extractSource: resolvedAttributes.source,
        reason: resolvedAttributes.reason ?? null,
        latencyMs: resolvedAttributes.latencyMs,
        extractedKeys:
          resolvedAttributes.update.slotDiagnostics?.extractedKeys ?? [],
        droppedKeys:
          resolvedAttributes.update.slotDiagnostics?.droppedKeys ?? [],
        conflictKeys:
          resolvedAttributes.update.slotDiagnostics?.conflictKeys ?? [],
        cancelledKeys:
          resolvedAttributes.update.slotDiagnostics?.cancelledKeys ?? [],
        slotCount: Object.keys(nextContextState.slots).length,
      })}`,
    );

    // ================================================================
    // 0.6 敏感业务域确定性模板（KYC / 人脸识别 / 证件上传 / 提现）
    // ================================================================
    // 这些引导问句让模型自由生成时容易写出「请提供身份证照片」，随后被
    // 敏感闸门拦截并转人工。命中模板时直接返回预置文案，不调用模型。
    // 任何一层不满足都返回 null，原流程一行不改；位置在转人工/澄清之后、
    // 意图分数过滤之前，标签分数偏低但意图/标签仍是 kyc/wallet 的问句也能命中。
    try {
      const templateReply = selectSensitiveDomainReply({
        intent: state.intent,
        labels,
        userText: userInput,
        enabled: getAiConfig('switches.sensitiveDomainRepliesEnabled') === true,
        pendingConfirm: state.pendingConfirm,
        config: getAiConfig('support.sensitiveDomainReplies'),
        semantic,
        warn: (message) => logger.warn(message),
      });
      if (templateReply) {
        emitStage('intent', {
          intent: state.intent || templateReply.templateKey,
          labels: top3(labels),
          fallback: 'sensitive_domain_template',
          templateKey: templateReply.templateKey,
          language: templateReply.language,
          executionOrder: [],
          latencyMs: Date.now() - nodeStartedAt,
        });
        logger.log(
          `[orchestrator] sensitive domain template hit: ${templateReply.templateKey} (${templateReply.language})`,
        );
        // 模板短路不是「问句不适合检索」，把原因写准，排障时不用再反推。
        retrievalMeta = {
          attempted: false,
          skipReason: 'sensitive_template',
        };
        return {
          messages: [...state.messages, new AIMessage(templateReply.text)],
          transferToHuman: false,
          transferReason: '',
          previousIntent: state.intent,
          repeatCount: 0,
          labels: [],
          pendingConfirm: null,
          ragSources: [],
          retrievalMeta,
          flowState: preserveFlowState(state),
          contextState: nextContextState,
          promptBinding: {
            name: 'sensitive_domain_template',
            version: null,
            source: 'code',
            agent: templateReply.templateKey,
          },
          promptBindings: [],
          maxIterationsReached: false,
          answerPlan: null,
        };
      }
    } catch (err: any) {
      // 模板读取/渲染异常不能中断会话：记一条告警后继续原流程。
      logger.warn(
        `[orchestrator] sensitive domain template failed, falling back: ${err?.message ?? err}`,
      );
    }

    // ================================================================
    // 1. 空 labels → fallback 到 generalChat
    // ================================================================
    if (labels.length === 0) {
      emitStage('intent', {
        intent: 'general',
        labels: [],
        fallback: 'no_labels',
        latencyMs: Date.now() - nodeStartedAt,
      });
      logger.log('[orchestrator] no labels, falling back to general chat');
      // 分类器没给出向量标签，但意图是业务/知识类、问句是信息题时，先问知识库
      const knowledgeReply = await consultKnowledgeBeforeGeneralChat();
      if (knowledgeReply) {
        logger.log(
          `[orchestrator] no labels, answered from knowledge base: sources=${knowledgeReply.ragSources?.length ?? 0}`,
        );
        return {
          ...knowledgeReply,
          answerPlan: knowledgeReply.answerPlan ?? null,
          previousIntent: state.intent,
          repeatCount: 0,
          flowState: finalizeFlowState(flowAccumulator, targetFlowType),
          contextState: nextContextState,
        };
      }
      return {
        ...(await handleGeneralChat(
          state,
          llmConfig,
          undefined,
          nextContextState,
        )),
        previousIntent: state.intent,
        repeatCount: 0,
        ragSources: [],
        retrievalMeta,
        flowState: finalizeFlowState(flowAccumulator, targetFlowType),
        contextState: nextContextState,
      };
    }

    // ================================================================
    // 2. 排序 + Score Gap Check
    // ================================================================
    //
    // Score Gap Check 是两层过滤：
    //   Step 1 — INTENT_EXECUTION_MIN_SCORE: 去掉绝对分数太低的"噪音"标签
    //   Step 2 — SCORE_GAP: 检查第1名和第2名的差距
    //     ├─ gap ≥ INTENT_SCORE_MARGIN → 只执行 top-1（明确主意图）
    //     ├─ gap < INTENT_SCORE_MARGIN → 保留与 top-1 差距内的候选者（模糊意图，排除尾部）
    //     └─ 无标签 → fallback 到 generalChat
    //
    // ── 为什么需要 INTENT_EXECUTION_MIN_SCORE？ ──
    // 如果所有标签分数都很低（如 rag=0.35, wallet=0.15），gap=0.20 看似"明确"，
    // 但这是低分中的明确，实际上 query 可能跟任何业务都不相关。
    // 该门槛确保只有"有信心"的标签才会被考虑执行。
    //
    // ── 为什么需要 close-contenders？ ──
    // 如果 rag=0.90, wallet=0.88, order=0.50, product=0.30，gap 小于 INTENT_SCORE_MARGIN，
    // 此时不应该把 order 和 product 也放进去执行，它们是被高分的 rag/wallet 带进来的。
    // close-contenders 策略只保留与 top-1 差距 < SCORE_GAP 的标签。
    // ================================================================

    // Step 1: 按分数降序排列
    // 阈值从配置中心解析一次，本次编排内保持一致。
    const executionMinScore = intentExecutionMinScore();
    const scoreMargin = intentScoreMargin();
    const sortedLabels = [...labels].sort((a, b) => b.score - a.score);

    // Step 2: INTENT_EXECUTION_MIN_SCORE 过滤 — 去掉低分噪音标签
    const validLabels = sortedLabels.filter((l) =>
      meetsExecutionThreshold(l.score),
    );

    let effectiveLabels: string[] = [];

    if (validLabels.length === 0) {
      // 没有标签达到执行门槛 → fallback 到 generalChat。
      // 这是"有分数、但分数不够执行"的静默降级点，必须留下可解释的 warn：
      // 带最高分、阈值、最终去向，不落用户原文（#89 FR-7 / AC-6）。
      const topScore = sortedLabels[0]?.score ?? 0;
      emitStage(
        'intent',
        {
          intent: 'general',
          labels: top3(sortedLabels),
          fallback: 'below_min_score',
          score: Number(topScore.toFixed(2)),
          threshold: executionMinScore,
          destination: 'general_chat',
          latencyMs: Date.now() - nodeStartedAt,
        },
        'warn',
      );
      logger.warn(
        `[orchestrator] intent fallback: ${JSON.stringify({
          reason: 'below_execution_threshold',
          score: Number(topScore.toFixed(2)),
          threshold: executionMinScore,
          destination: 'general_chat',
        })}`,
      );
      // 分数不够派 Agent，但「业务意图 + 信息题」仍然应该先查知识库
      const knowledgeReply = await consultKnowledgeBeforeGeneralChat();
      if (knowledgeReply) {
        logger.log(
          `[orchestrator] below_min_score, answered from knowledge base: sources=${knowledgeReply.ragSources?.length ?? 0}`,
        );
        return {
          ...knowledgeReply,
          answerPlan: knowledgeReply.answerPlan ?? null,
          previousIntent: state.intent,
          repeatCount: 0,
          flowState: finalizeFlowState(flowAccumulator, targetFlowType),
          contextState: nextContextState,
        };
      }
      return {
        ...(await handleGeneralChat(
          state,
          llmConfig,
          undefined,
          nextContextState,
        )),
        previousIntent: state.intent,
        repeatCount: 0,
        flowState: finalizeFlowState(flowAccumulator, targetFlowType),
        contextState: nextContextState,
      };
    }

    // 部分标签被门槛过滤时记一条 debug：多意图场景里这是正常裁剪，
    // 但保留痕迹，排查"某个意图没执行"时能直接看到分数。
    const droppedLabels = sortedLabels.filter(
      (l) => !meetsExecutionThreshold(l.score),
    );
    if (droppedLabels.length > 0) {
      logger.debug(
        `[orchestrator] dropped ${droppedLabels.length} label(s) below ` +
          `INTENT_EXECUTION_MIN_SCORE (${executionMinScore}): ` +
          droppedLabels
            .map((l) => `${l.label}:${l.score.toFixed(2)}`)
            .join(', '),
      );
    }

    // 防御性排序：classified labels 已按域去重，这里只保证降序
    const uniqueDomains = new Map<string, number>();
    for (const l of validLabels) {
      const existing = uniqueDomains.get(l.label) ?? 0;
      if (l.score > existing) uniqueDomains.set(l.label, l.score);
    }
    const domainLabels = Array.from(uniqueDomains.entries())
      .map(([label, score]) => ({ label, score }))
      .sort((a, b) => b.score - a.score);

    // ================================================================
    // 2.4 知识库预取（裁决前启动，全轮只发一次）
    // ================================================================
    // 判据只看意图，不再要求问句命中 INFORMATIONAL：词表漏掉的说法
    // 会让知识库整轮缺席（r47/r67）。多意图裁决为 ask 时也要用这份
    // 结果先作答，所以必须赶在裁决之前发出去；后续 rag 路径与合成
    // 阶段共用同一个 promise，避免二次检索。
    const prefetchIntent = domainLabels[0]?.label ?? state.intent;
    let ragPrefetch: Promise<RetrievedChunk[]> | null = null;

    if (!ragRetrievalService) {
      retrievalMeta = { attempted: false, skipReason: 'service_unavailable' };
    } else if (state.pendingConfirm) {
      // 确认卡场景不能插一段政策回答，会干扰用户确认
      retrievalMeta = { attempted: false, skipReason: 'pending_confirm' };
    } else if (!shouldConsultKnowledge(prefetchIntent)) {
      retrievalMeta = { attempted: false, skipReason: 'general_chat' };
    } else {
      retrievalMeta = { attempted: true, skipReason: null };
      ragPrefetch = retrieveKnowledge(
        userInput,
        ragRetrievalService,
        queryRewriteService,
      ).catch((err: any) => {
        // 预取失败不阻塞回答：本轮退回「无依据」路径，由发布门禁兜底
        logger.warn(
          `[orchestrator] rag prefetch failed: ${err?.message ?? err}`,
        );
        retrievalMeta = { attempted: false, skipReason: 'service_error' };
        return [] as RetrievedChunk[];
      });
    }

    /**
     * ask 分支：先用已命中的知识作答，再把澄清句附在后面。
     * 检索未命中、超时或失败时返回 null，调用方保持原来的反问。
     */
    const answerBeforeClarification = async (
      clarification: string,
    ): Promise<OrchestratorStateUpdate | null> => {
      if (!ragPrefetch || !ragRetrievalService) return null;
      const prefetched = await awaitWithTimeout<RetrievedChunk[]>(
        ragPrefetch,
        readPrefetchWaitMs(),
        [],
      );
      if (prefetched.timedOut) {
        retrievalMeta = { attempted: true, skipReason: null, timedOut: true };
        logger.warn(
          `[orchestrator] rag prefetch timed out before clarification after ${readPrefetchWaitMs()}ms`,
        );
        return null;
      }
      if (prefetched.value.length === 0) return null;
      try {
        const ragResult = await handleRagQuery(
          state,
          llmConfig,
          ragRetrievalService,
          null,
          {
            queryRewriteService,
            prefetchedResults: prefetched.value,
            ...answerScopeServices,
          },
          nextContextState,
        );
        // 覆盖闸门 fail-closed：保留转人工与计划元数据，不再拼接澄清反问。
        if (ragResult.transferToHuman) {
          return { ...ragResult, contextState: nextContextState };
        }
        const lastMessage = ragResult.messages?.[ragResult.messages.length - 1];
        const answer =
          typeof lastMessage?.content === 'string' ? lastMessage.content : '';
        if (!answer) return null;
        return {
          messages: [
            ...state.messages,
            new AIMessage(`${answer}\n\n${clarification}`),
          ],
          previousIntent: state.intent,
          repeatCount: 0,
          labels: [],
          pendingConfirm: null,
          ragSources: ragResult.ragSources ?? [],
          retrievalMeta,
          flowState: preserveFlowState(state),
          contextState: nextContextState,
          promptBinding: ragResult.promptBinding ?? null,
          promptBindings: ragResult.promptBindings ?? [],
          maxIterationsReached: false,
          answerPlan: ragResult.answerPlan ?? null,
        };
      } catch (err: any) {
        logger.warn(
          `[orchestrator] knowledge answer before clarification failed: ${err?.message ?? err}`,
        );
        return null;
      }
    };

    // ── 转人工检测已在函数开头完成（见「0. 转人工检测」）──

    if (domainLabels.length === 1) {
      // 只有一个域及格，直接执行
      effectiveLabels = [domainLabels[0].label];
      logger.log(
        `[orchestrator] single domain above INTENT_EXECUTION_MIN_SCORE: ${effectiveLabels[0]}`,
      );
    } else if (
      domainLabels.length > 1 &&
      domainLabels[0].score - domainLabels[1].score < scoreMargin
    ) {
      // TOP1 和 TOP2 差距 < margin → 不确定，问用户

      // 多个域 → 用 LLM 判断是全部执行、选一个、还是问用户
      logger.log(
        `[orchestrator] multiple domains (${domainLabels.map((l) => `${l.label}:${l.score.toFixed(2)}`).join(', ')}), asking LLM to decide`,
      );

      // 获取上一轮 AI 回复（用于上下文理解用户的简短回复）
      const lastAiMsg = [...state.messages]
        .reverse()
        .find((m) => m.type === 'ai');
      const lastAssistantMessage = lastAiMsg
        ? typeof lastAiMsg.content === 'string'
          ? lastAiMsg.content.slice(0, 200)
          : JSON.stringify(lastAiMsg.content).slice(0, 200)
        : '';

      const llmDecision = await decideMultiIntentWithLLM(
        llmConfig,
        extractUserInput(state),
        domainLabels,
        logger,
        state.previousIntent,
        lastAssistantMessage,
      );

      if (llmDecision.action === 'ask') {
        // LLM 认为不确定 → 先用已命中的知识作答，再把澄清句附在后面。
        // 没命中知识才退回只反问（反问问内容不写日志，#89 FR-7）。
        const clarification =
          llmDecision.message ?? 'Could you please clarify your request?';
        const knowledgeReply = await answerBeforeClarification(clarification);
        if (knowledgeReply) {
          logger.log(
            `[orchestrator] clarification answered from knowledge base: sources=${knowledgeReply.ragSources?.length ?? 0}`,
          );
          return knowledgeReply;
        }
        return {
          messages: [...state.messages, new AIMessage(clarification)],
          previousIntent: state.intent,
          repeatCount: 0,
          labels: [],
          pendingConfirm: null,
          ragSources: [],
          retrievalMeta,
          flowState: preserveFlowState(state),
          contextState: nextContextState,
          promptBinding: {
            name: 'clarification',
            version: null,
            source: 'code',
            agent: 'clarification',
          },
          promptBindings: [],
          maxIterationsReached: false,
          answerPlan: null,
        };
      }

      if (llmDecision.action === 'single') {
        effectiveLabels = [llmDecision.domain!];
        logger.log(
          `[orchestrator] LLM chose single domain: ${llmDecision.domain}`,
        );
      } else {
        // 'all' → 执行所有匹配的域
        effectiveLabels = domainLabels.map((l) => l.label);
        logger.log(
          `[orchestrator] LLM decided to execute all domains: ${effectiveLabels.join(', ')}`,
        );
      }
    } else if (domainLabels.length > 0) {
      // 多域名但 TOP1 明显领先（gap >= margin）→ 直接执行 TOP1
      effectiveLabels = [domainLabels[0].label];
      logger.log(
        `[orchestrator] clear winner: ${effectiveLabels[0]} (gap=${(domainLabels[0].score - (domainLabels[1]?.score ?? 0)).toFixed(2)})`,
      );
    }

    const executionOrder = resolveExecutionOrder(effectiveLabels);

    // 决策已完成，此时记 intent：耗时只含分类 + 路由，不含后面 agent 跑工具
    emitStage('intent', {
      intent: effectiveLabels[0] ?? 'general',
      labels: top3(labels),
      fallback: 'none',
      latencyMs: Date.now() - nodeStartedAt,
      executionOrder,
    });

    logger.log(
      `[orchestrator] execution order: ${executionOrder.join(' → ')} ` +
        `(from effective labels: ${effectiveLabels.join(', ')})`,
    );

    // 知识库预取已在 2.4 启动（多意图裁决之前），这里不再重复判断。

    // ================================================================
    // 3. 流水线执行
    // ================================================================
    const agentOutputs: AgentOutput[] = [];
    let hasAgentError = false;

    // debug 执行追踪
    let debugAgents: DebugAgentExecution[] | undefined;
    if (state.debug) {
      debugAgents = [];
    }

    // ──────────────────────────────────────────────────────────────
    // 3a. 流水线循环：按 executionOrder 依次执行每个 Agent
    // ──────────────────────────────────────────────────────────────
    // executionOrder 保证前置依赖先执行（product → coupon/wallet）
    // 每个 iteration 处理一个 label（一个 Agent）
    //
    // Agent 分为两种类型:
    //   type='direct' → 直接 LLM 调用（generalChat, RAG），无需工具
    //   type='agent'  → 标准 Agent 流水线（含 ToolRegistry + runAgentLoop）
    // ──────────────────────────────────────────────────────────────
    let hasTransferRequest = false;
    // direct handler 自己判定的转人工原因（目前仅覆盖闸门 fail-closed 使用）。
    let directTransferReason = '';
    let hasPendingConfirm: typeof AgentState.State.pendingConfirm = null;
    // 任一本轮标准 agent 触顶 → 整轮标为截断（多 agent 时取 OR）。
    let maxIterationsReached = false;
    let ragSources: RagCitation[] = [];
    for (const label of executionOrder) {
      // 从 AGENT_MAP 查找 Agent 配置
      // AGENT_MAP 在 orchestrator.config.ts 中定义，包含:
      // - label/tag: 标签和工具标签
      // - type: 'direct' | 'agent'
      // - promptConfig: 自定义系统提示词配置（仅 agent 类型）
      const entry = AGENT_MAP[label];
      if (!entry) {
        logger.warn(`[orchestrator] no agent configured for label: ${label}`);
        continue;
      }

      try {
        if (entry.type === 'direct') {
          // ================================================================
          // Direct Handlers — 无需 tool binding 的简单 LLM 调用
          // ================================================================
          // 使用 Record<string, Handler> 替代三层的 if-else 嵌套:
          //   if (label === 'general') → else if (label === 'rag') → else warn
          // Lookup O(1)，新增 direct handler 只需在 Record 中添加一条
          //
          // 当前支持的 direct handler:
          // - general: 通用聊天（无工具，纯 LLM）
          // - rag: 知识库检索（retrieve → LLM generate）
          const directHandlers: Record<string, () => Promise<boolean>> = {
            general: async () => {
              const result = await handleGeneralChat(
                state,
                llmConfig,
                undefined,
                nextContextState,
              );
              if (!mainPromptBinding && result.promptBinding) {
                mainPromptBinding = result.promptBinding;
              }
              pushDirectResult(entry.label, result, agentOutputs, debugAgents);
              return true;
            },
            rag: async () => {
              if (!ragRetrievalService) {
                logger.warn(
                  '[orchestrator] RagRetrievalService not available, skipping rag',
                );
                return false;
              }
              // 跨版本告知：上一轮用的是旧版政策时，本轮先提醒一句，
              // 避免模型跟着上下文里的旧数字自我一致。
              const versionNotice = getKbVersionNotice
                ? await getKbVersionNotice(state.userId ?? '').catch(() => null)
                : null;

              // 复用 2.4 的预取：本轮只检索一次。
              const prefetchedResults = ragPrefetch
                ? await ragPrefetch
                : undefined;
              // 走到 rag handler 说明本轮必然检索过；预取未启动时补正观测。
              if (!ragPrefetch && !retrievalMeta.attempted) {
                retrievalMeta = { attempted: true, skipReason: null };
              }
              const result = await handleRagQuery(
                state,
                llmConfig,
                ragRetrievalService,
                versionNotice,
                {
                  queryRewriteService,
                  prefetchedResults,
                  ...answerScopeServices,
                },
                nextContextState,
              );
              ragSources = result.ragSources ?? [];
              answerPlanMeta = result.answerPlan ?? answerPlanMeta;
              if (result.transferToHuman) {
                hasTransferRequest = true;
                directTransferReason =
                  result.transferReason || 'coverage_gate_degraded';
              }
              if (!mainPromptBinding && result.promptBinding) {
                mainPromptBinding = result.promptBinding;
              }
              pushDirectResult(entry.label, result, agentOutputs, debugAgents);
              return true;
            },
          };
          const handler = directHandlers[label];
          if (handler) {
            if (!(await handler())) continue;
          } else {
            logger.warn(
              `[orchestrator] direct handler not implemented for: ${label}`,
            );
          }
        } else {
          // ================================================================
          // 标准 Agent 流水线（tag-based tool binding + runAgentLoop）
          // ================================================================
          // 流程:
          //   1. runStandardAgent 根据 tag 从 ToolRegistry 获取工具列表
          //   2. 构建 systemPrompt（promptConfig + 工具描述）
          //   3. 执行 runAgentLoop（LLM 思考 → 工具调用 → 返回结果）
          //   4. runStandardAgent 返回 { result, tools, contextMessagesCount }
          //
          // runStandardAgent 封装了以下逻辑:
          //   - buildAgentPrompt(entry.promptConfig) → systemPrompt
          //   - assembleAgentContext(...) → contextMessages（含分段预算裁剪）
          //   - createLLM(...).bindTools(tools) → llmWithTools
          //   - runAgentLoop({ llmWithTools, initialMessages, tools, agentName })
          // Merge DB prompt override over TS defaults (if PromptResolver available)
          logger.log(
            `[orchestrator] mergeConfig(${entry.tag}): promptConfig keys=[${Object.keys(entry.promptConfig).sort().join(', ')}]`,
          );
          const mergedResult = promptResolver
            ? await promptResolver.mergeConfig(entry.tag, entry.promptConfig)
            : { config: entry.promptConfig, version: null, promptName: null };

          const { result, tools, contextMessagesCount } =
            await runStandardAgent({
              userId: state.userId,
              messages: state.messages,
              promptConfig: mergedResult.config,
              tag: entry.tag,
              agentName: entry.label,
              llmConfig,
              registry,
              logger,
              flowDataAccumulator: flowAccumulator,
              contextState: nextContextState,
              pendingConfirm: state.pendingConfirm,
              actionContext: state.actionContext,
              userMemory: state.userMemory,
              rollingSummary: state.rollingSummary,
            });

          // 触顶如实上报：截断轮次既要进 trace，也要有可聚合指标。
          if (result.maxIterationsReached) {
            maxIterationsReached = true;
            incCounter('ai_agent_max_iterations_total');
            logger.warn(
              `[orchestrator] ${entry.label} reached MAX_ITERATIONS (${result.iterations}), answer may be incomplete`,
            );
          }

          // 提示词归因：DB override 用真实 name/version；代码内置回退 tag。
          const binding: PromptBinding = {
            name: mergedResult.promptName ?? entry.tag,
            version: mergedResult.version,
            source: mergedResult.promptName ? 'db' : 'code',
            agent: entry.label,
          };
          promptBindings = [...promptBindings, binding];
          // 主绑定 = 第一个成功执行的标准 agent；失败的不占主位。
          if (!mainPromptBinding && !result.error) {
            mainPromptBinding = binding;
          }

          // 工具事实确定性落盘：couponId / channelId / 余额等下一轮还要用的少量字段。
          // 只保留白名单，避免把整份业务对象塞进上下文。
          const toolFacts = collectToolFacts(result.toolCallInfos);
          if (toolFacts) {
            nextContextState = {
              ...nextContextState,
              slots: { ...nextContextState.slots, ...toolFacts },
            };
            logger.log(
              `[orchestrator] session facts: ${JSON.stringify({
                stage: 'tool_merge',
                source: 'tool',
                toolKeys: Object.keys(toolFacts),
                slotCount: Object.keys(nextContextState.slots).length,
              })}`,
            );
          }

          // 日志：记录该 Agent 的执行上下文和工具绑定情况
          const toolNames = tools.map((t) => t.name).join(', ');
          logger.log(
            `[orchestrator] ── ${entry.label} ──\n` +
              `  contextMessages: ${contextMessagesCount} msgs\n` +
              `  tools (${tools.length}): [${toolNames}]`,
          );

          // 分别记录成功/失败的日志（pushAgentResult 内部统一处理结果写入）
          if (result.error) {
            hasAgentError = true;
            logger.error(
              `[orchestrator] ${entry.label} result: ERROR — ${result.error}`,
            );
          } else {
            logger.log(
              `[orchestrator] ${entry.label} result: OK — contentLength=${result.content.length}`,
            );
          }

          // ── 写操作拦截：检测是否需要用户确认 ──
          const lastTool = result.pendingToolCall; //工具被截停、未执行）——若读 lastToolCallInfo（已执行），
          // 卡片出现时操作已提交，用户再点确认 = 双执行（资金风险）
          if (lastTool && registry.requiresConfirmation(lastTool.name)) {
            logger.log(
              `[orchestrator] ${entry.label} called write tool "${lastTool.name}", intercepting`,
            );
            hasPendingConfirm = {
              action: mapToolToAction(lastTool.name),
              params: lastTool.args,
              summary: buildConfirmSummary(lastTool),
            };
            break; // 停止流水线，等待用户确认
          }

          const pushResult = pushAgentResult(
            entry.label,
            result,
            agentOutputs,
            debugAgents,
            toolNames,
            contextMessagesCount,
          );
          if (pushResult.forceTransfer) hasTransferRequest = true;
          // Fire-and-forget eval log if this agent had a DB prompt override
          if (
            promptResolver &&
            mergedResult.promptName &&
            mergedResult.version
          ) {
            const toolFailCount = result.error ? result.totalToolCalls : 0;
            promptResolver
              .recordEval({
                promptName: mergedResult.promptName,
                version: mergedResult.version,
                sessionId: `${state.userId}:${Date.now()}`,
                toolCallCount: result.totalToolCalls,
                toolFailCount,
              })
              .catch(() => {}); // Fire-and-forget: suppress unhandled rejection
          }
        }
      } catch (err: any) {
        // ── 异常安全 ──
        // 即使某个 Agent 抛出异常，整个流水线不应中断。
        // 其他 Agent 仍需继续执行（例如 coupon 异常不应阻塞 wallet）。
        // 错误信息写入 agentOutputs（含友好提示），不会让用户看到堆栈。
        hasAgentError = true;
        logger.error(`[orchestrator] ${entry.label} exception: ${err.message}`);
        agentOutputs.push({
          label: entry.label,
          content: AGENT_ERROR_MSG(label),
          success: false,
          error: err?.message ?? String(err),
        });
        // 注意: 异常时 debugAgents 不会追加（无 debug 记录）
        // 这是有意为之 — 异常意味着未完成标准流程，debug 信息不完整
      }
    }

    // ================================================================
    // 4. 合成最终回复
    // ================================================================
    const synthesizeInput = extractUserInput(state);

    // 如果有待确认操作，跳过最终合成，直接返回，保存 pendingConfirm在 state 里，等待 AiCustomerService SSE 发 confirm 事件给前端
    if (hasPendingConfirm) {
      const orchestratorResult: OrchestratorStateUpdate = {
        messages: [
          ...state.messages,
          new AIMessage('Please confirm the details.'),
        ],
        previousIntent: state.intent,
        repeatCount: 0,
        labels: [],
        pendingConfirm: hasPendingConfirm,
        ragSources: [],
        retrievalMeta,
        promptBinding: mainPromptBinding,
        promptBindings,
        maxIterationsReached,
        answerPlan: answerPlanMeta,
        flowState: finalizeFlowState(flowAccumulator, targetFlowType, {
          forceStep: 'CONFIRMING',
        }),
        contextState: nextContextState,
      };
      return orchestratorResult;
    }

    // 知识补充：两条入口共用同一份预取结果
    //   1. 强制检索（业务意图 + 信息类问题）：追加到输出，与工具事实并存
    //   2. 旧知识兜底（所有 Agent 都说不在范围）：替换输出
    let finalOutputs = agentOutputs;
    // 有界等待：检索比 Agent 慢时按 readPrefetchWaitMs() 预算（默认 3500ms）等待，超时按「0 候选」继续。
    // 否则工具类问题会被检索/改写拖成串行，p95 超预算（见 await-with-timeout.ts）。
    const prefetched = ragPrefetch
      ? await awaitWithTimeout<RetrievedChunk[]>(
          ragPrefetch,
          readPrefetchWaitMs(),
          [],
        )
      : null;
    const prefetchedRag = prefetched?.value ?? null;
    if (prefetched?.timedOut) {
      retrievalMeta = { attempted: true, skipReason: null, timedOut: true };
      logger.warn(
        `[orchestrator] rag prefetch timed out after ${readPrefetchWaitMs()}ms, continue without knowledge`,
      );
    }
    const forcedKnowledgeAvailable = (prefetchedRag?.length ?? 0) > 0;
    // 拒绝话术 / Agent 报错 = 没有可用事实 → KB 替换；有工具事实 → 只追加。
    const noUsableFacts = shouldUseKnowledgeFallback(agentOutputs);
    const keepAgentOutputs = forcedKnowledgeAvailable && !noUsableFacts;
    const legacyKnowledgeFallback =
      !!ragRetrievalService && ragSources.length === 0 && noUsableFacts;

    if (
      !directTransferReason &&
      ragRetrievalService &&
      ragSources.length === 0 &&
      (forcedKnowledgeAvailable || legacyKnowledgeFallback)
    ) {
      try {
        const baseKnowledgeOptions = {
          queryRewriteService,
          prefetchedResults: prefetchedRag ?? undefined,
        };
        if (keepAgentOutputs) {
          // 补充知识：工具事实已可回答，不运行知识库必答计划/覆盖闸门，
          // 沿用无计划 RAG prompt；补充失败只撤下补充内容，不升级转人工。
          const knowledge = await generateKnowledgeAnswer(
            state,
            llmConfig,
            ragRetrievalService,
            null,
            baseKnowledgeOptions,
            nextContextState,
          );
          answerPlanMeta = knowledge.answerPlan ?? answerPlanMeta;
          if (knowledge.answer !== null && knowledge.ragSources.length > 0) {
            finalOutputs = [
              ...agentOutputs,
              { label: 'rag', content: knowledge.answer },
            ];
            ragSources = knowledge.ragSources;
            logger.log(
              `[orchestrator] knowledge forced retrieval used: sources=${ragSources.length}`,
            );
          } else if (knowledge.failClosedReason) {
            logger.warn(
              `[orchestrator] knowledge supplement withheld: reason=${knowledge.failClosedReason}`,
            );
          }
        } else {
          const ragResult = await handleRagQuery(
            state,
            llmConfig,
            ragRetrievalService,
            null,
            { ...baseKnowledgeOptions, ...answerScopeServices },
            nextContextState,
          );
          const lastMessage =
            ragResult.messages?.[ragResult.messages.length - 1];
          const ragContent =
            typeof lastMessage?.content === 'string' ? lastMessage.content : '';
          // 覆盖闸门 fail-closed：即使没有可引用来源，也要把转人工信号带出去。
          if (ragResult.transferToHuman) {
            hasTransferRequest = true;
            directTransferReason =
              ragResult.transferReason || 'coverage_gate_degraded';
            answerPlanMeta = ragResult.answerPlan ?? answerPlanMeta;
          }
          if ((ragResult.ragSources?.length ?? 0) > 0 && ragContent) {
            // 拒绝话术 / Agent 报错 → 没有可用事实，KB 答案替换
            finalOutputs = [{ label: 'rag', content: ragContent }];
            // Agent 说「我做不了，转人工」只是因为它没有答案；KB 已经给出
            // 可用回答时，这个转人工标记必须一起撤销，否则服务端会用离线
            // 留言话术把刚生成的答案覆盖掉（r15/r67 的端到端失败就是这条）。
            hasTransferRequest = false;
            directTransferReason = '';
            ragSources = ragResult.ragSources ?? [];
            answerPlanMeta = ragResult.answerPlan ?? answerPlanMeta;
            if (ragResult.transferToHuman) {
              hasTransferRequest = true;
              directTransferReason =
                ragResult.transferReason || 'coverage_gate_degraded';
            }
            logger.log(
              `[orchestrator] knowledge fallback used: sources=${ragSources.length}`,
            );
          }
        }
      } catch (err: any) {
        logger.warn(
          `[orchestrator] knowledge fallback failed: ${err?.message ?? err}`,
        );
      }
    }

    let finalContent = await synthesizeAnswers(
      llmConfig,
      finalOutputs,
      userInput,
      state.userMemory,
      logger,
      {
        // 合成读到的是工具事实合并后的最新状态，否则本轮 couponId 会丢。
        contextState: nextContextState,
        pendingConfirm: state.pendingConfirm,
        rollingSummary: state.rollingSummary,
      },
    );

    // 触顶且这一轮没有拿到任何可用文本 → 在兜底句后追加固定说明。
    // 若有 agent 正常产出了回答，则不打扰用户，只在 trace/指标里留痕。
    const hasUsableText = finalOutputs.some(
      (output) =>
        output.success !== false &&
        typeof output.content === 'string' &&
        output.content.trim().length > 0,
    );
    if (maxIterationsReached && !hasUsableText) {
      const notice =
        detectLanguage(synthesizeInput) === 'en'
          ? MAX_ITERATIONS_NOTICE.en
          : MAX_ITERATIONS_NOTICE.zh;
      finalContent = `${finalContent}\n\n${notice}`;
    }

    // 工具侧判定转人工（agent 返回 [TRANSFER_TO_HUMAN]）也要记一条 transfer 事件。
    // 否则按 reason 统计转人工来源时，这条出口是黑洞 —— 只有 chat.done 能看到
    // transferred=true，却不知道是谁触发的（#89 AC-5 覆盖所有出口）。
    if (hasTransferRequest) {
      emitStage('transfer', { source: 'agent', reason: 'agent_request' });
    }

    const turnFailure = evaluateTurnFailure({
      userInput: synthesizeInput,
      outputs: finalOutputs,
      ragSourceCount: ragSources.length,
      hasAgentError,
    });
    if (turnFailure.failed) {
      logger.warn(
        `[orchestrator] turn failed: reason=${turnFailure.reason}, intent=${state.intent}`,
      );
    }

    const orchestratorResult: OrchestratorStateUpdate = {
      messages: [...state.messages, new AIMessage(finalContent)],
      previousIntent: state.intent,
      labels: [],
      pendingConfirm: null,
      transferToHuman: hasTransferRequest, // 第二条转人工路径：某个 agent 结果带 forceTransfer（工具侧判定要转）
      // 没有这个字段的话，服务端只能记成 'unknown'，转人工原因分布就会多出一个黑洞
      transferReason: hasTransferRequest
        ? directTransferReason || 'agent_request'
        : '',
      repeatCount: nextRepeatCount(
        state,
        turnFailure.failed,
        hasTransferRequest,
      ),
      ragSources,
      retrievalMeta,
      promptBinding: mainPromptBinding,
      promptBindings,
      maxIterationsReached,
      answerPlan: answerPlanMeta,
      // 转人工的结果仍保留原流程数据，方便人工接手时看到用户填到哪一步。
      flowState: hasTransferRequest
        ? preserveFlowState(state)
        : finalizeFlowState(flowAccumulator, targetFlowType),
      contextState: nextContextState,
    };

    // debug=true 时写入执行流水线追踪数据
    if (state.debug && debugAgents) {
      orchestratorResult.debugInfo = {
        embedding: state.debugInfo?.embedding ?? {
          method: '',
          rawTop5: [],
          dedupedLabels: [],
        },
        execution: {
          executionOrder,
          agents: debugAgents,
        },
      };
    }

    return orchestratorResult;
  };

  return async (
    state: typeof AgentState.State,
  ): Promise<OrchestratorStateUpdate> => {
    const update = await runOrchestratorNode(state);
    return {
      transferToHuman: false,
      transferReason: '',
      ...update,
    };
  };
};
