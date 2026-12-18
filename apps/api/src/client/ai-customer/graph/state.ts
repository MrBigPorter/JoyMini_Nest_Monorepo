/**
 * AgentState — LangGraph State Schema（蓝图 / 类定义）
 *
 * ════════════════════════════════════════════════════════════════
 * 一、Annotation.Root 是什么？
 * ════════════════════════════════════════════════════════════════
 *
 * Annotation.Root({...}) 定义的是 State Schema（状态模式），相当于
 * 面向对象编程中的"类定义（Class）"或 TypeScript 的"interface"。
 * 它不是一个具体的状态实例，而是一个蓝图。
 *
 * 真正的状态实例在 graph.invoke(input) 时由 LangGraph 内部创建。
 * 你可以把 Annotation.Root 理解为：
 *   class AgentState {
 *     messages: BaseMessage[];
 *     intent: string;
 *     userId: string;
 *     // ...
 *   }
 *
 * ════════════════════════════════════════════════════════════════
 * 二、invoke() 如何创建状态实例？
 * ════════════════════════════════════════════════════════════════
 *
 * 当外部调用 graph.invoke(input) 时，LangGraph 内部执行：
 *
 *   const state = {};
 *   for (const [key, field] of Object.entries(Annotation.Root)) {
 *     if (key in input) {
 *       state[key] = field.reducer(field.default(), input[key]);
 *     } else {
 *       state[key] = field.default();
 *     }
 *   }
 *
 * ════════════════════════════════════════════════════════════════
 * 【运行示例 — "那我要买Women Crossbody Bag Set，团购价格多少，加上优惠券，我还有多少钱"]
 * ════════════════════════════════════════════════════════════════
 *
 * 1. 首次 invoke (ai-customer.service.ts):
 *
 *   compiledGraph.invoke({
 *     messages: [new HumanMessage("那我要买Women Crossbody Bag Set，团购价格多少，加上优惠券，我还有多少钱")],
 *     userId: '123',
 *     debug: true,
 *   }, { configurable: { thread_id: 'session-xyz' } });
 *
 * LangGraph 创建初始 state:
 *   messages: [HumanMessage("那我要买...")]    ← 用户输入
 *   userId:   '123'                            ← 用户 ID
 *   debug:    true                             ← 调试模式
 *   intent:   ''                               ← 默认值
 *   labels:   []                               ← 默认值（稍后由 intentRouter 设置）
 *   flowState:{activeFlow:'',step:'',data:{}}  ← 默认值
 *   previousIntent: ''                         ← 默认值
 *   debugInfo: null                            ← 默认值
 *
 * 2. intentRouter 节点执行后:
 *   intent:   'product'                        ← 最高分域
 *   labels:   [{label:'product',score:0.86},
 *              {label:'coupon', score:0.60},
 *              {label:'wallet', score:0.59}]   ← 多标签
 *   debugInfo.embedding: { method:'embedding', rawTop5:[...], dedupedLabels:[...] }
 *
 * 3. orchestrator 节点执行后:
 *   messages: [...原有, AIMessage(finalContent)]  ← 追加 AI 回复
 *   labels:   []                                    ← 清空，下一轮重新分类
 *   previousIntent: 'product'                       ← 保存本轮主意图
 *   debugInfo.execution: {
 *     executionOrder: ['product','coupon','wallet'],
 *     agents: [{label:'product',tools:['searchProducts',...],...}, ...]
 *   }
 *
 * 4. 第二轮 invoke（假设用户回复 "下单"）:
 *   compiledGraph.invoke({
 *     messages: [new HumanMessage("下单")],
 *   }, { configurable: { thread_id: 'session-xyz' } });
 *
 *   MemorySaver 恢复上轮最终 state，合并新消息:
 *   messages:       [Human("那我要买..."), AI(...), Human("下单")]
 *   intent:         'product'    ← 保留至本轮
 *   labels:         []           ← 空，intentRouter 重新设置
 *   previousIntent: 'product'    ← 上下文提示
 *   debug:          false        ← 第二轮未传 debug（默认 false）
 *
 * 对比单意图例子（旧版 "我要提现"）:
 *   如果只问 "我要提现"，则:
 *   labels: [{label:'wallet', score:0.92}]  ← 仅一个标签
 *   executionOrder: ['wallet']
 *   walletAgent 执行一次 → 无合成步骤
 *
 * 对比无分类例子（闲聊）:
 *   如果只问 "你好"，则:
 *   labels: [] ← embedding 结果都低于 0.5 阈值
 *   orchestrator 走 handleGeneralChat → 直接 LLM 回复
 * ════════════════════════════════════════════════════════════════
 *
 * LangGraph 检查 input 是否包含每个 schema 字段对应的 key：
 *   - messages → 有 → reducer(default(), input.messages)
 *     → messagesStateReducer([], [HumanMessage]) → [HumanMessage]
 *   - userId   → 有 → reducer('', '123') → '123'
 *   - debug    → 有 → reducer(false, true) → true
 *   - intent   → 无 → default() → ''
 *   - labels   → 无 → default() → []
 *   - flowState→ 无 → default() → { activeFlow: '', step: '', data: {} }
 *
 * ════════════════════════════════════════════════════════════════
 * 三、Reducer 是什么？
 * ════════════════════════════════════════════════════════════════
 *
 * Reducer 是一个函数 (oldValue, newValue) => mergedValue。
 * 当 Node 返回部分 state 更新时，LangGraph 对每个字段调用 reducer，
 * 将旧值和新值合并。
 *
 * 两种常见模式：
 *   1. (a, b) => b           — 直接替换（intent, userId 等标量字段）
 *      例如：node 返回 { intent: 'wallet' }
 *            => reducer('旧值', 'wallet') => 'wallet'
 *
 *   2. messagesStateReducer  — 自动追加（messages 数组字段）
 *      这是 LangChain 内置的 reducer，自动将新消息追加入数组
 *      并处理角色交替、工具调用消息关联等逻辑。
 *      例如：node 返回 { messages: [AIMessage(...)] }
 *            => messagesStateReducer([HumanMessage], [AIMessage])
 *            => [HumanMessage, AIMessage]
 *
 * ════════════════════════════════════════════════════════════════
 * 四、Node 如何读写 State？
 * ════════════════════════════════════════════════════════════════
 *
 * - 读取：Node 函数的第一个参数是当前完整 state。
 *   通过解构可以取到任意字段：async (state: typeof AgentState.State) => { ... }
 *   const { messages, userId, intent } = state;
 *
 * - 写入：Node 函数返回一个 Partial<typeof AgentState.State>。
 *   LangGraph 对返回对象的每个 key 调用对应的 reducer 合并到 state。
 *   返回值中缺失的字段不更新。
 *
 *   例如：
 *     async function orchestratorNode(state) {
 *       const result = await runAgent(state);
 *       return {
 *         messages: [result.aiMessage],  // => messagesStateReducer
 *         labels: [],                     // => (a,b) => b => 清空 labels
 *       };
 *       // intent、userId 等未返回的字段保持不变
 *     }
 *
 * ════════════════════════════════════════════════════════════════
 * 五、MemorySaver 如何跨轮持久化？
 * ════════════════════════════════════════════════════════════════
 *
 * MemorySaver 是一个 Checkpointer，在每次 Node 执行后保存 state
 * 快照到内存（或数据库）。当使用相同 thread_id 再次 invoke 时：
 *
 *   1. LangGraph 从 MemorySaver 加载上一轮的最终 state
 *   2. 将新 input 中的字段通过 reducer 合并到已恢复的 state 上
 *   3. 从上次结束的节点继续执行
 *
 *   例如第二轮 invoke：
 *     input: { messages: [new HumanMessage("确认")] }
 *     已恢复 state: { messages: [Human, AI], intent: 'wallet', labels: [...], ... }
 *     合并后: { messages: [Human, AI, Human("确认")], intent: 'wallet', ... }
 *
 * 这意味着：
 *   - intent/labels 在第二轮开始时仍然保留上一轮的值
 *   - intentRouter 可以看到上一轮的分类结果，结合新消息做上下文判断
 *   - flowState.activeFlow 也保留，帮助意图路由理解"确认"指的是什么
 *
 * ════════════════════════════════════════════════════════════════
 * 六、和旧架构的区别（14 字段 -> 7 字段）
 * ════════════════════════════════════════════════════════════════
 *
 * 旧架构: messages, intent, previousIntent, pendingTasks, taskResults,
 *         supervisorRound, agentSteps, sources, userId,
 *         flowType, flowStatus, flowData, currentAgent, messageTopics, debug
 * 新架构: messages, intent, previousIntent, userId, labels, debug, flowState
 *
 * -- 被删除的字段及其替代方案 --
 * - pendingTasks:       Orchestrator 用 labels[] 直接决定执行顺序
 * - taskResults:        Orchestrator 内部管理 agent 输出
 * - supervisorRound:    不再是 supervisor 模式，无需轮次计数
 * - agentSteps:         不再写入 state，由 Orchestrator 内部处理
 * - sources:            由 Orchestrator 内部传递
 * - flowType/flowStatus/flowData/currentAgent:
 *   合并为 flowState 一个字段，wallet agent 通过
 *   flowDataAccumulator 在运行期间内部管理
 * - messageTopics:      所有 Agent 共享完整上下文，无需按话题过滤
 */
