import { Prisma } from '@prisma/client';
import {
  calculateCheckoutPricing,
  CheckoutCouponCandidate,
  CheckoutFlashSaleCandidate,
  CheckoutPricingInput,
} from './checkout-pricing';
import { PROMOTION_REASON_CODES } from './promotion-policy';

const D = (n: number | string) => new Prisma.Decimal(n);
const NOW = new Date('2026-12-18T10:00:00.000Z');

const baseCoupon = (
  overrides: Partial<CheckoutCouponCandidate> = {},
): CheckoutCouponCandidate => ({
  userCouponId: 'uc1',
  status: 0,
  discountType: 1,
  discountValue: D(20),
  maxDiscount: null,
  minPurchase: D(0),
  validEndAt: new Date('2026-12-31T00:00:00.000Z'),
  ...overrides,
});

const baseFlash = (
  overrides: Partial<CheckoutFlashSaleCandidate> = {},
): CheckoutFlashSaleCandidate => ({
  productId: 'fsp1',
  treasureId: 't1',
  flashPrice: D(80),
  flashStock: 5,
  sessionStatus: 1,
  sessionStartTime: new Date('2026-12-18T00:00:00.000Z'),
  sessionEndTime: new Date('2026-12-18T23:59:59.000Z'),
  ...overrides,
});

const baseInput = (
  overrides: Partial<CheckoutPricingInput> = {},
): CheckoutPricingInput => ({
  treasureId: 't1',
  baseUnitPrice: D(100),
  entries: 1,
  paymentMethod: 1,
  exchangeRate: D(10),
  coinBalance: D(0),
  now: NOW,
  ...overrides,
});

