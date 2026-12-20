jest.mock('@api/common/group/group.service', () => ({
  GroupService: class GroupService {},
}));
jest.mock('@api/common/lucky-draw/lucky-draw.service', () => ({
  LuckyDrawService: class LuckyDrawService {},
}));

import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { TREASURE_STATE } from '@lucky/shared';
import { OrderService } from './order.service';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { WalletService } from '@api/client/wallet/wallet.service';
import { GroupService } from '@api/common/group/group.service';
import { LuckyDrawService } from '@api/common/lucky-draw/lucky-draw.service';
import { PROMOTION_REASON_CODES } from './promotion-policy';

const D = (n: number | string) => new Prisma.Decimal(n);

const USER_ID = 'user-1';
const TREASURE_ID = 't1';
const COUPON_ID = 'uc1';
const FLASH_ID = 'fsp1';

interface HarnessOptions {
  dto?: Record<string, any>;
  coupon?: Record<string, any> | null;
  flashSale?: Record<string, any> | null;
  initialFlashStock?: number;
  initialCouponStatus?: number;
  coinBalance?: Prisma.Decimal;
  couponUpdateCount?: number;
  flashRawAffectCount?: number;
  failAt?: 'orderCreate' | 'treasureStock';
}

async function createHarness(options: HarnessOptions = {}) {
  const now = Date.now();
  const dto = {
    treasureId: TREASURE_ID,
    entries: 1,
    isGroup: true,
    paymentMethod: 1,
    ...options.dto,
  };

  const defaultCoupon = {
    id: COUPON_ID,
    userId: USER_ID,
    validStartAt: new Date(now - 24 * 60 * 60 * 1000),
    validEndAt: new Date(now + 24 * 60 * 60 * 1000),
    coupon: {
      discountType: 1,
      discountValue: D(20),
      maxDiscount: null as Prisma.Decimal | null,
      minPurchase: D(0),
    },
  };

  let couponFixture: any = defaultCoupon;
  if (options.coupon === null) {
    couponFixture = null;
  } else if (options.coupon) {
    const { coupon: couponTemplate, ...rest } = options.coupon;
    couponFixture = {
      ...defaultCoupon,
      ...rest,
      coupon: { ...defaultCoupon.coupon, ...(couponTemplate ?? {}) },
    };
  }

  const defaultFlash = {
    id: FLASH_ID,
    treasureId: TREASURE_ID,
    flashPrice: D(80),
    session: {
      status: 1,
      startTime: new Date(now - 24 * 60 * 60 * 1000),
      endTime: new Date(now + 24 * 60 * 60 * 1000),
    },
  };

  let flashFixture: any = defaultFlash;
  if (options.flashSale === null) {
    flashFixture = null;
  } else if (options.flashSale) {
    const { session, ...rest } = options.flashSale;
    flashFixture = {
      ...defaultFlash,
      ...rest,
      session: { ...defaultFlash.session, ...(session ?? {}) },
    };
  }

  const initialCouponStatus =
    options.initialCouponStatus ??
    (typeof options.coupon?.status === 'number'
      ? (options.coupon.status as number)
      : 0);
  const initialFlashStock =
    options.initialFlashStock ??
    (typeof options.flashSale?.flashStock === 'number'
      ? (options.flashSale.flashStock as number)
      : 5);

  const state = {
    flashStock: initialFlashStock,
    couponStatus: initialCouponStatus,
    couponDiscountAmount: null as Prisma.Decimal | null,
    couponUsedAt: null as Date | null,
    coinBalance: new Prisma.Decimal(options.coinBalance ?? 0),
    cashBalance: D(100000),
    seqBuyQuantity: 0,
    orders: [] as any[],
  };

  const snapshot = () => ({
    flashStock: state.flashStock,
    couponStatus: state.couponStatus,
    couponDiscountAmount: state.couponDiscountAmount
      ? new Prisma.Decimal(state.couponDiscountAmount)
      : null,
    couponUsedAt: state.couponUsedAt,
    coinBalance: new Prisma.Decimal(state.coinBalance),
    cashBalance: new Prisma.Decimal(state.cashBalance),
    seqBuyQuantity: state.seqBuyQuantity,
    orders: [...state.orders],
  });

  const restore = (snap: ReturnType<typeof snapshot>) => {
    state.flashStock = snap.flashStock;
    state.couponStatus = snap.couponStatus;
    state.couponDiscountAmount = snap.couponDiscountAmount;
    state.couponUsedAt = snap.couponUsedAt;
    state.coinBalance = snap.coinBalance;
    state.cashBalance = snap.cashBalance;
    state.seqBuyQuantity = snap.seqBuyQuantity;
    state.orders = snap.orders;
  };

  const executeRaw = jest.fn(
    async (strings: TemplateStringsArray, ...values: any[]) => {
      const sql = strings.join(' ');
      if (sql.includes('flash_sale_products')) {
        if (options.flashRawAffectCount !== undefined) {
          return options.flashRawAffectCount;
        }
        const entries = Number(values[0]);
        if (state.flashStock < entries) return 0;
        state.flashStock -= entries;
        return 1;
      }
      if (sql.includes('UPDATE treasures')) {
        if (options.failAt === 'treasureStock') return 0;
        state.seqBuyQuantity += Number(values[0]);
        return 1;
      }
      throw new Error(`unexpected raw SQL: ${sql}`);
    },
  );

  const txMock: any = {
    systemConfig: {
      findFirst: jest.fn(async () => ({ value: '10' })),
    },
    treasure: {
      findUnique: jest.fn(async () => ({
        treasureId: TREASURE_ID,
        state: TREASURE_STATE.ACTIVE,
        unitAmount: D(100),
        soloAmount: D(90),
        seqShelvesQuantity: 100,
        seqBuyQuantity: 0,
        maxPerBuyQuantity: 10,
        maxUnitCoins: null,
      })),
    },
    order: {
      aggregate: jest.fn(async () => ({ _sum: { buyQuantity: 0 } })),
      create: jest.fn(async (args: any) => {
        if (options.failAt === 'orderCreate') {
          throw new Error('order create failed');
        }
        const order = {
          orderId: 'o1',
          orderNo: 'ORD1',
          treasureId: args.data.treasureId,
        };
        state.orders.push({ ...args.data, orderId: order.orderId });
        return order;
      }),
      update: jest.fn(async () => ({})),
    },
    userCoupon: {
      findFirst: jest.fn(async () => {
        if (!couponFixture) return null;
        return {
          ...couponFixture,
          coupon: { ...couponFixture.coupon },
          status: state.couponStatus,
          discountAmount: state.couponDiscountAmount,
          usedAt: state.couponUsedAt,
        };
      }),
      updateMany: jest.fn(async (args: any) => {
        if (options.couponUpdateCount !== undefined) {
          return { count: options.couponUpdateCount };
        }
        if (state.couponStatus !== 0) return { count: 0 };
        state.couponStatus = 1;
        state.couponUsedAt = args.data.usedAt;
        state.couponDiscountAmount = new Prisma.Decimal(
          args.data.discountAmount,
        );
        return { count: 1 };
      }),
    },
    flashSaleProduct: {
      findUnique: jest.fn(async () => {
        if (!flashFixture) return null;
        return {
          ...flashFixture,
          flashStock: state.flashStock,
          session: { ...flashFixture.session },
        };
      }),
    },
    userWallet: {
      findUnique: jest.fn(async () => ({ coinBalance: state.coinBalance })),
    },
    walletTransaction: {
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    $executeRaw: executeRaw,
  };

  const prismaMock = {
    $transaction: jest.fn(async (cb: any) => {
      const snap = snapshot();
      try {
        return await cb(txMock);
      } catch (e) {
        restore(snap);
        throw e;
      }
    }),
    userCoupon: {
      count: jest.fn(async () => 0),
    },
    userWallet: {
      findUnique: jest.fn(async () => ({ coinBalance: state.coinBalance })),
    },
  };

  const walletMock = {
    ensureWallet: jest.fn(async () => ({ coinBalance: state.coinBalance })),
    debitCoin: jest.fn(async (params: any) => {
      const coins = new Prisma.Decimal(params.coins);
      if (state.coinBalance.lt(coins)) {
        throw new Error('Insufficient coin balance');
      }
      state.coinBalance = state.coinBalance.sub(coins);
      return { coinBalance: state.coinBalance, transactionId: 'wt-coin' };
    }),
    debitCash: jest.fn(async (params: any) => {
      const amount = new Prisma.Decimal(params.amount);
      if (state.cashBalance.lt(amount)) {
        throw new Error('Insufficient Balance');
      }
      state.cashBalance = state.cashBalance.sub(amount);
      return { realBalance: state.cashBalance, transactionId: 'wt-cash' };
    }),
  };

  const groupMock = {
    joinOrCreateGroup: jest.fn(async () => ({
      finalGroupId: 'g1',
      isOwner: 1,
      alreadyInGroup: false,
    })),
  };

  const luckyDrawMock = {
    issueTicketForOrder: jest.fn(async () => undefined),
  };

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      OrderService,
      { provide: PrismaService, useValue: prismaMock },
      { provide: WalletService, useValue: walletMock },
      { provide: GroupService, useValue: groupMock },
      { provide: LuckyDrawService, useValue: luckyDrawMock },
    ],
  }).compile();

  return {
    service: module.get(OrderService),
    state,
    dto,
    txMock,
    prismaMock,
    walletMock,
    groupMock,
    luckyDrawMock,
    executeRaw,
  };
}

