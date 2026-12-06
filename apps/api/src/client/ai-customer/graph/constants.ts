/**
 * AI Customer Graph — Shared Constants
 */

/**
 * Maximum iterations for ReAct agent loops.
 *
 * 3 轮对钱包流程不够：KYC + 余额 + 渠道 + flowData + applyWithdraw
 * 至少需要 4~5 轮；第 3 轮就停会让模型还没弹卡就被截断。
 * 6 轮仍能防止失控循环。
 */
export const MAX_ITERATIONS = 6;

/**
 * 发给模型的历史消息 token 预算默认值（按字符数近似，1 token ≈ 2.5 chars）。
 * 完整上下文预算由 CONTEXT_BUDGET_PROFILES 按分段控制；这个常量保留给
 * 直接调用 trimContextToBudget 的旧路径/测试作为默认值。
 */
export const CONTEXT_TOKEN_BUDGET = 6_000;

/** 无论如何都保留的最近消息条数，避免预算估算偏低时把当前问题裁掉。 */
export const MIN_CONTEXT_MESSAGES = 6;

// ============================================================
// 滚动摘要（P2）
// ============================================================

/** 历史 token 达到 react 输入预算 75% 时后台预生成摘要。 */
export const SUMMARY_TRIGGER_RATIO = 0.75;

/** 历史 token 达到 react 输入预算 90% 时同步兜底生成。 */
export const SUMMARY_SYNC_RATIO = 0.9;

/** 单次摘要生成超时；超时即回退结构化摘要，不再重试。 */
export const SUMMARY_TIMEOUT_MS = 8_000;

/** 摘要正文硬上限（DB 列为 VarChar(1000)）。 */
export const SUMMARY_MAX_CHARS = 1_000;

/** 固定的九段标题与顺序；缺失段落填「（无）」。 */
export const SUMMARY_SECTIONS = [
  '用户目标',
  '已确认事实',
  '已完成操作',
  '未解决问题',
  '纠正记录',
  '用户偏好',
  '关键实体',
  '待确认操作',
  '引用来源',
] as const;

export type SummarySection = (typeof SUMMARY_SECTIONS)[number];

/** 上下文回答路径；四条路径共用同一套估算与裁剪规则，只是预算档位不同。 */
export type ContextPath = 'react' | 'general_chat' | 'rag' | 'synthesizer';

export interface ContextBudgetProfile {
  /** 完整输入（不含输出预留）的 token 上限。 */
  inputTokenBudget: number;
  /** 预留给模型输出的 token。 */
  outputReserve: number;
  /** 估算误差安全余量；从输入预算中扣除后再分给各分段。 */
  safetyMargin: number;
  /**
   * 各分段的上限。
   * - systemAndTools：system 指令与工具定义的合计上限，参与 ReAct 超限判定。
   * - task/action：属于保护分段（不截断），数值仅作参考目标。
   * - memory/summary/history/turn：实际裁剪上限。
   */
  segmentBudgets: {
    systemAndTools: number;
    task: number;
    action: number;
    memory: number;
    summary: number;
    history: number;
    turn: number;
  };
}

/**
 * 四条回答路径的预算档位。
 *
 * 数字来自 docs/AI-joymini/125-AI客服上下文与记忆架构设计.md 的初始预算表；
 * P0 用线上真实分布校准后再调整。这里用常量而不是 env，避免部署侧漂移。
 */
export const CONTEXT_BUDGET_PROFILES: Record<
  ContextPath,
  ContextBudgetProfile
> = {
  react: {
    inputTokenBudget: 17_800,
    outputReserve: 2_000,
    safetyMargin: 1_500,
    segmentBudgets: {
      systemAndTools: 3_000,
      task: 800,
      action: 600,
      memory: 1_600,
      summary: 800,
      history: 7_000,
      turn: 2_500,
    },
  },
  general_chat: {
    inputTokenBudget: 6_700,
    outputReserve: 1_000,
    safetyMargin: 800,
    segmentBudgets: {
      systemAndTools: 500,
      task: 0,
      action: 0,
      memory: 1_600,
      summary: 800,
      history: 3_000,
      turn: 0,
    },
  },
  rag: {
    inputTokenBudget: 5_400,
    outputReserve: 2_000,
    safetyMargin: 800,
    segmentBudgets: {
      systemAndTools: 500,
      task: 0,
      action: 0,
      memory: 1_600,
      // 与 memory(1,600)+turn(2,500) 合计等于「输入预算 - 安全余量」(4,600)。
      summary: 500,
      history: 0,
      turn: 2_500,
    },
  },
  synthesizer: {
    inputTokenBudget: 5_900,
    outputReserve: 2_000,
    safetyMargin: 800,
    segmentBudgets: {
      systemAndTools: 500,
      task: 0,
      action: 0,
      memory: 1_600,
      // 与 memory(1,600)+turn(3,000) 合计等于「输入预算 - 安全余量」(5,100)。
      summary: 500,
      history: 0,
      turn: 3_000,
    },
  },
};
