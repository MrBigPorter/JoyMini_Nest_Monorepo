/**
 * 指标维度与意图的中文展示。
 *
 * 数据库存内部 code（`INTENT_CLASS` / `tool` / `order`），页面直出会让运营
 * 看到 `INTENT_CLASS:tool` 这种不可读的组合。这里只做展示层映射：
 * 已知 code 翻译，未知值原样回退，保证新意图上线时页面不会显示空白。
 */

const DIMENSION_LABELS: Record<string, string> = {
  ALL: '全部',
  INTENT: '意图',
  INTENT_CLASS: '意图类型',
};

const INTENT_CLASS_LABELS: Record<string, string> = {
  knowledge: '知识型',
  tool: '工具型',
  unknown: '未识别',
};

/** 与 `apps/api/src/client/ai-customer/ai-customer.module.ts` 的意图清单保持一致。 */
const INTENT_LABELS: Record<string, string> = {
  order: '订单',
  wallet: '钱包',
  coupon: '优惠券',
  flow: '流程',
  user: '用户',
  product: '商品',
  'lucky-draw': '抽奖',
  kyc: '实名认证',
  rag: '知识检索',
  general: '通用',
  mixed: '混合',
};

/** 意图 code → 中文；未知值原样返回。 */
export function aiIntentLabel(intent?: string | null): string {
  if (!intent) return '—';
  return INTENT_LABELS[intent] ?? intent;
}

/**
 * 指标维度 → `维度:取值`；`ALL` 一律显示「全部」。
 * 未知维度或取值原样回退，不隐藏原始信息。
 */
export function aiMetricDimensionLabel(
  dimension: string,
  dimensionValue: string,
): string {
  if (dimension === 'ALL') return '全部';
  const dimensionText = DIMENSION_LABELS[dimension] ?? dimension;
  const valueText =
    dimension === 'INTENT_CLASS'
      ? (INTENT_CLASS_LABELS[dimensionValue] ?? dimensionValue)
      : dimension === 'INTENT'
        ? (INTENT_LABELS[dimensionValue] ?? dimensionValue)
        : dimensionValue;
  return `${dimensionText}:${valueText}`;
}
