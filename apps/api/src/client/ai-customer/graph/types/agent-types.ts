/**
 * Agent 执行步骤的记录
 * 每次 agent 循环结束后，记录本次执行的统计信息
 * 用于前端展示「思考链」和调试
 */
import { BaseMessage } from '@langchain/core/messages';
import {
  AgentState,
  DebugInfo,
  RagCitation,
  RetrievalMeta,
} from '@api/client/ai-customer/graph/state';
import { LlmProviderConfig } from '@api/client/ai-customer/graph/llm-factory';
import { ToolRegistryService } from '@api/client/ai-customer/graph/tools/tool-registry.service';

export interface AgentStep {
  /** 节点名称，如 'orderAgent'、'walletAgent' */
  node: string;
  /** 本轮总共调用了几次 tool */
  totalToolCalls: number;
  /** 循环迭代次数 */
  iterations: number;
  /** 最后一次调用的 tool 信息（如果有），包含结果 */
  lastToolCall: {
    name: string;
    args: Record<string, any>;
    result?: string;
  } | null;
  /** agent 内部总消息数 */
  totalMessages: number;
  /** 该 agent 是否因工具循环触顶被截断（多 agent 轮次逐个标注） */
  maxIterationsReached?: boolean;
}

/**
 * 多标签分类结果项
 */
export interface LabelItem {
  /** 意图标签名，如 'order', 'wallet', 'coupon', 'product' 等 */
  label: string;
  /** 置信度分数 0.0-1.0 */
  score: number;
}

/**
 * Agent Node 统一返回类型
 *
 * 所有 agent node（order、wallet 等）都必须返回此形状，
 * 确保下游 answerSynthesizer 能统一消费。
 */
export interface AgentNodeOutput {
  /** Agent 生成的纯文本回答 → 按 agent 名存入 taskResults */
  taskResults: Record<string, string>;
  /** 保留原始的输入消息（而非 agent 内部消息） */
  messages: BaseMessage[];
  /** Agent 执行步骤日志 */
  agentSteps: AgentStep[];
}

/**
 * Agent Node 类型定义
 *
 * 所有 agent node（order、wallet 等）都必须实现此函数签名，
 * 确保下游 answerSynthesizer 能统一消费。
 */
export type AgentNode = (
  state: typeof AgentState.State,
) => Promise<AgentNodeOutput>;

/**
 * Agent Node 工厂类型定义
 *
 * 用于创建不同类别的 agent node（order、wallet 等）。
 * 传入 LLM 配置和工具注册表，返回对应的 agent node 函数。
 */
export type AgentNodeFactory = (
  llmConfig: LlmProviderConfig,
  registry: ToolRegistryService,
) => AgentNode;

/**
 * 测试用的 Agent Node 输出类型
 *
 * debug=true 时返回完整流水线追踪数据（DebugInfo）。
 * 包含 embedding 阶段（rawTop5、dedupedLabels）和执行阶段（executionOrder、agents）。
 */
export interface TestChatResult {
  intent: string;
  agentOutput: string;
  /** 本轮 RAG 引用（非 RAG 回答为空数组） */
  sources: RagCitation[];
  /** 本轮是否检索、未检索/0 命中的原因；老调用方不依赖此字段 */
  retrievalMeta?: RetrievalMeta;
  /** 写操作本轮生成的确认卡片；读操作/闲聊为 null */
  pendingConfirm?: Record<string, any> | null;
  /** debug=true 时返回完整流水线追踪数据 */
  debug?: DebugInfo;
  /** 传入 trace 选项且写入成功时的链路 id（评测结果 trace_id 回链用） */
  traceId?: string | null;
}
