import { ConversationType, Prisma } from '@prisma/client';

// 流量标记与过滤片段已收敛到 traffic-source；这里保留 re-export 以兼容既有导入。
export {
  SIMULATION_TRAFFIC_SOURCE,
  SIMULATION_TRAFFIC,
  NOT_SIMULATION_TRAFFIC,
} from './traffic-source';

/** 运营与洞察只统计 SUPPORT/AI 会话，GROUP/DIRECT/BUSINESS 不进分母。 */
export const AI_CONVERSATION_TYPES: Prisma.EnumConversationTypeFilter = {
  in: [ConversationType.SUPPORT, ConversationType.AI],
};

export interface UtcRange {
  gte: Date;
  lte: Date;
}

/**
 * 转人工率分子：窗口内真实发生转人工的 SUPPORT/AI 会话。
 * 用 transferredAt 而不是 transferReason + createdAt，避免把窗口外才转的会话算进来。
 */
export function handoffNumeratorWhere(
  range: UtcRange,
  extra?: Prisma.ConversationWhereInput,
): Prisma.ConversationWhereInput {
  return {
    ...extra,
    type: AI_CONVERSATION_TYPES,
    transferredAt: range,
    transferReason: { not: null },
  };
}

/**
 * 转人工率分母：窗口内创建、或窗口内发生转人工的 SUPPORT/AI 会话。
 * 窗口前创建、窗口内转人工的会话同时落在分子与分母，率不会 > 1。
 */
export function handoffDenominatorWhere(
  range: UtcRange,
  extra?: Prisma.ConversationWhereInput,
): Prisma.ConversationWhereInput {
  const base: Prisma.ConversationWhereInput = {
    type: AI_CONVERSATION_TYPES,
    OR: [{ createdAt: range }, { transferredAt: range }],
  };
  // extra 自身可能带 OR（模拟流量排除），不能直接 spread，否则会覆盖窗口 OR。
  return extra ? { AND: [base, extra] } : base;
}

/** 分母为 0 时返回 null（缺失），MUST NOT 返回 0。 */
export function ratioOrNull(
  numerator: number,
  denominator: number,
): number | null {
  return denominator > 0 ? Number((numerator / denominator).toFixed(3)) : null;
}