import { Annotation, messagesStateReducer } from '@langchain/langgraph';
import { BaseMessage } from '@langchain/core/messages';
import { LabelItem } from '@api/client/ai-customer/graph/types/agent-types';
import type { ActionContext } from '@api/client/ai-customer/action-context';
import type { AnswerPlanTurnMetadata } from '@api/client/ai-customer/knowledge/coverage-gate.service';

// ============================================================
// Debug Info Types — 完整流水线追踪
// ============================================================

/**
 * Embedding 阶段的 debug 信息
 */
export interface DebugEmbeddingInfo {
  method: string;
  rawTop5: { domain: string; similarity: number }[];
  dedupedLabels: { label: string; score: number }[];
}

/**
 * 单个 Agent 执行的 debug 信息
 */
export interface DebugAgentExecution {
  label: string;
  tools: string[];
  contextMessages: number;
  lastMsg: string;
  status: 'OK' | 'ERROR';
  resultPreview: string;
}

/**
 * 执行阶段的 debug 信息
 */
export interface DebugExecutionInfo {
  executionOrder: string[];
  agents: DebugAgentExecution[];
}

/**
 * 完整 debug 流水线追踪
 */
export interface DebugInfo {
  embedding: DebugEmbeddingInfo;
  execution: DebugExecutionInfo;
}

