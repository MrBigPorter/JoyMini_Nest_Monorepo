import { Prisma } from '@prisma/client';

/**
 * 会话流量分类（唯一落点）。
 *
 * - `simulation_support_v1`：模拟客服流量，按既有决定仍计入业务口径；
 * - `e2e_acceptance_v1`：端到端验收流量，逐行保留标记但不进业务分母；
 * - 其余（含无元数据与未知来源）：真实业务流量。
 *
 * 分类是标记白名单：未来新增验收/演示来源必须显式加在这里，不能靠猜。
 */
export const SIMULATION_TRAFFIC_SOURCE = 'simulation_support_v1';
export const E2E_ACCEPTANCE_TRAFFIC_SOURCE = 'e2e_acceptance_v1';

export type TrafficSource = 'real' | 'sim' | 'acceptance';

/** 只匹配 `aiMetadata.trafficSource = simulation_support_v1` 的会话。 */
export const SIMULATION_TRAFFIC: Prisma.ConversationWhereInput = {
  aiMetadata: {
    path: ['trafficSource'],
    equals: SIMULATION_TRAFFIC_SOURCE,
  },
};

/** 只匹配 `aiMetadata.trafficSource = e2e_acceptance_v1` 的会话。 */
export const ACCEPTANCE_TRAFFIC: Prisma.ConversationWhereInput = {
  aiMetadata: {
    path: ['trafficSource'],
    equals: E2E_ACCEPTANCE_TRAFFIC_SOURCE,
  },
};

/**
 * 排除模拟会话。
 *
 * 注意：不能用裸 `NOT { aiMetadata: { path ... } }`——aiMetadata 为 NULL 时
 * 路径比较结果是 NULL，`NOT NULL` 仍是 NULL，会把所有没有元数据的真实会话
 * 一并排除。必须显式把 NULL 元数据纳入。
 */
export const NOT_SIMULATION_TRAFFIC: Prisma.ConversationWhereInput = {
  OR: [{ aiMetadata: { equals: Prisma.AnyNull } }, { NOT: SIMULATION_TRAFFIC }],
};

/** 排除验收会话；NULL 语义同上。 */
export const NOT_ACCEPTANCE_TRAFFIC: Prisma.ConversationWhereInput = {
  OR: [{ aiMetadata: { equals: Prisma.AnyNull } }, { NOT: ACCEPTANCE_TRAFFIC }],
};

/** real = 既不是 sim 也不是 acceptance。 */
export const REAL_TRAFFIC: Prisma.ConversationWhereInput = {
  AND: [NOT_SIMULATION_TRAFFIC, NOT_ACCEPTANCE_TRAFFIC],
};

/** 业务口径 = real + sim（acceptance 排除）；即只排除验收流量。 */
export const BUSINESS_TRAFFIC: Prisma.ConversationWhereInput =
  NOT_ACCEPTANCE_TRAFFIC;

/** 把流量筛选值转成 Prisma where 片段；`all` 不附加条件。 */
export function trafficFilterFor(
  source: TrafficSource | 'all',
): Prisma.ConversationWhereInput {
  switch (source) {
    case 'sim':
      return SIMULATION_TRAFFIC;
    case 'acceptance':
      return ACCEPTANCE_TRAFFIC;
    case 'real':
      return REAL_TRAFFIC;
    default:
      return {};
  }
}

/** 标记分类：命中 sim/acceptance 标记，其余一律按真实流量处理。 */
export function trafficKindOf(aiMetadata: unknown): TrafficSource {
  const record =
    aiMetadata && typeof aiMetadata === 'object'
      ? (aiMetadata as Record<string, unknown>)
      : {};
  if (record.trafficSource === SIMULATION_TRAFFIC_SOURCE) return 'sim';
  if (record.trafficSource === E2E_ACCEPTANCE_TRAFFIC_SOURCE) {
    return 'acceptance';
  }
  return 'real';
}

/**
 * 工作表等离线样本的 source 标签归一。
 * 已知标签按标签取值，未知/缺失按真实业务流量处理（与 `trafficKindOf` 一致）。
 */
export function trafficKindOfLabel(label: unknown): TrafficSource {
  if (label === 'sim' || label === SIMULATION_TRAFFIC_SOURCE) return 'sim';
  if (label === 'acceptance' || label === E2E_ACCEPTANCE_TRAFFIC_SOURCE) {
    return 'acceptance';
  }
  return 'real';
}
