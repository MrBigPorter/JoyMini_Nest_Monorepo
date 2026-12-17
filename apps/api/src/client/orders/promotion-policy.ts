/**
 * 优惠叠加策略真源（Executable Policy Layer）。
 *
 * 结算（checkout）与后续只读预览必须共用这里的规则和原因码，
 * 不要在 service 或文档中复制另一套口径。
 */
export const PROMOTION_POLICY = {
  /** 单次结算最多使用一张优惠券 */
  maxCouponsPerCheckout: 1,
  /** 闪购与优惠券互斥，按最终应付金额取更优方案 */
  flashSaleAndCoupon: 'mutually_exclusive_best_deal',
  /** 闪购与优惠券应付金额相同时，优先闪购并保留优惠券 */
  tieBreaker: 'flash_sale',
  /** 优惠券与金币可叠加 */
  couponAndCoins: 'stackable',
  /** 固定计算顺序：基础价 -> 闪购或优惠券 -> 金币 */
  calculationOrder: ['base_price', 'flash_sale_or_coupon', 'coins'],
} as const;

export const PROMOTION_SELECTIONS = ['flash_sale', 'coupon', 'none'] as const;
export type PromotionSelection = (typeof PROMOTION_SELECTIONS)[number];

export const PROMOTION_REASON_CODES = {
  COUPON_NOT_FOUND_OR_USED: 'COUPON_NOT_FOUND_OR_USED',
  COUPON_ALREADY_USED: 'COUPON_ALREADY_USED',
  COUPON_EXPIRED: 'COUPON_EXPIRED',
  COUPON_MIN_PURCHASE_NOT_MET: 'COUPON_MIN_PURCHASE_NOT_MET',
  FLASH_SALE_NOT_FOUND: 'FLASH_SALE_NOT_FOUND',
  FLASH_SALE_PRODUCT_MISMATCH: 'FLASH_SALE_PRODUCT_MISMATCH',
  FLASH_SALE_SESSION_NOT_ACTIVE: 'FLASH_SALE_SESSION_NOT_ACTIVE',
  FLASH_SALE_NOT_IN_PROGRESS: 'FLASH_SALE_NOT_IN_PROGRESS',
  FLASH_SALE_STOCK_INSUFFICIENT: 'FLASH_SALE_STOCK_INSUFFICIENT',
  COUPON_NOT_SELECTED_FLASH_BETTER: 'COUPON_NOT_SELECTED_FLASH_BETTER',
  COUPON_NOT_SELECTED_FLASH_EQUAL: 'COUPON_NOT_SELECTED_FLASH_EQUAL',
  FLASH_SALE_NOT_SELECTED_COUPON_BETTER:
    'FLASH_SALE_NOT_SELECTED_COUPON_BETTER',
} as const;

export type PromotionReasonCode =
  (typeof PROMOTION_REASON_CODES)[keyof typeof PROMOTION_REASON_CODES];

export interface PromotionReason {
  code: PromotionReasonCode;
  message: string;
}

export const PROMOTION_REASON_MESSAGES: Record<PromotionReasonCode, string> = {
  [PROMOTION_REASON_CODES.COUPON_NOT_FOUND_OR_USED]:
    'Invalid or already used coupon.',
  [PROMOTION_REASON_CODES.COUPON_ALREADY_USED]: 'Coupon has already been used.',
  [PROMOTION_REASON_CODES.COUPON_EXPIRED]: 'Coupon has expired.',
  [PROMOTION_REASON_CODES.COUPON_MIN_PURCHASE_NOT_MET]:
    'Order amount does not meet coupon minimum purchase requirement.',
  [PROMOTION_REASON_CODES.FLASH_SALE_NOT_FOUND]: 'Flash sale product not found',
  [PROMOTION_REASON_CODES.FLASH_SALE_PRODUCT_MISMATCH]:
    'Flash sale product mismatch',
  [PROMOTION_REASON_CODES.FLASH_SALE_SESSION_NOT_ACTIVE]:
    'Flash sale session is not active',
  [PROMOTION_REASON_CODES.FLASH_SALE_NOT_IN_PROGRESS]:
    'Flash sale is not in progress',
  [PROMOTION_REASON_CODES.FLASH_SALE_STOCK_INSUFFICIENT]:
    'Flash sale stock insufficient',
  [PROMOTION_REASON_CODES.COUPON_NOT_SELECTED_FLASH_BETTER]:
    'Coupon was not applied because the flash sale price is lower.',
  [PROMOTION_REASON_CODES.COUPON_NOT_SELECTED_FLASH_EQUAL]:
    'Coupon was not applied because the flash sale price is equal and flash sale is preferred.',
  [PROMOTION_REASON_CODES.FLASH_SALE_NOT_SELECTED_COUPON_BETTER]:
    'Flash sale was not applied because the coupon price is lower.',
};

export function promotionReason(code: PromotionReasonCode): PromotionReason {
  return { code, message: PROMOTION_REASON_MESSAGES[code] };
}

/**
 * 面向 AI 工具/说明层的策略摘要。
 * 必须从 PROMOTION_POLICY 生成，避免提示词或工具描述复制另一套口径。
 */
export function describePromotionPolicy() {
  return {
    maxCouponsPerCheckout: PROMOTION_POLICY.maxCouponsPerCheckout,
    flashSaleAndCoupon: PROMOTION_POLICY.flashSaleAndCoupon,
    tieBreaker: PROMOTION_POLICY.tieBreaker,
    couponAndCoins: PROMOTION_POLICY.couponAndCoins,
    calculationOrder: [...PROMOTION_POLICY.calculationOrder],
    rules: [
      'At most one coupon can be used per checkout.',
      'Flash sale price and coupon are mutually exclusive; the option with the lower payable amount is chosen.',
      'When flash sale and coupon produce the same payable amount, flash sale is chosen and the coupon is kept unused.',
      'Coupons and coins are stackable: coins only offset the remaining payable amount after the selected flash sale or coupon.',
    ],
  };
}
