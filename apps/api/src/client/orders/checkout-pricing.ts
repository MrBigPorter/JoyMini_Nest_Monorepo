import { COUPON_TYPE } from '@lucky/shared';
import { Prisma } from '@prisma/client';
import {
  PROMOTION_REASON_CODES,
  promotionReason,
  PromotionReason,
  PromotionSelection,
} from './promotion-policy';

const ZERO = new Prisma.Decimal(0);

export interface CheckoutCouponCandidate {
  userCouponId: string;
  status: number;
  discountType: number;
  discountValue: Prisma.Decimal;
  maxDiscount: Prisma.Decimal | null;
  minPurchase: Prisma.Decimal;
  validEndAt: Date | null;
}

export interface CheckoutFlashSaleCandidate {
  productId: string;
  treasureId: string;
  flashPrice: Prisma.Decimal;
  flashStock: number;
  sessionStatus: number;
  sessionStartTime: Date;
  sessionEndTime: Date;
}

export interface CheckoutPricingInput {
  treasureId: string;
  baseUnitPrice: Prisma.Decimal;
  entries: number;
  paymentMethod: number;
  exchangeRate: Prisma.Decimal;
  coinBalance?: Prisma.Decimal | null;
  now: Date;
  couponId?: string | null;
  coupon?: CheckoutCouponCandidate | null;
  flashSaleProductId?: string | null;
  flashSale?: CheckoutFlashSaleCandidate | null;
}

export interface CheckoutPricingResult {
  selected: PromotionSelection;
  unitPrice: Prisma.Decimal;
  originalAmount: Prisma.Decimal;
  couponAmount: Prisma.Decimal;
  coinAmount: Prisma.Decimal;
  coinUsed: Prisma.Decimal;
  finalAmount: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  unappliedReasons: PromotionReason[];
  consumeFlashStock: boolean;
  consumeCoupon: boolean;
}

export type CheckoutPricingOutcome =
  | { ok: true; pricing: CheckoutPricingResult }
  | { ok: false; reason: PromotionReason };

function fail(code: PromotionReason['code']): CheckoutPricingOutcome {
  return { ok: false, reason: promotionReason(code) };
}

function nonNegative(value: Prisma.Decimal): Prisma.Decimal {
  return value.lt(0) ? ZERO : value;
}

function calculateCouponDiscount(
  coupon: CheckoutCouponCandidate,
  baseAmount: Prisma.Decimal,
): Prisma.Decimal {
  let amount = ZERO;

  if (coupon.discountType === COUPON_TYPE.FULL_REDUCTION) {
    // 固定金额券（满减/无门槛）
    amount = new Prisma.Decimal(coupon.discountValue);
  } else if (coupon.discountType === COUPON_TYPE.DISCOUNT) {
    // 百分比折扣券，沿用现有除 100 口径
    const discount = baseAmount.mul(
      new Prisma.Decimal(coupon.discountValue).div(100),
    );
    const maxDiscount = coupon.maxDiscount
      ? new Prisma.Decimal(coupon.maxDiscount)
      : null;
    amount = maxDiscount && discount.gt(maxDiscount) ? maxDiscount : discount;
  }

  amount = nonNegative(amount);
  // 券面减免不得超过商品总价
  return amount.gt(baseAmount) ? baseAmount : amount;
}

/**
 * 纯定价计算：不读库、不写库、无副作用。
 *
 * 输入已经解析好的基础单价、优惠候选、金币与汇率；输出生效方案、
 * 金额明细、互斥未生效原因以及需要扣减的资源标记。
 */