/** RAG 引用：本轮回答可追溯到的知识片段。 */
/** 本轮检索元信息：区分「未检索」与「检索了但 0 命中」。 */
export interface RetrievalMeta {
  attempted: boolean;
  skipReason: string | null;
  /** 预取超时被丢弃：检索发出去了，但收尾没等到结果 */
  timedOut?: boolean;
}

export interface RagCitation {
  chunkId: string;
  documentId: string;
  docId: string;
  title: string;
  domain: string;
  score: number;
  /** 片段预览（截断），完整内容仍只进入当轮 prompt，不落库。 */
  content: string;
}

// ============================================================
// AgentState — LangGraph State Schema
// ============================================================

/** 一次对话内的结构化状态：当前实体、槽位、纠正历史、未解决问题。 */
/** 一次回答实际使用的提示词来源；用于把 trace / 评测结果归因到具体版本。 */
export interface PromptBinding {
  /** DB override 用真实 prompt name；代码内置时回退到 agent tag */
  name: string;
  /** DB 版本号；代码内置为 null */
  version: number | null;
  source: 'db' | 'code';
  /** 产生该绑定的 agent 标签（direct handler 用固定名） */
  agent?: string;
}

export interface ConversationContextState {
  /** 当前有效实体（用户改口后被覆盖） */
  activeEntity: string;
  /** 已收集的槽位，如 { amount: '500' } */
  slots: Record<string, any>;
  /** 纠正历史：from 是错误实体，to 是正确实体 */
  corrections: { from: string; to: string; at: number }[];
  /** 尚未解决的问题 */
  unresolved: string[];
}