describe('calculateCheckoutPricing', () => {
  it('applies a single full-reduction coupon', () => {
    const outcome = calculateCheckoutPricing(
      baseInput({ couponId: 'uc1', coupon: baseCoupon() }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { pricing } = outcome;
    expect(pricing.selected).toBe('coupon');
    expect(pricing.consumeCoupon).toBe(true);
    expect(pricing.consumeFlashStock).toBe(false);
    expect(pricing.originalAmount.equals(D(100))).toBe(true);
    expect(pricing.couponAmount.equals(D(20))).toBe(true);
    expect(pricing.finalAmount.equals(D(80))).toBe(true);
    expect(pricing.discountAmount.equals(D(20))).toBe(true);
    expect(pricing.unappliedReasons).toEqual([]);
  });

  it('applies a percentage coupon with maxDiscount cap', () => {
    const outcome = calculateCheckoutPricing(
      baseInput({
        couponId: 'uc1',
        coupon: baseCoupon({
          discountType: 2,
          discountValue: D(50),
          maxDiscount: D(30),
        }),
      }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pricing.couponAmount.equals(D(30))).toBe(true);
    expect(outcome.pricing.finalAmount.equals(D(70))).toBe(true);
  });

  it('uses flash sale price when only flash sale is provided', () => {
    const outcome = calculateCheckoutPricing(
      baseInput({ flashSaleProductId: 'fsp1', flashSale: baseFlash() }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pricing.selected).toBe('flash_sale');
    expect(outcome.pricing.consumeFlashStock).toBe(true);
    expect(outcome.pricing.consumeCoupon).toBe(false);
    expect(outcome.pricing.unitPrice.equals(D(80))).toBe(true);
    expect(outcome.pricing.originalAmount.equals(D(80))).toBe(true);
    expect(outcome.pricing.couponAmount.equals(D(0))).toBe(true);
    expect(outcome.pricing.finalAmount.equals(D(80))).toBe(true);
  });

  it('selects flash sale when it is cheaper and reports coupon unselected', () => {
    const outcome = calculateCheckoutPricing(
      baseInput({
        couponId: 'uc1',
        coupon: baseCoupon({ discountValue: D(20) }),
        flashSaleProductId: 'fsp1',
        flashSale: baseFlash({ flashPrice: D(50) }),
      }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { pricing } = outcome;
    expect(pricing.selected).toBe('flash_sale');
    expect(pricing.consumeFlashStock).toBe(true);
    expect(pricing.consumeCoupon).toBe(false);
    expect(pricing.couponAmount.equals(D(0))).toBe(true);
    expect(pricing.finalAmount.equals(D(50))).toBe(true);
    expect(pricing.unappliedReasons).toEqual([
      expect.objectContaining({
        code: PROMOTION_REASON_CODES.COUPON_NOT_SELECTED_FLASH_BETTER,
      }),
    ]);
  });

  it('selects coupon when it is cheaper and reports flash sale unselected', () => {
    const outcome = calculateCheckoutPricing(
      baseInput({
        couponId: 'uc1',
        coupon: baseCoupon({ discountValue: D(30) }),
        flashSaleProductId: 'fsp1',
        flashSale: baseFlash({ flashPrice: D(90) }),
      }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { pricing } = outcome;
    expect(pricing.selected).toBe('coupon');
    expect(pricing.consumeCoupon).toBe(true);
    expect(pricing.consumeFlashStock).toBe(false);
    expect(pricing.originalAmount.equals(D(100))).toBe(true);
    expect(pricing.couponAmount.equals(D(30))).toBe(true);
    expect(pricing.finalAmount.equals(D(70))).toBe(true);
    expect(pricing.unappliedReasons).toEqual([
      expect.objectContaining({
        code: PROMOTION_REASON_CODES.FLASH_SALE_NOT_SELECTED_COUPON_BETTER,
      }),
    ]);
  });

  it('prefers flash sale on equal payable and preserves coupon', () => {
    const outcome = calculateCheckoutPricing(
      baseInput({
        couponId: 'uc1',
        coupon: baseCoupon({ discountValue: D(20) }),
        flashSaleProductId: 'fsp1',
        flashSale: baseFlash({ flashPrice: D(80) }),
      }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { pricing } = outcome;
    expect(pricing.selected).toBe('flash_sale');
    expect(pricing.consumeFlashStock).toBe(true);
    expect(pricing.consumeCoupon).toBe(false);
    expect(pricing.couponAmount.equals(D(0))).toBe(true);
    expect(pricing.finalAmount.equals(D(80))).toBe(true);
    expect(pricing.unappliedReasons).toEqual([
      expect.objectContaining({
        code: PROMOTION_REASON_CODES.COUPON_NOT_SELECTED_FLASH_EQUAL,
      }),
    ]);
  });

  it('stacks coins after coupon and only offsets remaining payable', () => {
    const outcome = calculateCheckoutPricing(
      baseInput({
        couponId: 'uc1',
        coupon: baseCoupon({ discountValue: D(20) }),
        paymentMethod: 2,
        exchangeRate: D(10),
        coinBalance: D(500),
      }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { pricing } = outcome;
    expect(pricing.selected).toBe('coupon');
    expect(pricing.couponAmount.equals(D(20))).toBe(true);
    expect(pricing.coinUsed.equals(D(500))).toBe(true);
    expect(pricing.coinAmount.equals(D(50))).toBe(true);
    expect(pricing.finalAmount.equals(D(30))).toBe(true);
    expect(pricing.discountAmount.equals(D(70))).toBe(true);
  });

  it('does not use coins for cash payment method', () => {
    const outcome = calculateCheckoutPricing(
      baseInput({
        couponId: 'uc1',
        coupon: baseCoupon({ discountValue: D(20) }),
        paymentMethod: 1,
        coinBalance: D(500),
      }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pricing.coinUsed.equals(D(0))).toBe(true);
    expect(outcome.pricing.coinAmount.equals(D(0))).toBe(true);
    expect(outcome.pricing.finalAmount.equals(D(80))).toBe(true);
  });

  it('caps coupon discount at total price and never returns negative amounts', () => {
    const outcome = calculateCheckoutPricing(
      baseInput({
        couponId: 'uc1',
        coupon: baseCoupon({ discountValue: D(999) }),
      }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { pricing } = outcome;
    expect(pricing.couponAmount.equals(D(100))).toBe(true);
    expect(pricing.finalAmount.equals(D(0))).toBe(true);
    expect(pricing.originalAmount.gte(0)).toBe(true);
    expect(pricing.finalAmount.gte(0)).toBe(true);
  });

  it('never lets coins drive payable below zero', () => {
    const outcome = calculateCheckoutPricing(
      baseInput({
        paymentMethod: 2,
        coinBalance: D(99999),
      }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.pricing.finalAmount.equals(D(0))).toBe(true);
    expect(outcome.pricing.finalAmount.gte(0)).toBe(true);
  });

  describe('unavailable reasons', () => {
    it('rejects missing coupon', () => {
      const outcome = calculateCheckoutPricing(
        baseInput({ couponId: 'uc1', coupon: null }),
      );
      expect(outcome).toEqual({
        ok: false,
        reason: expect.objectContaining({
          code: PROMOTION_REASON_CODES.COUPON_NOT_FOUND_OR_USED,
        }),
      });
    });

    it('rejects used coupon', () => {
      const outcome = calculateCheckoutPricing(
        baseInput({ couponId: 'uc1', coupon: baseCoupon({ status: 1 }) }),
      );
      expect(outcome).toEqual({
        ok: false,
        reason: expect.objectContaining({
          code: PROMOTION_REASON_CODES.COUPON_ALREADY_USED,
        }),
      });
    });

    it('rejects expired coupon', () => {
      const outcome = calculateCheckoutPricing(
        baseInput({
          couponId: 'uc1',
          coupon: baseCoupon({ validEndAt: new Date('2026-12-17T00:00:00Z') }),
        }),
      );
      expect(outcome).toEqual({
        ok: false,
        reason: expect.objectContaining({
          code: PROMOTION_REASON_CODES.COUPON_EXPIRED,
        }),
      });
    });

    it('rejects coupon when minimum purchase is not met', () => {
      const outcome = calculateCheckoutPricing(
        baseInput({
          couponId: 'uc1',
          coupon: baseCoupon({ minPurchase: D(200) }),
        }),
      );
      expect(outcome).toEqual({
        ok: false,
        reason: expect.objectContaining({
          code: PROMOTION_REASON_CODES.COUPON_MIN_PURCHASE_NOT_MET,
        }),
      });
    });

    it.each([
      ['not found', null, PROMOTION_REASON_CODES.FLASH_SALE_NOT_FOUND],
      [
        'treasure mismatch',
        baseFlash({ treasureId: 'other' }),
        PROMOTION_REASON_CODES.FLASH_SALE_PRODUCT_MISMATCH,
      ],
      [
        'session inactive',
        baseFlash({ sessionStatus: 0 }),
        PROMOTION_REASON_CODES.FLASH_SALE_SESSION_NOT_ACTIVE,
      ],
      [
        'not started',
        baseFlash({ sessionStartTime: new Date('2026-12-19T00:00:00Z') }),
        PROMOTION_REASON_CODES.FLASH_SALE_NOT_IN_PROGRESS,
      ],
      [
        'ended',
        baseFlash({ sessionEndTime: new Date('2026-12-17T00:00:00Z') }),
        PROMOTION_REASON_CODES.FLASH_SALE_NOT_IN_PROGRESS,
      ],
      [
        'stock insufficient',
        baseFlash({ flashStock: 0 }),
        PROMOTION_REASON_CODES.FLASH_SALE_STOCK_INSUFFICIENT,
      ],
    ])('rejects flash sale when %s', (_label, flashSale, code) => {
      const outcome = calculateCheckoutPricing(
        baseInput({
          flashSaleProductId: 'fsp1',
          flashSale: flashSale as CheckoutFlashSaleCandidate | null,
        }),
      );
      expect(outcome).toEqual({
        ok: false,
        reason: expect.objectContaining({ code }),
      });
    });

    it('validates coupon before flash sale when both are invalid', () => {
      const outcome = calculateCheckoutPricing(
        baseInput({
          couponId: 'uc1',
          coupon: baseCoupon({ status: 1 }),
          flashSaleProductId: 'fsp1',
          flashSale: baseFlash({ sessionStatus: 0 }),
        }),
      );
      expect(outcome).toEqual({
        ok: false,
        reason: expect.objectContaining({
          code: PROMOTION_REASON_CODES.COUPON_ALREADY_USED,
        }),
      });
    });
  });
});
