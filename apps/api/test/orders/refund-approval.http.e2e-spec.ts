/**
 * Refund approval — real-backend e2e.
 *
 * Hits the running local API so global pipes, guards, interceptors and filters
 * run as in production, and verifies real PostgreSQL side effects.
 *
 * Prerequisites: local API on E2E_API_BASE_URL (default
 * http://127.0.0.1:3000/api) connected to the database in apps/api/.env.
 * Admin token via E2E_ADMIN_TOKEN, or E2E_ADMIN_USERNAME/E2E_ADMIN_PASSWORD
 * (local dev admin login).
 *
 * Run:
 *   E2E_ADMIN_USERNAME=... E2E_ADMIN_PASSWORD=... \
 *   yarn workspace @lucky/api jest --config ./test/jest-e2e.json --runInBand \
 *     --forceExit test/orders/refund-approval.http.e2e-spec.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  ORDER_STATUS,
  REFUND_STATUS,
  PaymentMethod,
  TRANSACTION_TYPE,
} from '@lucky/shared';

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

const TAG = `refund_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const LOGIN_EMAIL = `${TAG}@example.com`;
const LOGIN_PHONE_KEY = `em_${createHash('md5').update(LOGIN_EMAIL).digest('hex').slice(0, 17)}`;

const createdTreasureIds: string[] = [];

let token = '';
let userId = '';
let adminToken = '';
let adminId = '';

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

async function loginAdmin(): Promise<{ token: string; adminId: string }> {
  if (process.env.E2E_ADMIN_TOKEN) {
    return { token: process.env.E2E_ADMIN_TOKEN, adminId: '' };
  }

  const username = process.env.E2E_ADMIN_USERNAME;
  const password = process.env.E2E_ADMIN_PASSWORD;
  if (!username || !password) {
    throw new Error(
      'Set E2E_ADMIN_TOKEN or E2E_ADMIN_USERNAME/E2E_ADMIN_PASSWORD to run refund e2e',
    );
  }

  const res = await rawRequest('POST', '/v1/auth/admin/login', {
    body: { username, password },
  });
  const data = res.body?.data;
  const accessToken =
    data?.tokens?.accessToken ?? res.body?.tokens?.accessToken;
  const id = data?.userInfo?.id ?? data?.id ?? '';
  if (res.status !== 200 || !accessToken) {
    throw new Error(
      `admin login failed: HTTP ${res.status} code=${res.body?.code} message=${res.body?.message}`,
    );
  }
  return { token: accessToken, adminId: id };
}

async function createTreasure(price: number) {
  const treasure = await prisma.treasure.create({
    data: {
      treasureName: `E2E refund ${TAG}`,
      unitAmount: price,
      soloAmount: price,
      seqShelvesQuantity: 5,
      seqBuyQuantity: 0,
      state: 1,
    },
  });
  createdTreasureIds.push(treasure.treasureId);
  return treasure;
}

async function resetWallet(realBalance: number, coinBalance: string | number) {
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

async function getWallet() {
  return prisma.userWallet.findUniqueOrThrow({ where: { userId } });
}

async function getExchangeRate(): Promise<Prisma.Decimal> {
  const cfg = await prisma.systemConfig.findUnique({
    where: { key: 'exchange_rate' },
  });
  return new Prisma.Decimal(cfg?.value ? Number(cfg.value) : 10);
}

async function checkout(body: Record<string, unknown>): Promise<ApiResult> {
  return rawRequest('POST', '/v1/orders/checkout', { token, body });
}

async function applyRefund(orderId: string): Promise<ApiResult> {
  return rawRequest('POST', '/v1/orders/refund/apply', {
    token,
    body: { orderId, reason: 'e2e refund approval' },
  });
}

async function approveRefund(orderId: string): Promise<ApiResult> {
  return rawRequest('POST', '/v1/admin/order/refund/approve', {
    token: adminToken,
    body: { orderId },
  });
}

beforeAll(async () => {
  await waitForApi();
  const session = await loginTestUser();
  token = session.token;
  userId = session.userId;
  const admin = await loginAdmin();
  adminToken = admin.token;
  adminId = admin.adminId;
});

afterAll(async () => {
  try {
    await prisma.walletTransaction.deleteMany({ where: { userId } });
    await prisma.order.deleteMany({ where: { userId } });
    await prisma.luckyDrawTicket.deleteMany({ where: { userId } });
    await prisma.userWallet.deleteMany({ where: { userId } });
    if (userId) {
      await prisma.user.deleteMany({ where: { id: userId } });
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

describe('POST /api/v1/admin/order/refund/approve e2e', () => {
  it('非余额 paymentMethod 订单审核通过后退回钱包现金与金币并置为 REFUNDED', async () => {
    const rate = await getExchangeRate();
    const coins = rate.mul(10).toFixed(0);
    const initialRealBalance = 1000;
    const initialCoinBalance = coins;
    const treasure = await createTreasure(100);
    await resetWallet(initialRealBalance, initialCoinBalance);

    const checkoutRes = await checkout({
      treasureId: treasure.treasureId,
      entries: 1,
      isGroup: false,
      paymentMethod: 2,
    });
    expect(checkoutRes.status).toBe(200);
    expect(checkoutRes.body.code).toBe(10000);
    const orderId = checkoutRes.body.data.orderId as string;
    expect(orderId).toBeTruthy();

    const order = await prisma.order.findUniqueOrThrow({
      where: { orderId },
    });
    expect(Number(order.coinUsed)).toBeGreaterThan(0);
    expect(Number(order.finalAmount)).toBeGreaterThan(0);

    // 当前下单链路不落 paymentMethod；用 Prisma 还原旧数据中的非余额支付标记。
    await prisma.order.update({
      where: { orderId },
      data: { paymentMethod: PaymentMethod.XENDIT },
    });

    const walletAfterPay = await getWallet();
    expect(Number(walletAfterPay.realBalance)).toBe(
      initialRealBalance - Number(order.finalAmount),
    );
    expect(Number(walletAfterPay.coinBalance)).toBe(0);

    const applyRes = await applyRefund(orderId);
    expect(applyRes.status).toBe(200);
    expect(applyRes.body.code).toBe(10000);

    const approveRes = await approveRefund(orderId);
    expect(approveRes.status).toBe(201);
    expect(approveRes.body.code).toBe(10000);
    if (adminId) {
      expect(approveRes.body.data?.refundAuditedBy).toBe(adminId);
    }

    const refunded = await prisma.order.findUniqueOrThrow({
      where: { orderId },
    });
    expect(refunded.orderStatus).toBe(ORDER_STATUS.REFUNDED);
    expect(refunded.refundStatus).toBe(REFUND_STATUS.REFUNDED);
    expect(refunded.refundAuditedBy).toBeTruthy();
    expect(Number(refunded.refundAmount)).toBe(Number(order.finalAmount));

    const walletAfterRefund = await getWallet();
    expect(Number(walletAfterRefund.realBalance)).toBe(initialRealBalance);
    expect(Number(walletAfterRefund.coinBalance)).toBe(
      Number(initialCoinBalance),
    );

    const refundTxns = await prisma.walletTransaction.findMany({
      where: {
        userId,
        relatedId: orderId,
        transactionType: TRANSACTION_TYPE.REFUND,
      },
    });
    expect(refundTxns).toHaveLength(2);
    const cashRefund = refundTxns.find((t) => t.balanceType === 1);
    const coinRefund = refundTxns.find((t) => t.balanceType === 2);
    expect(cashRefund?.amount.toNumber()).toBe(Number(order.finalAmount));
    expect(coinRefund?.amount.toNumber()).toBe(Number(order.coinUsed));
  });

  it('余额支付（paymentMethod 为空）订单审核通过后退回钱包', async () => {
    const treasure = await createTreasure(100);
    await resetWallet(1000, 0);

    const checkoutRes = await checkout({
      treasureId: treasure.treasureId,
      entries: 1,
      isGroup: false,
      paymentMethod: 1,
    });
    expect(checkoutRes.status).toBe(200);
    expect(checkoutRes.body.code).toBe(10000);
    const orderId = checkoutRes.body.data.orderId as string;

    const applyRes = await applyRefund(orderId);
    expect(applyRes.status).toBe(200);
    expect(applyRes.body.code).toBe(10000);

    const approveRes = await approveRefund(orderId);
    expect(approveRes.status).toBe(201);
    expect(approveRes.body.code).toBe(10000);

    const refunded = await prisma.order.findUniqueOrThrow({
      where: { orderId },
    });
    expect(refunded.orderStatus).toBe(ORDER_STATUS.REFUNDED);
    expect(refunded.refundStatus).toBe(REFUND_STATUS.REFUNDED);

    const wallet = await getWallet();
    expect(Number(wallet.realBalance)).toBe(1000);
  });
});