describe('OrderService.checkOut promotion policy', () => {
  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('consumes only the coupon when the coupon plan is cheaper', async () => {
    const h = await createHarness({
      dto: { couponId: COUPON_ID, flashSaleProductId: FLASH_ID },
      coupon: { coupon: { discountValue: D(30) } },
      flashSale: { flashPrice: D(90) },
    });

    const result = await h.service.checkOut(USER_ID, h.dto as any);

    expect(result.promotion.selected).toBe('coupon');
    expect(result.promotion.originalAmount.equals(D(100))).toBe(true);
    expect(result.promotion.couponAmount.equals(D(30))).toBe(true);
    expect(result.promotion.finalAmount.equals(D(70))).toBe(true);
    expect(result.promotion.unappliedReasons).toEqual([
      expect.objectContaining({
        code: PROMOTION_REASON_CODES.FLASH_SALE_NOT_SELECTED_COUPON_BETTER,
      }),
    ]);

    expect(h.state.couponStatus).toBe(1);
    expect(h.state.flashStock).toBe(5);
    expect(h.txMock.userCoupon.updateMany).toHaveBeenCalledTimes(1);
    expect(
      h.executeRaw.mock.calls.some((call) =>
        (call[0] as TemplateStringsArray)
          .join(' ')
          .includes('flash_sale_products'),
      ),
    ).toBe(false);

    expect(h.state.orders).toHaveLength(1);
    const order = h.state.orders[0];
    expect(order.userCouponId).toBe(COUPON_ID);
    expect(order.flashSaleProductId).toBeNull();
    expect(order.originalAmount.equals(D(100))).toBe(true);
    expect(order.couponAmount.equals(D(30))).toBe(true);
    expect(order.finalAmount.equals(D(70))).toBe(true);
    expect(order.unitPrice.equals(D(100))).toBe(true);
  });

  it('consumes only flash sale stock when flash sale is cheaper and preserves coupon', async () => {
    const h = await createHarness({
      dto: { couponId: COUPON_ID, flashSaleProductId: FLASH_ID },
      coupon: { coupon: { discountValue: D(20) } },
      flashSale: { flashPrice: D(50) },
    });

    const result = await h.service.checkOut(USER_ID, h.dto as any);

    expect(result.promotion.selected).toBe('flash_sale');
    expect(result.promotion.originalAmount.equals(D(50))).toBe(true);
    expect(result.promotion.couponAmount.equals(D(0))).toBe(true);
    expect(result.promotion.finalAmount.equals(D(50))).toBe(true);
    expect(result.promotion.unappliedReasons).toEqual([
      expect.objectContaining({
        code: PROMOTION_REASON_CODES.COUPON_NOT_SELECTED_FLASH_BETTER,
      }),
    ]);

    expect(h.state.flashStock).toBe(4);
    expect(h.state.couponStatus).toBe(0);
    expect(h.txMock.userCoupon.updateMany).not.toHaveBeenCalled();

    const order = h.state.orders[0];
    expect(order.userCouponId).toBeNull();
    expect(order.flashSaleProductId).toBe(FLASH_ID);
    expect(order.originalAmount.equals(D(50))).toBe(true);
    expect(order.unitPrice.equals(D(50))).toBe(true);
  });

  it('prefers flash sale on tie and keeps the coupon unused', async () => {
    const h = await createHarness({
      dto: { couponId: COUPON_ID, flashSaleProductId: FLASH_ID },
      coupon: { coupon: { discountValue: D(20) } },
      flashSale: { flashPrice: D(80) },
    });

    const result = await h.service.checkOut(USER_ID, h.dto as any);

    expect(result.promotion.selected).toBe('flash_sale');
    expect(result.promotion.unappliedReasons).toEqual([
      expect.objectContaining({
        code: PROMOTION_REASON_CODES.COUPON_NOT_SELECTED_FLASH_EQUAL,
      }),
    ]);
    expect(h.state.flashStock).toBe(4);
    expect(h.state.couponStatus).toBe(0);
    expect(h.txMock.userCoupon.updateMany).not.toHaveBeenCalled();
  });

  it('stacks coupon and coins and debits only the remaining payable', async () => {
    const h = await createHarness({
      dto: { couponId: COUPON_ID, paymentMethod: 2 },
      coupon: { coupon: { discountValue: D(20) } },
      coinBalance: D(500),
    });

    const result = await h.service.checkOut(USER_ID, h.dto as any);

    expect(result.promotion.selected).toBe('coupon');
    expect(result.promotion.couponAmount.equals(D(20))).toBe(true);
    expect(result.promotion.coinAmount.equals(D(50))).toBe(true);
    expect(result.promotion.finalAmount.equals(D(30))).toBe(true);
    expect(h.state.couponStatus).toBe(1);
    expect(h.state.coinBalance.equals(D(0))).toBe(true);
    expect(h.state.cashBalance.equals(D(100000 - 30))).toBe(true);
    expect(h.walletMock.debitCoin).toHaveBeenCalledWith(
      expect.objectContaining({ coins: D(500) }),
      expect.anything(),
    );
    expect(h.walletMock.debitCash).toHaveBeenCalledWith(
      expect.objectContaining({ amount: D(30) }),
      expect.anything(),
    );

    const order = h.state.orders[0];
    expect(order.couponAmount.equals(D(20))).toBe(true);
    expect(order.coinAmount.equals(D(50))).toBe(true);
    expect(order.coinUsed.equals(D(500))).toBe(true);
    expect(order.discountAmount.equals(D(70))).toBe(true);
    expect(order.finalAmount.equals(D(30))).toBe(true);
  });

  it('keeps existing success response fields and adds promotion details', async () => {
    const h = await createHarness();

    const result = await h.service.checkOut(USER_ID, h.dto as any);

    expect(result).toMatchObject({
      orderId: 'o1',
      orderNo: 'ORD1',
      treasureId: TREASURE_ID,
      lotteryTickets: [],
      activityCoin: 0,
      groupId: 'g1',
      isGroupOwner: 1,
      alreadyInGroup: false,
    });
    expect(result.promotion.selected).toBe('none');
    expect(result.promotion.originalAmount.equals(D(100))).toBe(true);
    expect(result.promotion.couponAmount.equals(D(0))).toBe(true);
    expect(result.promotion.finalAmount.equals(D(100))).toBe(true);
    expect(result.promotion.unappliedReasons).toEqual([]);
    expect(h.state.couponStatus).toBe(0);
    expect(h.state.flashStock).toBe(5);
    expect(h.groupMock.joinOrCreateGroup).toHaveBeenCalledTimes(1);
  });

  describe('validates promotion candidates before any write', () => {
    const invalidCases: Array<[string, HarnessOptions, string]> = [
      [
        'used coupon',
        {
          dto: { couponId: COUPON_ID },
          initialCouponStatus: 1,
        },
        'Coupon has already been used.',
      ],
      [
        'expired coupon',
        {
          dto: { couponId: COUPON_ID },
          coupon: { validEndAt: new Date(Date.now() - 60_000) },
        },
        'Coupon has expired.',
      ],
      [
        'coupon minimum not met',
        {
          dto: { couponId: COUPON_ID },
          coupon: { coupon: { minPurchase: D(200) } },
        },
        'Order amount does not meet coupon minimum purchase requirement.',
      ],
      [
        'missing coupon',
        {
          dto: { couponId: COUPON_ID },
          coupon: null,
        },
        'Invalid or already used coupon.',
      ],
      [
        'missing flash sale product',
        {
          dto: { flashSaleProductId: FLASH_ID },
          flashSale: null,
        },
        'Flash sale product not found',
      ],
      [
        'mismatched flash sale product',
        {
          dto: { flashSaleProductId: FLASH_ID },
          flashSale: { treasureId: 'other-treasure' },
        },
        'Flash sale product mismatch',
      ],
      [
        'inactive flash sale session',
        {
          dto: { flashSaleProductId: FLASH_ID },
          flashSale: { session: { status: 0 } },
        },
        'Flash sale session is not active',
      ],
      [
        'flash sale not started',
        {
          dto: { flashSaleProductId: FLASH_ID },
          flashSale: {
            session: { startTime: new Date(Date.now() + 60 * 60 * 1000) },
          },
        },
        'Flash sale is not in progress',
      ],
      [
        'flash sale stock insufficient',
        {
          dto: { flashSaleProductId: FLASH_ID },
          flashSale: { flashStock: 0 },
        },
        'Flash sale stock insufficient',
      ],
    ];

    it.each(invalidCases)(
      'rejects %s without writing resources',
      async (_label, options, message) => {
        const h = await createHarness(options);
        const before = {
          flashStock: h.state.flashStock,
          couponStatus: h.state.couponStatus,
          coinBalance: new Prisma.Decimal(h.state.coinBalance),
        };

        await expect(h.service.checkOut(USER_ID, h.dto as any)).rejects.toThrow(
          message,
        );

        expect(h.state.flashStock).toBe(before.flashStock);
        expect(h.state.couponStatus).toBe(before.couponStatus);
        expect(h.state.coinBalance.equals(before.coinBalance)).toBe(true);
        expect(h.state.orders).toHaveLength(0);
        expect(h.state.seqBuyQuantity).toBe(0);
        expect(h.executeRaw).not.toHaveBeenCalled();
        expect(h.txMock.userCoupon.updateMany).not.toHaveBeenCalled();
        expect(h.txMock.order.create).not.toHaveBeenCalled();
        expect(h.walletMock.debitCoin).not.toHaveBeenCalled();
        expect(h.walletMock.debitCash).not.toHaveBeenCalled();
      },
    );
  });

  describe('atomic resource deduction and rollback', () => {
    it('allows only one of repeated submissions with the same coupon to succeed', async () => {
      const h = await createHarness({ dto: { couponId: COUPON_ID } });

      const first = await h.service.checkOut(USER_ID, h.dto as any);
      expect(first.orderId).toBe('o1');
      expect(h.state.couponStatus).toBe(1);
      expect(h.state.orders).toHaveLength(1);

      await expect(h.service.checkOut(USER_ID, h.dto as any)).rejects.toThrow(
        'Coupon has already been used.',
      );
      expect(h.state.orders).toHaveLength(1);
      expect(h.txMock.userCoupon.updateMany).toHaveBeenCalledTimes(1);
    });

    it('fails when the atomic coupon update loses the race', async () => {
      const h = await createHarness({
        dto: { couponId: COUPON_ID },
        couponUpdateCount: 0,
      });

      await expect(h.service.checkOut(USER_ID, h.dto as any)).rejects.toThrow(
        'Coupon has already been used.',
      );

      expect(h.state.couponStatus).toBe(0);
      expect(h.state.orders).toHaveLength(0);
      expect(h.state.seqBuyQuantity).toBe(0);
      expect(h.walletMock.debitCash).not.toHaveBeenCalled();
    });

    it('fails when the atomic flash stock update loses the race', async () => {
      const h = await createHarness({
        dto: { flashSaleProductId: FLASH_ID },
        flashRawAffectCount: 0,
      });

      await expect(h.service.checkOut(USER_ID, h.dto as any)).rejects.toThrow(
        'Flash sale stock insufficient',
      );

      expect(h.state.flashStock).toBe(5);
      expect(h.state.orders).toHaveLength(0);
      expect(h.state.seqBuyQuantity).toBe(0);
    });

    it('rolls back coupon, coins, cash, stock and order when order creation fails', async () => {
      const h = await createHarness({
        dto: { couponId: COUPON_ID, paymentMethod: 2 },
        coupon: { coupon: { discountValue: D(20) } },
        coinBalance: D(500),
        failAt: 'orderCreate',
      });

      await expect(h.service.checkOut(USER_ID, h.dto as any)).rejects.toThrow(
        'order create failed',
      );

      expect(h.state.couponStatus).toBe(0);
      expect(h.state.couponDiscountAmount).toBeNull();
      expect(h.state.couponUsedAt).toBeNull();
      expect(h.state.coinBalance.equals(D(500))).toBe(true);
      expect(h.state.cashBalance.equals(D(100000))).toBe(true);
      expect(h.state.flashStock).toBe(5);
      expect(h.state.seqBuyQuantity).toBe(0);
      expect(h.state.orders).toHaveLength(0);
    });

    it('rolls back flash stock and coins when order creation fails on the flash plan', async () => {
      const h = await createHarness({
        dto: { flashSaleProductId: FLASH_ID, paymentMethod: 2 },
        flashSale: { flashPrice: D(50) },
        coinBalance: D(500),
        failAt: 'orderCreate',
      });

      await expect(h.service.checkOut(USER_ID, h.dto as any)).rejects.toThrow(
        'order create failed',
      );

      expect(h.state.flashStock).toBe(5);
      expect(h.state.coinBalance.equals(D(500))).toBe(true);
      expect(h.state.cashBalance.equals(D(100000))).toBe(true);
      expect(h.state.seqBuyQuantity).toBe(0);
      expect(h.state.orders).toHaveLength(0);
    });

    it('previewCheckout matches checkout and performs no writes', async () => {
      const h = await createHarness({
        dto: {
          couponId: COUPON_ID,
          flashSaleProductId: FLASH_ID,
          paymentMethod: 2,
        },
        coupon: { coupon: { discountValue: D(30) } },
        flashSale: { flashPrice: D(90) },
        coinBalance: D(100),
      });

      const preview = await h.service.previewCheckout(USER_ID, h.dto as any);

      expect(preview).toMatchObject({
        selected: 'coupon',
        unappliedReasons: [
          expect.objectContaining({
            code: PROMOTION_REASON_CODES.FLASH_SALE_NOT_SELECTED_COUPON_BETTER,
          }),
        ],
      });
      expect(preview.originalAmount.equals(D(100))).toBe(true);
      expect(preview.couponAmount.equals(D(30))).toBe(true);
      expect(preview.coinAmount.equals(D(10))).toBe(true);
      expect(preview.finalAmount.equals(D(60))).toBe(true);

      expect(h.state.couponStatus).toBe(0);
      expect(h.state.flashStock).toBe(5);
      expect(h.state.coinBalance.equals(D(100))).toBe(true);
      expect(h.state.cashBalance.equals(D(100000))).toBe(true);
      expect(h.state.seqBuyQuantity).toBe(0);
      expect(h.state.orders).toHaveLength(0);
      expect(h.txMock.userCoupon.updateMany).not.toHaveBeenCalled();
      expect(h.executeRaw).not.toHaveBeenCalled();
      expect(h.walletMock.debitCoin).not.toHaveBeenCalled();
      expect(h.walletMock.debitCash).not.toHaveBeenCalled();
      expect(h.groupMock.joinOrCreateGroup).not.toHaveBeenCalled();

      const checkout = await h.service.checkOut(USER_ID, h.dto as any);
      expect({
        selected: preview.selected,
        originalAmount: preview.originalAmount.toFixed(2),
        couponAmount: preview.couponAmount.toFixed(2),
        coinAmount: preview.coinAmount.toFixed(2),
        finalAmount: preview.finalAmount.toFixed(2),
        unappliedReasons: preview.unappliedReasons,
      }).toEqual({
        selected: checkout.promotion.selected,
        originalAmount: checkout.promotion.originalAmount.toFixed(2),
        couponAmount: checkout.promotion.couponAmount.toFixed(2),
        coinAmount: checkout.promotion.coinAmount.toFixed(2),
        finalAmount: checkout.promotion.finalAmount.toFixed(2),
        unappliedReasons: checkout.promotion.unappliedReasons,
      });
    });

    it('previewCheckout rejects invalid coupon without consuming resources', async () => {
      const h = await createHarness({
        dto: { couponId: COUPON_ID },
        coupon: { status: 1 },
      });

      await expect(
        h.service.previewCheckout(USER_ID, h.dto as any),
      ).rejects.toThrow('Coupon has already been used.');

      expect(h.state.couponStatus).toBe(1);
      expect(h.state.orders).toHaveLength(0);
      expect(h.txMock.userCoupon.updateMany).not.toHaveBeenCalled();
      expect(h.executeRaw).not.toHaveBeenCalled();
    });

    it('previewCheckout returns a business error for an unavailable treasure', async () => {
      const h = await createHarness();
      h.txMock.treasure.findUnique.mockResolvedValueOnce({
        treasureId: TREASURE_ID,
        state: 0,
        unitAmount: D(100),
        soloAmount: D(90),
        seqShelvesQuantity: 100,
        seqBuyQuantity: 0,
        maxPerBuyQuantity: 10,
        maxUnitCoins: null,
      });

      await expect(
        h.service.previewCheckout(USER_ID, h.dto as any),
      ).rejects.toThrow('treasure not available for purchase');
      expect(h.state.orders).toHaveLength(0);
    });

    it('getPromotionContext returns policy and read-only user state', async () => {
      const h = await createHarness({ coinBalance: D(250) });
      h.prismaMock.userCoupon.count.mockResolvedValueOnce(2);

      const context = await h.service.getPromotionContext(USER_ID);

      expect(context.unusedCouponCount).toBe(2);
      expect(context.coinBalance.equals(D(250))).toBe(true);
      expect(context.policy.maxCouponsPerCheckout).toBe(1);
      expect(context.policy.couponAndCoins).toBe('stackable');
      expect(context.policy.rules.length).toBeGreaterThan(0);
      expect(h.state.orders).toHaveLength(0);
    });

    it('rolls back coins and cash when treasure stock update fails', async () => {
      const h = await createHarness({
        dto: { couponId: COUPON_ID, paymentMethod: 2 },
        coupon: { coupon: { discountValue: D(20) } },
        coinBalance: D(500),
        failAt: 'treasureStock',
      });

      await expect(h.service.checkOut(USER_ID, h.dto as any)).rejects.toThrow(
        'insufficient treasure stock',
      );

      expect(h.state.couponStatus).toBe(0);
      expect(h.state.coinBalance.equals(D(500))).toBe(true);
      expect(h.state.cashBalance.equals(D(100000))).toBe(true);
      expect(h.state.seqBuyQuantity).toBe(0);
      expect(h.state.orders).toHaveLength(0);
    });
  });
});