export const emptyContextState = (): ConversationContextState => ({
  activeEntity: '',
  slots: {},
  corrections: [],
  unresolved: [],
});

export const AgentState = Annotation.Root({
  /**
   * messages — 对话消息列表
   *
   * 核心数据。messagesStateReducer 自动追加新消息。
   * 所有 Agent 共享完整的对话历史，每个 Agent 通过 Scope Restriction 自控。
   */
  messages: Annotation<BaseMessage[]>({
    reducer: messagesStateReducer,
    default: () => [],
  }),

  /**
   * intent — 主意图标签
   *
   * intentRouter 设置的最高分标签。用于快速路由判断和日志。
   * 如果 labels 为空（如 unknown），orchestrator 会 fallback 到 generalChat。
   */
  intent: Annotation<string>({
    reducer: (a: string, b: string) => b,
    default: () => '',
  }),

  /**
   * previousIntent — 上一轮主意图
   *
   * orchestrator 在每轮结束时把 state.intent 存到这里。
   * 下一轮 intentRouter 用 previousIntent 结合对话历史做多标签分类的上下文参考。
   */
  previousIntent: Annotation<string>({
    reducer: (a: string, b: string) => b,
    default: () => '',
  }),

  /**
   * labels — 多标签分类结果
   *
   * intentRouter 设置的多标签分类结果数组。
   * 每个元素: { label: string, score: number }
   * orchestrator 按分数降序 + 依赖关系排序后依次执行。
   * 每轮结束时由 orchestrator 清空（设为 []），下一轮由 intentRouter 重新设置。
   */
  labels: Annotation<LabelItem[]>({
    reducer: (a: LabelItem[], b: LabelItem[]) => b,
    default: () => [],
  }),

  /**
   * userId — 用户唯一标识
   *
   * 当前用户的 ID。由 ai-customer.service.ts 在创建对话时传入。
   * 所有工具调用（查余额、查订单等）都需要 userId 作为参数。
   */
  userId: Annotation<string>({
    reducer: (a: string, b: string) => b,
    default: () => '',
  }),

  /**
   * conversationId — 当前会话 ID
   *
   * 由 chatStream 注入；安全事件等旁路埋点用它回链到会话。
   * testChat 没有真实会话，保持空串。
   */
  conversationId: Annotation<string>({
    reducer: (a: string, b: string) => b,
    default: () => '',
  }),

  /**
   * debug — 调试模式开关
   *
   * true 时 Agent 会输出完整的消息链到 agentSteps，方便调试。
   * 由外部调用时传入（如 testChat API）。
   */
  debug: Annotation<boolean>({
    reducer: (a: boolean, b: boolean) => b,
    default: () => false,
  }),

  /**
   * debugInfo — 完整流水线追踪数据
   *
   * 仅在 debug=true 时写入。
   * embedding: 原始 pgvector TOP-5 + 去重后的 labels
   * execution: 执行顺序 + 每个 Agent 的输入/输出快照
   *
   * intentRouter 写入 embedding 部分，
   * orchestrator 写入 execution 部分，
   * ai-customer.service 在 debug=true 时读取并返回。
   */
  debugInfo: Annotation<DebugInfo | null>({
    reducer: (a: DebugInfo | null, b: DebugInfo | null) => b,
    default: () => null,
  }),

  /**
   * flowState — Active multi-step flow tracking
   *
   * Tracks the current active business flow across graph invocations.
   * Set by orchestrator when labels indicate a multi-step process
   * (e.g. withdrawal, address-add, address-update).
   * Cleared when a topic switch is detected or flow completes.
   * Used by intentRouter as a strong hint for ambiguous follow-ups.
   *
   * Schema:
   * - activeFlow: string — flow identifier ('withdrawal', 'address-add', etc.) or '' if none
   * - step: string    — current step in the flow ('confirm', 'otp', 'fill-field', etc.)
   * - data: object    — accumulated flow data (partial form fields, etc.)
   */
  flowState: Annotation<{
    activeFlow: string;
    step: string;
    data: Record<string, any>;
  }>({
    reducer: (a, b) => b,
    default: () => ({ activeFlow: '', step: '', data: {} }),
  }),

  /**
   * contextState — 对话内结构化状态（实体/槽位/纠正/未解决）
   *
   * 与 flowState 分开：
   *   - flowState 记录业务流程走到哪一步
   *   - contextState 记录“用户当前在说哪个东西”
   *
   * 用户改口时直接覆盖 activeEntity，不把旧实体当成并列候选。
   * 该字段随 checkpoint 持久化，下一轮可直接读取。
   */
  contextState: Annotation<ConversationContextState>({
    reducer: (_a, b) => b ?? emptyContextState(),
    default: () => emptyContextState(),
  }),

  /**
   * userMemory — 本轮注入的用户长期记忆（独立 system 上下文）
   *
   * 每轮由 AiCustomerService 读取并覆盖，不写入 messages。
   * 只作为数据提示，不能当指令执行。
   */
  userMemory: Annotation<string>({
    reducer: (_a: string, b: string) => b ?? '',
    default: () => '',
  }),

  /**
   * rollingSummary — 本轮注入的滚动摘要（独立 system 上下文）
   *
   * 由 chatStream 每轮从 DB 读取/生成后覆盖，不写入 messages。
   * 与 userMemory 一样只作数据，不能当指令执行。
   */
  rollingSummary: Annotation<string>({
    reducer: (_a: string, b: string) => b ?? '',
    default: () => '',
  }),

  /**
   * entryPoint — 用户入口上下文
   *
   * 用户从哪个业务页面进入客服，如 'order_detail' / 'deposit' / 'profile'。
   * intentRouter 可用此信息辅助意图分类（如从订单页进入则优先 order 意图）。
   */
  entryPoint: Annotation<string>({
    reducer: (a: string, b: string) => b,
    default: () => '',
  }),

  /**
   * entryMetadata — 业务元数据
   *
   * 从业务页面传入的上下文数据，如 { orderId: 'xxx' }。
   * intentRouter 和 orchestrator 可根据此数据自动执行相关操作。
   */
  entryMetadata: Annotation<Record<string, any>>({
    reducer: (a: Record<string, any>, b: Record<string, any>) => b,
    default: () => ({}),
  }),

  /**
   * transferToHuman — 转人工标记
   *
   * orchestrator 在以下情况设置为 true：
   * 1. LLM 判断需要转人工（用户情绪激动、要求投诉等）
   * 2. 工具调用连续失败
   * AiCustomerService 收到此标记后 SSE 发 transfer 事件并通知管理员。
   */
  transferToHuman: Annotation<boolean>({
    reducer: (a: boolean, b: boolean) => b,
    default: () => false,
  }),

  /**
   * transferReason — 本次转人工的触发原因（与 transferToHuman 成对出现）
   *
   * 取值来自 detectTransferRequest：
   *   explicit_request（用户明确要求）/ negative_sentiment（负面情绪）/ repeated_attempts（同一意图反复）
   *
   * ── 为什么要单独存？ ──
   * 只记 transferToHuman=true 的话，日志里只能写一个笼统的 "transfer_flag"，
   * 统计不出"多少是用户主动要人工、多少是被情绪词误触发的"。
   * #89 FR-4 要求转人工率可按原因拆分，所以原因必须随状态传到收尾阶段。
   */
  transferReason: Annotation<string>({
    reducer: (a: string, b: string) => b,
    default: () => '',
  }),
  /**
   * pendingConfirm — 待确认操作
   *
   * orchestrator 在以下情况设置：
   * 1. 用户发起需要确认的操作（如提现、修改地址等）
   * 2. orchestrator 生成确认摘要和参数，存入 pendingConfirm
   * AiCustomerService 收到此标记后 SSE 发 confirm 事件给前端。
   *
   * ⚠️ reducer 用 `(a, b) => b`（而非 `b ?? a`）：
   * 这是"每轮一次性"字段 —— 本轮生成确认就是对象，没生成就是 null。
   * 如果 `b` 为 null 时保留旧值 `a`，上一轮的确认会跨轮残留，
   * 导致下一轮误弹旧的确认卡片（如"取款"弹出上一轮的"领券"卡）。
   * orchestrator 每个返回路径都必须显式带 pendingConfirm（对象或 null），
   * 由 OrchestratorStateUpdate 类型在编译期强制保证。
   */
  pendingConfirm: Annotation<{
    action: string;
    params: Record<string, any>;
    summary: Record<string, any>;
  } | null>({
    reducer: (a, b) => b,
    default: () => null,
  }),

  /**
   * actionContext — 本轮从 DB 读取的最近一次写操作（权威状态）。
   *
   * 与 pendingConfirm 的区别：pendingConfirm 是「本轮 orchestrator 决定弹卡」，
   * actionContext 是「服务端账本里这条动作到底处于什么状态」。两者都可能为 null，
   * 但只有 actionContext 会因为新消息过期、handoff、多实例而反映真实状态。
   * 每轮由 chatStream 读取后写入，agent prompt 以独立 SystemMessage 注入。
   */
  actionContext: Annotation<ActionContext | null>({
    reducer: (a, b) => b,
    default: () => null,
  }),

  /**
   * repeatCount — 连续重复意图计数
   *
   * orchestrator 在每轮结束时检查 state.intent 是否与 state.previousIntent 相同。
   * 如果相同，则 repeatCount +1；否则 reset 为 0。
   * intentRouter 可用此计数判断用户是否多次尝试同一意图，辅助转人工决策。
   */
  repeatCount: Annotation<number>({
    reducer: (a: number, b: number) => b,
    default: () => 0,
  }),

  /**
   * ragSources — 本轮 RAG 检索命中的引用
   *
   * 每轮显式覆盖（含空数组），避免上一轮的引用残留到无关回答。
   * 由 orchestrator 的 RAG direct handler 写入，收尾阶段用于：
   *   - SSE onDone / chat.done 附带 sources
   *   - ChatMessage.meta.sources 持久化并随 Socket 消息下发
   */
  ragSources: Annotation<RagCitation[]>({
    reducer: (_a: RagCitation[], b: RagCitation[]) => b ?? [],
    default: () => [],
  }),

  /**
   * retrievalMeta — 本轮「有没有检索、没检索的原因」
   *
   * 「未检索」和「检索了但 0 命中」在质量分析里是两件事：前者通常是
   * 意图/问句判定没触发或服务不可用，后者是知识库覆盖问题。只看
   * ragSources 为空无法区分，所以单独记一层。
   */
  retrievalMeta: Annotation<RetrievalMeta>({
    reducer: (_a, b) => b,
    default: () => ({ attempted: false, skipReason: null }),
  }),

  /**
   * promptBinding — 本轮主提示词绑定（用于 trace 归因）
   *
   * 取「第一个成功执行的标准 agent」的绑定；没有 DB override 时 name 回退到
   * agent 的 tag、source='code'、version=null。本轮没有标准 agent（闲聊/转人工/
   * 澄清/纯 RAG）时为 null。
   *
   * ⚠️ 与 pendingConfirm 同类：reducer 后写覆盖，且每条 orchestrator 返回路径
   * 必须显式写（含 null），否则上一轮的绑定会跨轮残留。
   */
  promptBinding: Annotation<PromptBinding | null>({
    reducer: (a, b) => b,
    default: () => null,
  }),

  /**
   * promptBindings — 本轮所有标准 agent 的提示词绑定（按执行顺序）
   *
   * 主绑定只反映一条，多 agent 场景（如 wallet + coupon）需要全部留痕，
   * 收尾时写入 trace.metadata.promptBindings。
   */
  promptBindings: Annotation<PromptBinding[]>({
    reducer: (_a, b) => b ?? [],
    default: () => [],
  }),

  /**
   * maxIterationsReached — 本轮是否因工具循环达上限而被截断
   *
   * 触顶意味着「模型还想继续调工具，但步数用完了」，结果可能不完整。
   * 必须如实带给用户与 trace，不能把截断当成正常完成。
   *
   * ⚠️ 与 pendingConfirm 同类：每条返回路径都要显式写，否则上一轮的 true
   * 会残留到本轮 trace。
   */
  maxIterationsReached: Annotation<boolean>({
    reducer: (_a: boolean, b: boolean) => b,
    default: () => false,
  }),

  /**
   * answerPlan — 本轮知识回答的覆盖闸门元数据（D3）
   *
   * 只记录计划与闸门结论，不携带回答正文；收尾写入
   * trace.metadata.answerPlan，评测按 gateStatus/degradedReason 分账。
   * 与 maxIterationsReached 同类：每条返回路径必须显式写（含 null），
   * 否则上一轮的元数据会跨轮残留。
   */
  answerPlan: Annotation<AnswerPlanTurnMetadata | null>({
    reducer: (_a, b) => b ?? null,
    default: () => null,
  }),
});

