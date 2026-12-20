// ============================================================
// 文件: apps/api/test/coupon/user-coupon-per-user-limit.db.e2e-spec.ts
// 用途: 真实 Postgres 上验证「用户优惠券每人限领」的数据库兜底（P0-5）：
//        领券/兑换写入超过 perUserLimit 时被数据库拒绝，且并发下仍不穿透；
//        perUserLimit = -1 表示不限领，不受拦截。
// 对应用例: 生产化门禁 P0-5（docs/AI-joymini/139-生产化门禁重核与修复计划.md）
//
// 运行（QA 栈启动并执行迁移后）：
//   npx jest --config test/jest-e2e.json --runInBand --forceExit \
//     test/coupon/user-coupon-per-user-limit.db.e2e-spec.ts
// ============================================================

import { Prisma } from '@prisma/client';
import { createQaPrisma, loadQaEnv } from '../helpers/qa-db';

describe('优惠券每人限领 · 真实数据库兜底 e2e', () => {
  loadQaEnv();
  const prisma = createQaPrisma();

  const createdUserIds: string[] = [];
  const createdCouponIds: string[] = [];
  let seq = 0;

  function uniqueSuffix(): string {
    seq += 1;
    return `${Date.now().toString(36)}${seq}${Math.random()
      .toString(36)
      .slice(2, 10)}`.replace(/[^a-z0-9]/g, '');
  }

  async function createUser(): Promise<string> {
    const suffix = uniqueSuffix();
    const userId = `qauc_${suffix}`.slice(0, 32);
    await prisma.user.create({
      data: {
        id: userId,
        phone: `q${suffix}`.slice(0, 20),
        phoneMd5: `${suffix}${Math.random().toString(16).slice(2)}`
          .slice(0, 32)
          .padEnd(32, '0'),
      },
    });
    createdUserIds.push(userId);
    return userId;
  }

  async function createCoupon(perUserLimit: number): Promise<string> {
    const coupon = await prisma.coupon.create({
      data: {
        couponName: `QA coupon limit ${uniqueSuffix()}`,
        couponType: 1,
        discountType: 1,
        discountValue: new Prisma.Decimal(10),
        minPurchase: new Prisma.Decimal(0),
        issueType: 2,
        totalQuantity: -1,
        perUserLimit,
        validType: 2,
        validDays: 7,
        status: 1,
      },
      select: { id: true },
    });
    createdCouponIds.push(coupon.id);
    return coupon.id;
  }

  function couponData(userId: string, couponId: string, receiveType = 2) {
    const now = Date.now();
    return {
      userId,
      couponId,
      receiveType,
      status: 0,
      validStartAt: new Date(now - 60 * 1000),
      validEndAt: new Date(now + 7 * 24 * 60 * 60 * 1000),
    };
  }

  async function captureInsertError(
    data: Prisma.UserCouponCreateInput | Prisma.UserCouponUncheckedCreateInput,
  ): Promise<unknown> {
    try {
      await prisma.userCoupon.create({ data });
      return null;
    } catch (e) {
      return e;
    }
  }

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    if (createdCouponIds.length > 0) {
      await prisma.userCoupon.deleteMany({
        where: { couponId: { in: createdCouponIds } },
      });
      await prisma.coupon.deleteMany({
        where: { id: { in: createdCouponIds } },
      });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  it('领券写入超过 perUserLimit 时被数据库拒绝，已有张数不变', async () => {
    const userId = await createUser();
    const couponId = await createCoupon(2);

    await prisma.userCoupon.create({ data: couponData(userId, couponId) });
    await prisma.userCoupon.create({ data: couponData(userId, couponId) });

    const error = await captureInsertError(couponData(userId, couponId));

    expect(error).toBeTruthy();
    expect(String((error as Error).message)).toContain(
      'per-user coupon limit exceeded',
    );
    expect(await prisma.userCoupon.count({ where: { userId, couponId } })).toBe(
      2,
    );
  });

  it('并发写入领券：perUserLimit=1 时最多成功一张', async () => {
    const userId = await createUser();
    const couponId = await createCoupon(1);

    const results = await Promise.allSettled([
      prisma.userCoupon.create({ data: couponData(userId, couponId) }),
      prisma.userCoupon.create({ data: couponData(userId, couponId) }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0].reason)).toContain(
      'per-user coupon limit exceeded',
    );
    expect(await prisma.userCoupon.count({ where: { userId, couponId } })).toBe(
      1,
    );
  });

  it('perUserLimit=-1（不限领）时多次写入均允许', async () => {
    const userId = await createUser();
    const couponId = await createCoupon(-1);

    for (let i = 0; i < 3; i += 1) {
      await prisma.userCoupon.create({ data: couponData(userId, couponId) });
    }

    expect(await prisma.userCoupon.count({ where: { userId, couponId } })).toBe(
      3,
    );
  });

  it('限领计数包含系统发放的券（与领券服务口径一致）', async () => {
    const userId = await createUser();
    const couponId = await createCoupon(1);

    await prisma.userCoupon.create({
      data: couponData(userId, couponId, 1),
    });

    const error = await captureInsertError(couponData(userId, couponId, 2));

    expect(error).toBeTruthy();
    expect(String((error as Error).message)).toContain(
      'per-user coupon limit exceeded',
    );
    expect(await prisma.userCoupon.count({ where: { userId, couponId } })).toBe(
      1,
    );
  });
});
