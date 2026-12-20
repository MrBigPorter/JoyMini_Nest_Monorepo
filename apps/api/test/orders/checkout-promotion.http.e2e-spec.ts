/**
 * Checkout promotion policy — real-backend e2e.
 *
 * Hits the running local API so global pipes, guards, interceptors and filters
 * run as in production, and verifies real PostgreSQL side effects.
 *
 * Prerequisites: local API on E2E_API_BASE_URL (default
 * http://127.0.0.1:3000/api) connected to the database in apps/api/.env.
 *
 * Run:
 *   yarn workspace @lucky/api jest --config ./test/jest-e2e.json --runInBand \
 *     --forceExit test/orders/checkout-promotion.http.e2e-spec.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';

jest.setTimeout(60_000);

function resolveDatabaseUrl(): string {
  const fromEnv = process.env.DATABASE_URL;
  if (fromEnv) return fromEnv;

  const envPath = path.resolve(__dirname, '../../.env');
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      if (key !== 'DATABASE_URL') continue;
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      return value;
    }
  }

  throw new Error('DATABASE_URL not found in env or apps/api/.env');
}

const API_BASE = (
  process.env.E2E_API_BASE_URL ?? 'http://127.0.0.1:3000/api'
).replace(/\/$/, '');
const prisma = new PrismaClient({
  datasources: { db: { url: resolveDatabaseUrl() } },
});

const TAG = `promo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const LOGIN_EMAIL = `${TAG}@example.com`;
const LOGIN_PHONE_KEY = `em_${createHash('md5').update(LOGIN_EMAIL).digest('hex').slice(0, 17)}`;

const createdTreasureIds: string[] = [];
const createdCouponIds: string[] = [];
const createdSessionIds: string[] = [];

let token = '';
let userId = '';

interface ApiResult {
  status: number;
  body: any;
}

async function rawRequest(
  method: string,
  route: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${API_BASE}${route}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text };
  }
  return { status: res.status, body: parsed };
}

async function waitForApi(): Promise<void> {
  const deadline = Date.now() + 15_000;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${API_BASE}/v1/health`);
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`API not reachable at ${API_BASE}: ${lastError}`);
}

async function loginTestUser(): Promise<{ token: string; userId: string }> {
  const sendRes = await rawRequest('POST', '/v1/auth/email/send-code', {
    body: { email: LOGIN_EMAIL },
  });
  if (sendRes.status !== 200 || sendRes.body?.code !== 10000) {
    throw new Error(
      `send-code failed: HTTP ${sendRes.status} ${JSON.stringify(sendRes.body)}`,
    );
  }
  const code = sendRes.body?.data?.devCode;
  if (!code) {
    throw new Error(
      'send-code did not return devCode; local API must run in non-production',
    );
  }

  const loginRes = await rawRequest('POST', '/v1/auth/email/login', {
    body: { email: LOGIN_EMAIL, code },
  });
  const data = loginRes.body?.data;
  const accessToken = data?.tokens?.accessToken;
  if (loginRes.status !== 200 || !accessToken || !data?.id) {
    throw new Error(
      `email login failed: HTTP ${loginRes.status} code=${loginRes.body?.code} message=${loginRes.body?.message}`,
    );
  }
  return { token: accessToken, userId: data.id };
}

async function checkout(body: Record<string, unknown>): Promise<ApiResult> {
  return rawRequest('POST', '/v1/orders/checkout', { token, body });
}

async function preview(body: Record<string, unknown>): Promise<ApiResult> {
  return rawRequest('POST', '/v1/orders/checkout/preview', { token, body });
}

async function createTreasure(
  price: number | string,
  opts: { stock?: number } = {},
) {
  const treasure = await prisma.treasure.create({
    data: {
      treasureName: `E2E promotion ${TAG}`,
      unitAmount: price,
      soloAmount: price,
      seqShelvesQuantity: opts.stock ?? 5,
      seqBuyQuantity: 0,
      state: 1,
    },
  });
  createdTreasureIds.push(treasure.treasureId);
  return treasure;
}

async function createCoupon(opts: {
  discountValue: number | string;
  minPurchase?: number | string;
}) {
  const coupon = await prisma.coupon.create({
    data: {
      couponName: `E2E promotion ${TAG}`,
      couponType: 1,
      discountType: 1,
      discountValue: opts.discountValue,
      minPurchase: opts.minPurchase ?? 0,
      issueType: 1,
      totalQuantity: -1,
      perUserLimit: -1,
      validType: 1,
      status: 1,
    },
  });
  createdCouponIds.push(coupon.id);
  return coupon;
}

async function createUserCoupon(
  couponId: string,
  opts: {
    status?: number;
    discountAmount?: number | string | null;
    usedAt?: Date | null;
    validEndAt?: Date;
  } = {},
) {
  const now = Date.now();
  return prisma.userCoupon.create({
    data: {
      userId,
      couponId,
      receiveType: 1,
      status: opts.status ?? 0,
      discountAmount: opts.discountAmount ?? null,
      usedAt: opts.usedAt ?? null,
      validStartAt: new Date(now - 60 * 60 * 1000),
      validEndAt: opts.validEndAt ?? new Date(now + 24 * 60 * 60 * 1000),
    },
  });
}

async function createFlashSale(opts: {
  treasureId: string;
  flashPrice: number | string;
  flashStock?: number;
  sessionStatus?: number;
  startTime?: Date;
  endTime?: Date;
}) {
  const now = Date.now();
  const session = await prisma.flashSaleSession.create({
    data: {
      title: `E2E ${TAG}`.slice(0, 50),
      startTime: opts.startTime ?? new Date(now - 60 * 60 * 1000),
      endTime: opts.endTime ?? new Date(now + 60 * 60 * 1000),
      status: opts.sessionStatus ?? 1,
    },
  });
  createdSessionIds.push(session.id);
  const product = await prisma.flashSaleProduct.create({
    data: {
      sessionId: session.id,
      treasureId: opts.treasureId,
      flashStock: opts.flashStock ?? 5,
      flashPrice: opts.flashPrice,
    },
  });
  return { session, product };
}

async function resetWallet(realBalance: number, coinBalance: number | string) {
  await prisma.userWallet.upsert({
    where: { userId },
    create: {
      userId,
      realBalance,
      coinBalance,
      frozenBalance: 0,
      totalRecharge: 0,
      totalWithdraw: 0,
    },
    update: {
      realBalance,
      coinBalance,
      frozenBalance: 0,
    },
  });
}

function money(value: Prisma.Decimal | number | string): string {
  return new Prisma.Decimal(value).toFixed(2);
}

beforeAll(async () => {
  await waitForApi();
  const session = await loginTestUser();
  token = session.token;
  userId = session.userId;
});

afterAll(async () => {
  try {
    await prisma.walletTransaction.deleteMany({ where: { userId } });
    await prisma.order.deleteMany({ where: { userId } });
    await prisma.luckyDrawTicket.deleteMany({ where: { userId } });
    await prisma.userCoupon.deleteMany({ where: { userId } });
    await prisma.userWallet.deleteMany({ where: { userId } });
    if (userId) {
      await prisma.user.deleteMany({ where: { id: userId } });
    }
    if (createdTreasureIds.length > 0) {
      await prisma.flashSaleProduct.deleteMany({
        where: { treasureId: { in: createdTreasureIds } },
      });
    }
    if (createdSessionIds.length > 0) {
      await prisma.flashSaleSession.deleteMany({
        where: { id: { in: createdSessionIds } },
      });
    }
    if (createdCouponIds.length > 0) {
      await prisma.coupon.deleteMany({
        where: { id: { in: createdCouponIds } },
      });
    }
    if (createdTreasureIds.length > 0) {
      await prisma.treasure.deleteMany({
        where: { treasureId: { in: createdTreasureIds } },
      });
    }
    await prisma.smsVerificationCode.deleteMany({
      where: { phone: LOGIN_PHONE_KEY },
    });
  } finally {
    await prisma.$disconnect();
  }
});

describe('POST /api/v1/orders/checkout promotion e2e', () => {
  it('单券：按固定金额减免，仅消耗该券', async () => {
    const treasure = await createTreasure(100);
    const coupon = await createCoupon({ discountValue: 10 });
    const userCoupon = await createUserCoupon(coupon.id);
    await resetWallet(1000, 0);

    const res = await checkout({
      treasureId: treasure.treasureId,
      entries: 1,
      isGroup: false,
      paymentMethod: 1,
      couponId: userCoupon.id,
    });

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(10000);
    const data = res.body.data;
    expect(data.orderId).toBeTruthy();
    expect(data.lotteryTickets).toEqual([]);
    expect(data.promotion).toEqual({
      selected: 'coupon',
      originalAmount: '100.00',
      couponAmount: '10.00',
      coinAmount: '0.00',
      finalAmount: '90.00',
      unappliedReasons: [],
    });

    const order = await prisma.order.findUniqueOrThrow({
      where: { orderId: data.orderId },
    });
    expect(order.userCouponId).toBe(userCoupon.id);
    expect(order.flashSaleProductId).toBeNull();
    expect(money(order.unitPrice)).toBe('100.00');
    expect(money(order.originalAmount)).toBe('100.00');
    expect(money(order.couponAmount)).toBe('10.00');
    expect(money(order.coinAmount)).toBe('0.00');
    expect(money(order.finalAmount)).toBe('90.00');
    expect(money(order.coinUsed)).toBe('0.00');

    const usedCoupon = await prisma.userCoupon.findUniqueOrThrow({
      where: { id: userCoupon.id },
    });
    expect(usedCoupon.status).toBe(1);
    expect(usedCoupon.usedAt).not.toBeNull();
    expect(money(usedCoupon.discountAmount ?? 0)).toBe('10.00');

    const wallet = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(money(wallet.realBalance)).toBe('910.00');
    expect(money(wallet.coinBalance)).toBe('0.00');

    const treasureAfter = await prisma.treasure.findUniqueOrThrow({
      where: { treasureId: treasure.treasureId },
    });
    expect(treasureAfter.seqBuyQuantity).toBe(1);

    const txns = await prisma.walletTransaction.findMany({
      where: { userId, relatedId: data.orderId },
    });
    expect(txns).toHaveLength(1);
    expect(txns[0].balanceType).toBe(1);
    expect(money(txns[0].amount)).toBe('-90.00');
  });

  it('闪购优于券：选闪购，券保留未使用', async () => {
    const treasure = await createTreasure(100);
    const coupon = await createCoupon({ discountValue: 10 });
    const userCoupon = await createUserCoupon(coupon.id);
    const flash = await createFlashSale({
      treasureId: treasure.treasureId,
      flashPrice: 70,
      flashStock: 5,
    });
    await resetWallet(1000, 0);

    const res = await checkout({
      treasureId: treasure.treasureId,
      entries: 1,
      isGroup: false,
      paymentMethod: 1,
      couponId: userCoupon.id,
      flashSaleProductId: flash.product.id,
    });

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.promotion).toEqual({
      selected: 'flash_sale',
      originalAmount: '70.00',
      couponAmount: '0.00',
      coinAmount: '0.00',
      finalAmount: '70.00',
      unappliedReasons: [
        {
          code: 'COUPON_NOT_SELECTED_FLASH_BETTER',
          message:
            'Coupon was not applied because the flash sale price is lower.',
        },
      ],
    });

    const order = await prisma.order.findUniqueOrThrow({
      where: { orderId: data.orderId },
    });
    expect(order.userCouponId).toBeNull();
    expect(order.flashSaleProductId).toBe(flash.product.id);
    expect(money(order.unitPrice)).toBe('70.00');
    expect(money(order.originalAmount)).toBe('70.00');
    expect(money(order.couponAmount)).toBe('0.00');
    expect(money(order.finalAmount)).toBe('70.00');

    const keptCoupon = await prisma.userCoupon.findUniqueOrThrow({
      where: { id: userCoupon.id },
    });
    expect(keptCoupon.status).toBe(0);
    expect(keptCoupon.usedAt).toBeNull();
    expect(keptCoupon.discountAmount).toBeNull();

    const flashAfter = await prisma.flashSaleProduct.findUniqueOrThrow({
      where: { id: flash.product.id },
    });
    expect(flashAfter.flashStock).toBe(4);

    const wallet = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(money(wallet.realBalance)).toBe('930.00');

    const txns = await prisma.walletTransaction.findMany({
      where: { userId, relatedId: data.orderId },
    });
    expect(txns).toHaveLength(1);
    expect(txns[0].balanceType).toBe(1);
    expect(money(txns[0].amount)).toBe('-70.00');
  });

  it('券优于闪购：选券，闪购库存不扣减', async () => {
    const treasure = await createTreasure(100);
    const coupon = await createCoupon({ discountValue: 30 });
    const userCoupon = await createUserCoupon(coupon.id);
    const flash = await createFlashSale({
      treasureId: treasure.treasureId,
      flashPrice: 80,
      flashStock: 5,
    });
    await resetWallet(1000, 0);

    const res = await checkout({
      treasureId: treasure.treasureId,
      entries: 1,
      isGroup: false,
      paymentMethod: 1,
      couponId: userCoupon.id,
      flashSaleProductId: flash.product.id,
    });

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.promotion).toEqual({
      selected: 'coupon',
      originalAmount: '100.00',
      couponAmount: '30.00',
      coinAmount: '0.00',
      finalAmount: '70.00',
      unappliedReasons: [
        {
          code: 'FLASH_SALE_NOT_SELECTED_COUPON_BETTER',
          message:
            'Flash sale was not applied because the coupon price is lower.',
        },
      ],
    });

    const order = await prisma.order.findUniqueOrThrow({
      where: { orderId: data.orderId },
    });
    expect(order.userCouponId).toBe(userCoupon.id);
    expect(order.flashSaleProductId).toBeNull();
    expect(money(order.unitPrice)).toBe('100.00');
    expect(money(order.finalAmount)).toBe('70.00');

    const usedCoupon = await prisma.userCoupon.findUniqueOrThrow({
      where: { id: userCoupon.id },
    });
    expect(usedCoupon.status).toBe(1);

    const flashAfter = await prisma.flashSaleProduct.findUniqueOrThrow({
      where: { id: flash.product.id },
    });
    expect(flashAfter.flashStock).toBe(5);

    const wallet = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(money(wallet.realBalance)).toBe('930.00');
  });

  it('同额平局：优先闪购并保留券', async () => {
    const treasure = await createTreasure(100);
    const coupon = await createCoupon({ discountValue: 30 });
    const userCoupon = await createUserCoupon(coupon.id);
    const flash = await createFlashSale({
      treasureId: treasure.treasureId,
      flashPrice: 70,
      flashStock: 5,
    });
    await resetWallet(1000, 0);

    const res = await checkout({
      treasureId: treasure.treasureId,
      entries: 1,
      isGroup: false,
      paymentMethod: 1,
      couponId: userCoupon.id,
      flashSaleProductId: flash.product.id,
    });

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.promotion).toEqual({
      selected: 'flash_sale',
      originalAmount: '70.00',
      couponAmount: '0.00',
      coinAmount: '0.00',
      finalAmount: '70.00',
      unappliedReasons: [
        {
          code: 'COUPON_NOT_SELECTED_FLASH_EQUAL',
          message:
            'Coupon was not applied because the flash sale price is equal and flash sale is preferred.',
        },
      ],
    });

    const order = await prisma.order.findUniqueOrThrow({
      where: { orderId: data.orderId },
    });
    expect(order.userCouponId).toBeNull();
    expect(order.flashSaleProductId).toBe(flash.product.id);
    expect(money(order.finalAmount)).toBe('70.00');

    const keptCoupon = await prisma.userCoupon.findUniqueOrThrow({
      where: { id: userCoupon.id },
    });
    expect(keptCoupon.status).toBe(0);
    expect(keptCoupon.usedAt).toBeNull();

    const flashAfter = await prisma.flashSaleProduct.findUniqueOrThrow({
      where: { id: flash.product.id },
    });
    expect(flashAfter.flashStock).toBe(4);

    const wallet = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(money(wallet.realBalance)).toBe('930.00');
  });

  it('券与金币叠加：金币只抵扣券后剩余应付', async () => {
    const cfg = await prisma.systemConfig.findUnique({
      where: { key: 'exchange_rate' },
    });
    const rate = new Prisma.Decimal(cfg?.value ? Number(cfg.value) : 10);
    expect(rate.gt(0)).toBe(true);

    const treasure = await createTreasure(100);
    const coupon = await createCoupon({ discountValue: 20 });
    const userCoupon = await createUserCoupon(coupon.id);
    const coins = rate.mul(50);
    await resetWallet(1000, coins.toFixed(0));

    const res = await checkout({
      treasureId: treasure.treasureId,
      entries: 1,
      isGroup: false,
      paymentMethod: 2,
      couponId: userCoupon.id,
    });

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.promotion).toEqual({
      selected: 'coupon',
      originalAmount: '100.00',
      couponAmount: '20.00',
      coinAmount: '50.00',
      finalAmount: '30.00',
      unappliedReasons: [],
    });

    const order = await prisma.order.findUniqueOrThrow({
      where: { orderId: data.orderId },
    });
    expect(money(order.originalAmount)).toBe('100.00');
    expect(money(order.couponAmount)).toBe('20.00');
    expect(money(order.coinAmount)).toBe('50.00');
    expect(money(order.finalAmount)).toBe('30.00');
    expect(money(order.coinUsed)).toBe(money(coins));

    const usedCoupon = await prisma.userCoupon.findUniqueOrThrow({
      where: { id: userCoupon.id },
    });
    expect(usedCoupon.status).toBe(1);
    expect(money(usedCoupon.discountAmount ?? 0)).toBe('20.00');

    const wallet = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(money(wallet.realBalance)).toBe('970.00');
    expect(money(wallet.coinBalance)).toBe('0.00');

    const txns = await prisma.walletTransaction.findMany({
      where: { userId, relatedId: data.orderId },
    });
    const coinTxns = txns.filter((t) => t.balanceType === 2);
    const cashTxns = txns.filter((t) => t.balanceType === 1);
    expect(coinTxns).toHaveLength(1);
    expect(money(coinTxns[0].amount)).toBe(money(coins.neg()));
    expect(cashTxns).toHaveLength(1);
    expect(money(cashTxns[0].amount)).toBe('-30.00');
  });

  it('券减免超过应付：截断到 0，不产生负数也不扣现金', async () => {
    const treasure = await createTreasure(50);
    const coupon = await createCoupon({ discountValue: 100 });
    const userCoupon = await createUserCoupon(coupon.id);
    await resetWallet(1000, 0);

    const res = await checkout({
      treasureId: treasure.treasureId,
      entries: 1,
      isGroup: false,
      paymentMethod: 1,
      couponId: userCoupon.id,
    });

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.promotion).toEqual({
      selected: 'coupon',
      originalAmount: '50.00',
      couponAmount: '50.00',
      coinAmount: '0.00',
      finalAmount: '0.00',
      unappliedReasons: [],
    });

    const order = await prisma.order.findUniqueOrThrow({
      where: { orderId: data.orderId },
    });
    expect(money(order.originalAmount)).toBe('50.00');
    expect(money(order.couponAmount)).toBe('50.00');
    expect(money(order.finalAmount)).toBe('0.00');

    const usedCoupon = await prisma.userCoupon.findUniqueOrThrow({
      where: { id: userCoupon.id },
    });
    expect(usedCoupon.status).toBe(1);
    expect(money(usedCoupon.discountAmount ?? 0)).toBe('50.00');

    const wallet = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(money(wallet.realBalance)).toBe('1000.00');

    const txns = await prisma.walletTransaction.findMany({
      where: { userId, relatedId: data.orderId },
    });
    expect(txns).toHaveLength(0);
  });

  it('无效优惠券：明确拒绝且不扣任何资源', async () => {
    const couponCases: Array<{
      name: string;
      expectedMessage: string;
      prepare: (treasureId: string) => Promise<{
        couponId: string;
        userCouponId?: string;
      }>;
      expectedStatus?: number;
    }> = [
      {
        name: '已使用券',
        expectedMessage: 'Coupon has already been used.',
        prepare: async () => {
          const coupon = await createCoupon({ discountValue: 10 });
          const uc = await createUserCoupon(coupon.id, {
            status: 1,
            usedAt: new Date(),
            discountAmount: 10,
          });
          return { couponId: uc.id, userCouponId: uc.id };
        },
        expectedStatus: 1,
      },
      {
        name: '过期券（状态）',
        expectedMessage: 'Coupon has expired.',
        prepare: async () => {
          const coupon = await createCoupon({ discountValue: 10 });
          const uc = await createUserCoupon(coupon.id, { status: 2 });
          return { couponId: uc.id, userCouponId: uc.id };
        },
        expectedStatus: 2,
      },
      {
        name: '过期券（有效期已过）',
        expectedMessage: 'Coupon has expired.',
        prepare: async () => {
          const coupon = await createCoupon({ discountValue: 10 });
          const uc = await createUserCoupon(coupon.id, {
            status: 0,
            validEndAt: new Date(Date.now() - 60_000),
          });
          return { couponId: uc.id, userCouponId: uc.id };
        },
        expectedStatus: 0,
      },
      {
        name: '未达门槛',
        expectedMessage:
          'Order amount does not meet coupon minimum purchase requirement.',
        prepare: async () => {
          const coupon = await createCoupon({
            discountValue: 10,
            minPurchase: 200,
          });
          const uc = await createUserCoupon(coupon.id);
          return { couponId: uc.id, userCouponId: uc.id };
        },
        expectedStatus: 0,
      },
      {
        name: '不存在/不属于用户的券',
        expectedMessage: 'Invalid or already used coupon.',
        prepare: async () => ({
          couponId: `missing_${TAG}`.slice(0, 32),
        }),
      },
    ];

    for (const c of couponCases) {
      const treasure = await createTreasure(100);
      await resetWallet(1000, 0);
      const { couponId, userCouponId } = await c.prepare(treasure.treasureId);
      const orderCountBefore = await prisma.order.count({ where: { userId } });
      const txnCountBefore = await prisma.walletTransaction.count({
        where: { userId },
      });

      const res = await checkout({
        treasureId: treasure.treasureId,
        entries: 1,
        isGroup: false,
        paymentMethod: 1,
        couponId,
      });

      expect({ case: c.name, status: res.status }).toEqual({
        case: c.name,
        status: 400,
      });
      expect({ case: c.name, message: res.body?.message }).toEqual({
        case: c.name,
        message: c.expectedMessage,
      });

      const treasureAfter = await prisma.treasure.findUniqueOrThrow({
        where: { treasureId: treasure.treasureId },
      });
      expect({ case: c.name, bought: treasureAfter.seqBuyQuantity }).toEqual({
        case: c.name,
        bought: 0,
      });
      expect(await prisma.order.count({ where: { userId } })).toBe(
        orderCountBefore,
      );
      expect(await prisma.walletTransaction.count({ where: { userId } })).toBe(
        txnCountBefore,
      );

      const wallet = await prisma.userWallet.findUniqueOrThrow({
        where: { userId },
      });
      expect({ case: c.name, real: money(wallet.realBalance) }).toEqual({
        case: c.name,
        real: '1000.00',
      });
      expect({ case: c.name, coin: money(wallet.coinBalance) }).toEqual({
        case: c.name,
        coin: '0.00',
      });

      if (userCouponId) {
        const uc = await prisma.userCoupon.findUniqueOrThrow({
          where: { id: userCouponId },
        });
        expect({ case: c.name, couponStatus: uc.status }).toEqual({
          case: c.name,
          couponStatus: c.expectedStatus ?? 0,
        });
      }
    }
  });

  it('无效闪购：明确拒绝且不扣券、闪购库存、商品库存或余额', async () => {
    const flashCases: Array<{
      name: string;
      expectedMessage: string;
      prepare: (treasureId: string) => Promise<{
        flashSaleProductId: string;
        flashProductId?: string;
        expectedStock?: number;
      }>;
    }> = [
      {
        name: '场次未启用',
        expectedMessage: 'Flash sale session is not active',
        prepare: async (treasureId) => {
          const flash = await createFlashSale({
            treasureId,
            flashPrice: 70,
            flashStock: 5,
            sessionStatus: 0,
          });
          return {
            flashSaleProductId: flash.product.id,
            flashProductId: flash.product.id,
            expectedStock: 5,
          };
        },
      },
      {
        name: '场次未开始',
        expectedMessage: 'Flash sale is not in progress',
        prepare: async (treasureId) => {
          const now = Date.now();
          const flash = await createFlashSale({
            treasureId,
            flashPrice: 70,
            flashStock: 5,
            startTime: new Date(now + 60 * 60 * 1000),
            endTime: new Date(now + 2 * 60 * 60 * 1000),
          });
          return {
            flashSaleProductId: flash.product.id,
            flashProductId: flash.product.id,
            expectedStock: 5,
          };
        },
      },
      {
        name: '场次已结束',
        expectedMessage: 'Flash sale is not in progress',
        prepare: async (treasureId) => {
          const now = Date.now();
          const flash = await createFlashSale({
            treasureId,
            flashPrice: 70,
            flashStock: 5,
            startTime: new Date(now - 2 * 60 * 60 * 1000),
            endTime: new Date(now - 60 * 60 * 1000),
          });
          return {
            flashSaleProductId: flash.product.id,
            flashProductId: flash.product.id,
            expectedStock: 5,
          };
        },
      },
      {
        name: '闪购库存不足',
        expectedMessage: 'Flash sale stock insufficient',
        prepare: async (treasureId) => {
          const flash = await createFlashSale({
            treasureId,
            flashPrice: 70,
            flashStock: 0,
          });
          return {
            flashSaleProductId: flash.product.id,
            flashProductId: flash.product.id,
            expectedStock: 0,
          };
        },
      },
      {
        name: '闪购商品与结算商品不匹配',
        expectedMessage: 'Flash sale product mismatch',
        prepare: async () => {
          const otherTreasure = await createTreasure(100);
          const flash = await createFlashSale({
            treasureId: otherTreasure.treasureId,
            flashPrice: 70,
            flashStock: 5,
          });
          return {
            flashSaleProductId: flash.product.id,
            flashProductId: flash.product.id,
            expectedStock: 5,
          };
        },
      },
      {
        name: '闪购记录不存在',
        expectedMessage: 'Flash sale product not found',
        prepare: async () => ({
          flashSaleProductId: `missing_${TAG}`.slice(0, 32),
        }),
      },
    ];

    for (const c of flashCases) {
      const treasure = await createTreasure(100);
      const coupon = await createCoupon({ discountValue: 10 });
      const userCoupon = await createUserCoupon(coupon.id);
      await resetWallet(1000, 0);
      const prepared = await c.prepare(treasure.treasureId);
      const orderCountBefore = await prisma.order.count({ where: { userId } });
      const txnCountBefore = await prisma.walletTransaction.count({
        where: { userId },
      });

      const res = await checkout({
        treasureId: treasure.treasureId,
        entries: 1,
        isGroup: false,
        paymentMethod: 1,
        couponId: userCoupon.id,
        flashSaleProductId: prepared.flashSaleProductId,
      });

      expect({ case: c.name, status: res.status }).toEqual({
        case: c.name,
        status: 400,
      });
      expect({ case: c.name, message: res.body?.message }).toEqual({
        case: c.name,
        message: c.expectedMessage,
      });

      const uc = await prisma.userCoupon.findUniqueOrThrow({
        where: { id: userCoupon.id },
      });
      expect({ case: c.name, couponStatus: uc.status }).toEqual({
        case: c.name,
        couponStatus: 0,
      });
      expect({ case: c.name, couponUsedAt: uc.usedAt }).toEqual({
        case: c.name,
        couponUsedAt: null,
      });
      expect({ case: c.name, couponDiscount: uc.discountAmount }).toEqual({
        case: c.name,
        couponDiscount: null,
      });

      if (prepared.flashProductId) {
        const flashAfter = await prisma.flashSaleProduct.findUniqueOrThrow({
          where: { id: prepared.flashProductId },
        });
        expect({ case: c.name, flashStock: flashAfter.flashStock }).toEqual({
          case: c.name,
          flashStock: prepared.expectedStock,
        });
      }

      const treasureAfter = await prisma.treasure.findUniqueOrThrow({
        where: { treasureId: treasure.treasureId },
      });
      expect({ case: c.name, bought: treasureAfter.seqBuyQuantity }).toEqual({
        case: c.name,
        bought: 0,
      });
      expect(await prisma.order.count({ where: { userId } })).toBe(
        orderCountBefore,
      );
      expect(await prisma.walletTransaction.count({ where: { userId } })).toBe(
        txnCountBefore,
      );

      const wallet = await prisma.userWallet.findUniqueOrThrow({
        where: { userId },
      });
      expect({ case: c.name, real: money(wallet.realBalance) }).toEqual({
        case: c.name,
        real: '1000.00',
      });
      expect({ case: c.name, coin: money(wallet.coinBalance) }).toEqual({
        case: c.name,
        coin: '0.00',
      });
    }
  });

  it('预览只读：与结算结果一致且不消耗券、库存、金币或创建订单', async () => {
    const treasure = await createTreasure(100, { stock: 5 });
    const coupon = await createCoupon({ discountValue: 30 });
    const userCoupon = await createUserCoupon(coupon.id);
    const flash = await createFlashSale({
      treasureId: treasure.treasureId,
      flashPrice: 90,
      flashStock: 5,
    });
    await resetWallet(1000, 100);

    const body = {
      treasureId: treasure.treasureId,
      entries: 1,
      isGroup: false,
      paymentMethod: 2,
      couponId: userCoupon.id,
      flashSaleProductId: flash.product.id,
    };

    const orderCountBefore = await prisma.order.count({ where: { userId } });
    const txnCountBefore = await prisma.walletTransaction.count({
      where: { userId },
    });

    const previewRes = await preview(body);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.code).toBe(10000);
    expect(previewRes.body.data).toEqual({
      selected: 'coupon',
      originalAmount: '100.00',
      couponAmount: '30.00',
      coinAmount: '10.00',
      finalAmount: '60.00',
      unappliedReasons: [
        {
          code: 'FLASH_SALE_NOT_SELECTED_COUPON_BETTER',
          message:
            'Flash sale was not applied because the coupon price is lower.',
        },
      ],
    });

    const ucBefore = await prisma.userCoupon.findUniqueOrThrow({
      where: { id: userCoupon.id },
    });
    expect(ucBefore.status).toBe(0);
    expect(ucBefore.usedAt).toBeNull();
    expect(ucBefore.discountAmount).toBeNull();

    const flashBefore = await prisma.flashSaleProduct.findUniqueOrThrow({
      where: { id: flash.product.id },
    });
    expect(flashBefore.flashStock).toBe(5);

    const treasureBefore = await prisma.treasure.findUniqueOrThrow({
      where: { treasureId: treasure.treasureId },
    });
    expect(treasureBefore.seqBuyQuantity).toBe(0);

    const walletBefore = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(money(walletBefore.realBalance)).toBe('1000.00');
    expect(money(walletBefore.coinBalance)).toBe('100.00');

    expect(await prisma.order.count({ where: { userId } })).toBe(
      orderCountBefore,
    );
    expect(await prisma.walletTransaction.count({ where: { userId } })).toBe(
      txnCountBefore,
    );

    const checkoutRes = await checkout(body);
    expect(checkoutRes.status).toBe(200);
    expect(checkoutRes.body.code).toBe(10000);
    expect(checkoutRes.body.data.promotion).toEqual(previewRes.body.data);

    const ucAfter = await prisma.userCoupon.findUniqueOrThrow({
      where: { id: userCoupon.id },
    });
    expect(ucAfter.status).toBe(1);
    expect(money(ucAfter.discountAmount ?? 0)).toBe('30.00');

    const flashAfter = await prisma.flashSaleProduct.findUniqueOrThrow({
      where: { id: flash.product.id },
    });
    expect(flashAfter.flashStock).toBe(5);

    const walletAfter = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(money(walletAfter.realBalance)).toBe('940.00');
    expect(money(walletAfter.coinBalance)).toBe('0.00');
  });

  it('预览无效券与不可购买商品时返回明确业务错误且不写库', async () => {
    const treasure = await createTreasure(100, { stock: 5 });
    const coupon = await createCoupon({ discountValue: 10 });
    const usedCoupon = await createUserCoupon(coupon.id, {
      status: 1,
      usedAt: new Date(),
      discountAmount: 10,
    });
    await resetWallet(1000, 0);

    const orderCountBefore = await prisma.order.count({ where: { userId } });

    const invalidCoupon = await preview({
      treasureId: treasure.treasureId,
      entries: 1,
      isGroup: false,
      paymentMethod: 1,
      couponId: usedCoupon.id,
    });
    expect(invalidCoupon.status).toBe(400);
    expect(invalidCoupon.body?.message).toBe('Coupon has already been used.');

    const missingTreasure = await preview({
      treasureId: `missing_${TAG}`,
      entries: 1,
      isGroup: false,
      paymentMethod: 1,
    });
    expect(missingTreasure.status).toBe(400);
    expect(missingTreasure.body?.message).toBe(
      'treasure not available for purchase',
    );

    expect(await prisma.order.count({ where: { userId } })).toBe(
      orderCountBefore,
    );
    const wallet = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(money(wallet.realBalance)).toBe('1000.00');
    const treasureAfter = await prisma.treasure.findUniqueOrThrow({
      where: { treasureId: treasure.treasureId },
    });
    expect(treasureAfter.seqBuyQuantity).toBe(0);
  });

  it('并发重复提交同一张券：只允许一次成功', async () => {
    const treasure = await createTreasure(100, { stock: 5 });
    const coupon = await createCoupon({ discountValue: 10 });
    const userCoupon = await createUserCoupon(coupon.id);
    await resetWallet(1000, 0);

    const body = {
      treasureId: treasure.treasureId,
      entries: 1,
      isGroup: false,
      paymentMethod: 1,
      couponId: userCoupon.id,
    };
    const results = await Promise.all([checkout(body), checkout(body)]);
    const statuses = results.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([200, 400]);

    const success = results.find((r) => r.status === 200)!;
    const failure = results.find((r) => r.status === 400)!;
    expect(success.body.code).toBe(10000);
    expect(success.body.data.promotion.selected).toBe('coupon');
    expect(failure.body?.message).toBe('Coupon has already been used.');

    const orders = await prisma.order.findMany({
      where: { userId, treasureId: treasure.treasureId },
    });
    expect(orders).toHaveLength(1);
    expect(orders[0].orderId).toBe(success.body.data.orderId);

    const uc = await prisma.userCoupon.findUniqueOrThrow({
      where: { id: userCoupon.id },
    });
    expect(uc.status).toBe(1);
    expect(money(uc.discountAmount ?? 0)).toBe('10.00');

    const treasureAfter = await prisma.treasure.findUniqueOrThrow({
      where: { treasureId: treasure.treasureId },
    });
    expect(treasureAfter.seqBuyQuantity).toBe(1);

    const wallet = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(money(wallet.realBalance)).toBe('910.00');

    const txns = await prisma.walletTransaction.findMany({
      where: { userId, relatedId: success.body.data.orderId },
    });
    expect(txns).toHaveLength(1);
    expect(money(txns[0].amount)).toBe('-90.00');
  });
});