export function calculateCheckoutPricing(
  input: CheckoutPricingInput,
): CheckoutPricingOutcome {
  const baseUnitPrice = nonNegative(new Prisma.Decimal(input.baseUnitPrice));
  const baseAmount = nonNegative(baseUnitPrice.mul(input.entries));

  // 1. 优惠券校验优先于闪购校验
  let couponValid = false;
  let couponDiscount = ZERO;
  if (input.couponId) {
    const coupon = input.coupon;
    if (!coupon) {
      return fail(PROMOTION_REASON_CODES.COUPON_NOT_FOUND_OR_USED);
    }
    if (coupon.status !== 0) {
      if (coupon.status === 1) {
        return fail(PROMOTION_REASON_CODES.COUPON_ALREADY_USED);
      }
      if (coupon.status === 2) {
        return fail(PROMOTION_REASON_CODES.COUPON_EXPIRED);
      }
      return fail(PROMOTION_REASON_CODES.COUPON_NOT_FOUND_OR_USED);
    }
    if (coupon.validEndAt && input.now > coupon.validEndAt) {
      return fail(PROMOTION_REASON_CODES.COUPON_EXPIRED);
    }
    if (baseAmount.lt(coupon.minPurchase)) {
      return fail(PROMOTION_REASON_CODES.COUPON_MIN_PURCHASE_NOT_MET);
    }
    couponDiscount = calculateCouponDiscount(coupon, baseAmount);
    couponValid = true;
  }

  // 2. 闪购校验
  let flashValid = false;
  let flashUnitPrice = baseUnitPrice;
  let flashAmount = ZERO;
  if (input.flashSaleProductId) {
    const flash = input.flashSale;
    if (!flash || flash.productId !== input.flashSaleProductId) {
      return fail(PROMOTION_REASON_CODES.FLASH_SALE_NOT_FOUND);
    }
    if (flash.treasureId !== input.treasureId) {
      return fail(PROMOTION_REASON_CODES.FLASH_SALE_PRODUCT_MISMATCH);
    }
    if (flash.sessionStatus !== 1) {
      return fail(PROMOTION_REASON_CODES.FLASH_SALE_SESSION_NOT_ACTIVE);
    }
    if (
      input.now < flash.sessionStartTime ||
      input.now > flash.sessionEndTime
    ) {
      return fail(PROMOTION_REASON_CODES.FLASH_SALE_NOT_IN_PROGRESS);
    }
    if (flash.flashStock < input.entries) {
      return fail(PROMOTION_REASON_CODES.FLASH_SALE_STOCK_INSUFFICIENT);
    }
    flashUnitPrice = nonNegative(new Prisma.Decimal(flash.flashPrice));
    flashAmount = nonNegative(flashUnitPrice.mul(input.entries));
    flashValid = true;
  }

  // 3. 闪购与优惠券互斥取优；同额优先闪购（保留券）
  let selected: PromotionSelection = 'none';
  let couponAmount = ZERO;
  const unappliedReasons: PromotionReason[] = [];

  if (flashValid && couponValid) {
    const couponPayable = nonNegative(baseAmount.sub(couponDiscount));
    if (flashAmount.lt(couponPayable)) {
      selected = 'flash_sale';
      unappliedReasons.push(
        promotionReason(
          PROMOTION_REASON_CODES.COUPON_NOT_SELECTED_FLASH_BETTER,
        ),
      );
    } else if (flashAmount.gt(couponPayable)) {
      selected = 'coupon';
      couponAmount = couponDiscount;
      unappliedReasons.push(
        promotionReason(
          PROMOTION_REASON_CODES.FLASH_SALE_NOT_SELECTED_COUPON_BETTER,
        ),
      );
    } else {
      selected = 'flash_sale';
      unappliedReasons.push(
        promotionReason(PROMOTION_REASON_CODES.COUPON_NOT_SELECTED_FLASH_EQUAL),
      );
    }
  } else if (flashValid) {
    selected = 'flash_sale';
  } else if (couponValid) {
    selected = 'coupon';
    couponAmount = couponDiscount;
  }

  const originalAmount = selected === 'flash_sale' ? flashAmount : baseAmount;
  const unitPrice = selected === 'flash_sale' ? flashUnitPrice : baseUnitPrice;
  const remainingBeforeCoins = nonNegative(originalAmount.sub(couponAmount));

  // 4. 金币只抵扣选中方案优惠后的剩余应付
  let coinUsed = ZERO;
  let coinAmount = ZERO;
  if (input.paymentMethod === 2 && remainingBeforeCoins.gt(0)) {
    const rate = new Prisma.Decimal(input.exchangeRate);
    if (rate.gt(0)) {
      const balance = nonNegative(
        new Prisma.Decimal(input.coinBalance ?? ZERO),
      );
      const coinsNeeded = remainingBeforeCoins.mul(rate);
      coinUsed = balance.lt(coinsNeeded) ? balance : coinsNeeded;
      coinAmount = coinUsed.div(rate);
      if (coinAmount.gt(remainingBeforeCoins)) {
        coinAmount = remainingBeforeCoins;
      }
    }
  }

  const finalAmount = nonNegative(remainingBeforeCoins.sub(coinAmount));
  const discountAmount = couponAmount.add(coinAmount);

  return {
    ok: true,
    pricing: {
      selected,
      unitPrice,
      originalAmount,
      couponAmount,
      coinAmount,
      coinUsed,
      finalAmount,
      discountAmount,
      unappliedReasons,
      consumeFlashStock: selected === 'flash_sale',
      consumeCoupon: selected === 'coupon',
    },
  };
}
