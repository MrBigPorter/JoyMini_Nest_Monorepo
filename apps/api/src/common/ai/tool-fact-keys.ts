/**
 * 工具事实键的唯一清单（放在 common 层，供配置校验与图内抽取共用）。
 *
 * 与用户会话属性共用 `contextState.slots` 命名空间，抽取层、注入层与
 * 管理端 schema 校验都靠这份清单判断「这个键是工具写的，用户值不能覆盖」。
 * 图内 `tool-facts.ts` 从这里再导出，避免两处维护。
 */
export const TOOL_FACT_SLOT_KEYS = [
  'claimableCoupons',
  'userCoupons',
  'withdrawChannels',
  'walletBalance',
] as const;

export type ToolFactSlotKey = (typeof TOOL_FACT_SLOT_KEYS)[number];

export const TOOL_FACT_SLOT_KEY_SET: ReadonlySet<string> = new Set(
  TOOL_FACT_SLOT_KEYS,
);
