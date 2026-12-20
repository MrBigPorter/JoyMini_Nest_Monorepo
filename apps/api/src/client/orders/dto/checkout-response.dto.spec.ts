import { plainToInstance } from 'class-transformer';
import { Prisma } from '@prisma/client';
import {
  CheckoutPreviewResponseDto,
  CheckoutResponseDto,
} from './checkout-response.dto';
import { PROMOTION_REASON_CODES } from '../promotion-policy';

const D = (n: number | string) => new Prisma.Decimal(n);

describe('CheckoutResponseDto', () => {
  it('keeps existing fields and serializes optional promotion details', () => {
    const dto = plainToInstance(CheckoutResponseDto, {
      orderId: 'o1',
      orderNo: 'ORD1',
      treasureId: 't1',
      lotteryTickets: [],
      activityCoin: 0,
      groupId: 'g1',
      isGroupOwner: 1,
      alreadyInGroup: false,
      promotion: {
        selected: 'coupon',
        originalAmount: D(100),
        couponAmount: D(20),
        coinAmount: D(10),
        finalAmount: D(70),
        unappliedReasons: [
          {
            code: PROMOTION_REASON_CODES.FLASH_SALE_NOT_SELECTED_COUPON_BETTER,
            message:
              'Flash sale was not applied because the coupon price is lower.',
          },
        ],
      },
    });

    expect(dto).toMatchObject({
      orderId: 'o1',
      orderNo: 'ORD1',
      treasureId: 't1',
      lotteryTickets: [],
      activityCoin: 0,
      groupId: 'g1',
      isGroupOwner: 1,
      alreadyInGroup: false,
    });
    expect(dto.promotion).toMatchObject({
      selected: 'coupon',
      originalAmount: '100.00',
      couponAmount: '20.00',
      coinAmount: '10.00',
      finalAmount: '70.00',
      unappliedReasons: [
        {
          code: PROMOTION_REASON_CODES.FLASH_SALE_NOT_SELECTED_COUPON_BETTER,
          message:
            'Flash sale was not applied because the coupon price is lower.',
        },
      ],
    });
  });

  it('serializes checkout preview amounts as decimal strings', () => {
    const dto = plainToInstance(CheckoutPreviewResponseDto, {
      selected: 'flash_sale',
      originalAmount: D(90),
      couponAmount: D(0),
      coinAmount: D(10),
      finalAmount: D(80),
      unappliedReasons: [
        {
          code: PROMOTION_REASON_CODES.COUPON_NOT_SELECTED_FLASH_BETTER,
          message:
            'Coupon was not applied because the flash sale price is lower.',
        },
      ],
    });

    expect(dto).toMatchObject({
      selected: 'flash_sale',
      originalAmount: '90.00',
      couponAmount: '0.00',
      coinAmount: '10.00',
      finalAmount: '80.00',
      unappliedReasons: [
        {
          code: PROMOTION_REASON_CODES.COUPON_NOT_SELECTED_FLASH_BETTER,
        },
      ],
    });
  });

  it('remains valid when promotion is omitted', () => {
    const dto = plainToInstance(CheckoutResponseDto, {
      orderId: 'o1',
      orderNo: 'ORD1',
      lotteryTickets: [],
      activityCoin: 0,
      alreadyInGroup: false,
      isGroupOwner: 0,
    });

    expect(dto.orderId).toBe('o1');
    expect(dto.promotion).toBeUndefined();
  });
});