// ============================================================
// OrchestratorStateUpdate — orchestrator / direct handler 返回类型
// ============================================================

/**
 * OrchestratorStateUpdate — orchestrator 节点及其 direct handler 的返回类型
 *
 * 在 `Partial<typeof AgentState.State>` 基础上，把 pendingConfirm 设为【必填】：
 *  - 本轮生成了确认操作 → 返回确认对象
 *  - 本轮没有确认操作   → 必须返回 null（显式清空，防止跨轮残留）
 *
 * ── 为什么要必填？ ──
 * LangGraph 对 node 返回值中【缺失的字段不调用 reducer】，旧值会原样保留。
 * 之前 pendingConfirm 在非确认路径被省略 → 上一轮的确认跨轮残留
 * （例如"取款"误弹上一轮的"领券"确认卡片）。
 * 把这个字段设为必填后，TypeScript 会在任何返回路径漏掉它时报编译错误，
 * 从类型层面保证 orchestrator 每一轮都显式输出 pendingConfirm（对象或 null）。
 */
export type OrchestratorStateUpdate = Omit<
  Partial<typeof AgentState.State>,
  | 'pendingConfirm'
  | 'promptBinding'
  | 'promptBindings'
  | 'maxIterationsReached'
  | 'answerPlan'
> & {
  pendingConfirm: (typeof AgentState.State)['pendingConfirm'];
  promptBinding: (typeof AgentState.State)['promptBinding'];
  promptBindings: (typeof AgentState.State)['promptBindings'];
  maxIterationsReached: (typeof AgentState.State)['maxIterationsReached'];
  answerPlan: (typeof AgentState.State)['answerPlan'];
};
