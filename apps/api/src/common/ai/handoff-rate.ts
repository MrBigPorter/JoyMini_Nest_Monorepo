import { ConversationType, Prisma } from '@prisma/client';

/** 评测/模拟流量标记；运营指标默认排除，单独计数。 */
export const SIMULATION_TRAFFIC_SOURCE = 'simulation_support_v1';

/** 运营与洞察只统计 SUPPORT/AI 会话，GROUP/DIRECT/BUSINESS 不进分母。 */
export const AI_CONVERSATION_TYPES: Prisma.EnumConversationTypeFilter = {
  in: [ConversationType.SUPPORT, ConversationType.AI],
};

/** 只匹配 aiMetadata.trafficSource = simulation_support_v1 的模拟会话。 */
export const SIMULATION_TRAFFIC: Prisma.ConversationWhereInput = {
  aiMetadata: {
    path: ['trafficSource'],
    equals: SIMULATION_TRAFFIC_SOURCE,
  },
};

/** 排除模拟会话。
 *
 * 注意：不能用裸 `NOT { aiMetadata: { path ... } }`——aiMetadata 为 NULL 时
 * 路径比较结果是 NULL，`NOT NULL` 仍是 NULL，会把所有没有元数据的真实会话
 * 一并排除。必须显式把 NULL 元数据纳入。
 */
export const NOT_SIMULATION_TRAFFIC: Prisma.ConversationWhereInput = {
  OR: [{ aiMetadata: { equals: Prisma.AnyNull } }, { NOT: SIMULATION_TRAFFIC }],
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
