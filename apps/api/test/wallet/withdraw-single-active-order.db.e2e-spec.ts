// ============================================================
// 文件: apps/api/test/wallet/withdraw-single-active-order.db.e2e-spec.ts
// 用途: 真实 Postgres 上验证「同一用户同一时间只允许一笔在途提现」：
//        并发双申请 / 数据库部分唯一索引 / 终态释放 / 冻结失败回滚。
// 对应 spec: wallet/withdrawal-limits
//   - 提现资格与 KYC 要求必须与执行一致
//   - 同一用户同一时间只允许一笔在途提现
//   - 数据库必须兜底在途提现唯一性
//
// 运行（QA 栈启动并执行迁移后）：
//   npx jest --config test/jest-e2e.json --runInBand --forceExit \
//     test/wallet/withdraw-single-active-order.db.e2e-spec.ts
// ============================================================

import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { KYC_STATUS, WITHDRAW_STATUS } from '@lucky/shared';
import { ClientWalletService } from '@api/client/wallet/client-wallet.service';
import { ApplyWithdrawDto } from '@api/client/wallet/dto/apply-withdraw.dto';
import { WalletService } from '@api/client/wallet/wallet.service';
import { createQaPrisma, loadQaEnv } from '../helpers/qa-db';

describe('提现单笔在途 · 真实数据库 e2e', () => {
  loadQaEnv();
  const prisma = createQaPrisma();

  const createdUserIds: string[] = [];
  let channelId: number;
  let service: ClientWalletService;
  let orderSeq = 0;

  const activeStatuses = [
    WITHDRAW_STATUS.PENDING_AUDIT,
    WITHDRAW_STATUS.APPROVED,
    WITHDRAW_STATUS.PROCESSING,
  ];

  function withdrawDto(amount = 100): ApplyWithdrawDto {
    return {
      amount,
      channelId,
      account: '09170000000',
      accountName: 'QA User',
    } as ApplyWithdrawDto;
  }

  function directOrderData(userId: string, withdrawStatus: number) {
    orderSeq += 1;
    return {
      withdrawNo: `WDQA${Date.now()}${orderSeq}`,
      userId,
      withdrawAmount: new Prisma.Decimal(100),
      actualAmount: new Prisma.Decimal(100),
      feeAmount: new Prisma.Decimal(0),
      withdrawStatus,
      withdrawMethod: 2,
      withdrawAccount: '09170000000',
      accountName: 'QA User',
      bankName: 'GCash',
      channelCode: 'QA_WD',
    };
  }

  async function createUserWithWallet(balance = 1000): Promise<string> {
    const suffix = `${Date.now().toString(36)}${Math.random()
      .toString(36)
      .slice(2, 14)}`.replace(/[^a-z0-9]/g, '');
    const userId = `qawd_${suffix}`.slice(0, 32);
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
    await prisma.kycRecord.create({
      data: { userId, kycStatus: KYC_STATUS.APPROVED },
    });
    await prisma.userWallet.create({
      data: { userId, realBalance: balance },
    });
    return userId;
  }

  beforeAll(async () => {
    const suffix = Math.random().toString(36).slice(2, 10);
    const channel = await prisma.paymentChannel.create({
      data: {
        code: `QA_WD_${suffix}`,
        name: 'QA Withdraw E2E',
        type: 2,
        status: 1,
        minAmount: 0,
        maxAmount: 50000,
        feeRate: 0,
        feeFixed: 0,
      },
    });
    channelId = channel.id;
    const walletService = new WalletService(prisma as any);
    service = new ClientWalletService(
      {} as any,
      prisma as any,
      walletService,
      {} as any,
      {} as any,
    );
  });

  afterAll(async () => {
    for (const userId of createdUserIds) {
      await prisma.user.deleteMany({ where: { id: userId } });
    }
    if (channelId) {
      await prisma.paymentChannel.deleteMany({ where: { id: channelId } });
    }
    await prisma.$disconnect();
  });

  it('并发提交两笔提现：仅一笔成功，只建一单、只冻结一次', async () => {
    const userId = await createUserWithWallet(1000);

    const results = await Promise.allSettled([
      service.applyWithdrawVerified(userId, withdrawDto(100)),
      service.applyWithdrawVerified(userId, withdrawDto(100)),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    expect((rejected[0].reason as ConflictException).getStatus()).toBe(409);

    expect(await prisma.withdrawOrder.count({ where: { userId } })).toBe(1);
    expect(
      await prisma.withdrawOrder.count({
        where: { userId, withdrawStatus: { in: activeStatuses } },
      }),
    ).toBe(1);

    const wallet = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(Number(wallet.realBalance)).toBe(900);
    expect(Number(wallet.frozenBalance)).toBe(100);

    const transactions = await prisma.walletTransaction.findMany({
      where: { userId },
    });
    expect(transactions).toHaveLength(1);
    expect(Number(transactions[0].amount)).toBe(-100);
  });

  it('数据库部分唯一索引拒绝同一用户第二笔在途订单', async () => {
    const userId = await createUserWithWallet(1000);

    await prisma.withdrawOrder.create({
      data: directOrderData(userId, WITHDRAW_STATUS.PENDING_AUDIT),
    });

    let error: unknown;
    try {
      await prisma.withdrawOrder.create({
        data: directOrderData(userId, WITHDRAW_STATUS.APPROVED),
      });
    } catch (e) {
      error = e;
    }

    expect(error).toBeTruthy();
    expect((error as { code?: string }).code).toBe('P2002');
    expect(await prisma.withdrawOrder.count({ where: { userId } })).toBe(1);
  });

  it.each([
    WITHDRAW_STATUS.SUCCESS,
    WITHDRAW_STATUS.REJECTED,
    WITHDRAW_STATUS.FAILED,
  ])('在途订单进入终态 %i 后可再次申请', async (terminalStatus) => {
    const userId = await createUserWithWallet(1000);

    const first = await service.applyWithdrawVerified(userId, withdrawDto(100));
    await prisma.withdrawOrder.update({
      where: { withdrawId: first.withdrawId },
      data: { withdrawStatus: terminalStatus },
    });

    const second = await service.applyWithdrawVerified(
      userId,
      withdrawDto(100),
    );

    expect(second.withdrawStatus).toBe(WITHDRAW_STATUS.PENDING_AUDIT);
    expect(
      await prisma.withdrawOrder.count({
        where: { userId, withdrawStatus: { in: activeStatuses } },
      }),
    ).toBe(1);
  });

  it('冻结失败时订单创建与冻结整体回滚，不留下任何记录', async () => {
    const userId = await createUserWithWallet(0);

    await expect(
      service.applyWithdrawVerified(userId, withdrawDto(100)),
    ).rejects.toThrow();

    expect(await prisma.withdrawOrder.count({ where: { userId } })).toBe(0);
    expect(await prisma.walletTransaction.count({ where: { userId } })).toBe(0);
    const wallet = await prisma.userWallet.findUniqueOrThrow({
      where: { userId },
    });
    expect(Number(wallet.realBalance)).toBe(0);
    expect(Number(wallet.frozenBalance)).toBe(0);
  });
});
