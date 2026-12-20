import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import { ClientWalletService } from './client-wallet.service';
import { ApplyWithdrawDto } from './dto/apply-withdraw.dto';

function makeService() {
  const prisma = {
    user: { findUnique: jest.fn(async () => ({ phone: '09990000000' })) },
    kycRecord: { findFirst: jest.fn(async () => ({ kycStatus: 2 })) },
  };
  const otp = { verify: jest.fn(async () => true) };
  const service = new ClientWalletService(
    {} as any, // paymentService
    prisma as any, // prismaService
    {} as any, // walletService
    {} as any, // withdrawSettlementService
    otp as any, // otpService
  );
  // 执行点单独 spy：这些用例只关心「什么时候调用唯一执行点」。
  const verified = jest
    .spyOn(service, 'applyWithdrawVerified')
    .mockResolvedValue({ withdrawId: 'w-1' } as any);
  return { service, prisma, otp, verified };
}

const baseDto = () =>
  plainToInstance(ApplyWithdrawDto, {
    amount: 500,
    channelId: 2,
    account: '09170000000',
    accountName: 'Ann',
  });

describe('ClientWalletService · 提现 OTP 强制化', () => {
  const original = process.env.WITHDRAW_OTP_ENFORCE;

  beforeEach(() => {
    resetMetricsForTest();
    delete process.env.WITHDRAW_OTP_ENFORCE;
  });

  afterAll(() => {
    if (original === undefined) delete process.env.WITHDRAW_OTP_ENFORCE;
    else process.env.WITHDRAW_OTP_ENFORCE = original;
  });

  it('开关开启且未携带 otpCode：拒绝，不调用执行点', async () => {
    process.env.WITHDRAW_OTP_ENFORCE = 'true';
    const { service, verified, otp } = makeService();

    await expect(service.applyWithdraw('u1', baseDto())).rejects.toThrow(
      'OTP code is required for withdrawal',
    );
    expect(otp.verify).not.toHaveBeenCalled();
    expect(verified).not.toHaveBeenCalled();
  });

  it('开关关闭且未携带 otpCode：放行旧调用但记录缺失指标', async () => {
    const { service, verified } = makeService();

    await service.applyWithdraw('u1', baseDto());

    expect(verified).toHaveBeenCalledTimes(1);
    expect(renderMetrics()).toContain('withdraw_otp_missing_total 1');
  });

  it('携带正确验证码：先验码再调用执行点', async () => {
    process.env.WITHDRAW_OTP_ENFORCE = 'true';
    const { service, verified, otp } = makeService();
    const dto = baseDto();
    dto.otpCode = '123456';

    await service.applyWithdraw('u1', dto);

    expect(otp.verify).toHaveBeenCalledWith({
      phone: '09990000000',
      codeType: expect.anything(),
      code: '123456',
    });
    expect(verified).toHaveBeenCalledWith('u1', dto);
    expect(otp.verify.mock.invocationCallOrder[0 as never]).toBeLessThan(
      verified.mock.invocationCallOrder[0 as never],
    );
  });

  it('错误/过期验证码：拒绝，不调用执行点', async () => {
    process.env.WITHDRAW_OTP_ENFORCE = 'true';
    const { service, verified, otp } = makeService();
    otp.verify.mockResolvedValueOnce(false);
    const dto = baseDto();
    dto.otpCode = '000000';

    await expect(service.applyWithdraw('u1', dto)).rejects.toThrow(
      'Invalid OTP code',
    );
    expect(verified).not.toHaveBeenCalled();
  });

  it('验证码重放：第二次校验失败后拒绝执行', async () => {
    process.env.WITHDRAW_OTP_ENFORCE = 'true';
    const { service, verified, otp } = makeService();
    otp.verify.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const dto = baseDto();
    dto.otpCode = '123456';

    await service.applyWithdraw('u1', dto);
    await expect(service.applyWithdraw('u1', dto)).rejects.toThrow(
      'Invalid OTP code',
    );

    expect(verified).toHaveBeenCalledTimes(1);
  });

  it('用户没有绑定手机号：拒绝验码', async () => {
    process.env.WITHDRAW_OTP_ENFORCE = 'true';
    const { service, prisma, verified } = makeService();
    (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce(null);
    const dto = baseDto();
    dto.otpCode = '123456';

    await expect(service.applyWithdraw('u1', dto)).rejects.toThrow(
      BadRequestException,
    );
    expect(verified).not.toHaveBeenCalled();
  });
});

describe('ClientWalletService · 提现前置实名认证', () => {
  it('KYC 未通过：拒绝执行，不进入渠道校验', async () => {
    const prisma = {
      user: { findUnique: jest.fn(async () => ({ phone: '09990000000' })) },
      kycRecord: { findFirst: jest.fn(async () => ({ kycStatus: 0 })) },
      paymentChannel: { findUnique: jest.fn() },
    };
    const service = new ClientWalletService(
      {} as any,
      prisma as any,
      {} as any,
      {} as any,
      { verify: jest.fn(async () => true) } as any,
    );

    await expect(
      service.applyWithdrawVerified('u1', baseDto()),
    ).rejects.toThrow('KYC not approved');
    expect(prisma.paymentChannel.findUnique).not.toHaveBeenCalled();
  });
});

describe('ApplyWithdrawDto · 禁止夹带卡号/CVV/密码', () => {
  it('未声明的敏感字段被 forbidNonWhitelisted 拒绝', async () => {
    const dto = plainToInstance(ApplyWithdrawDto, {
      amount: 500,
      channelId: 2,
      account: '09170000000',
      accountName: 'Ann',
      cardNumber: '4111111111111111',
      cvv: '123',
      password: 'secret',
    });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    const properties = errors.map((error) => error.property).sort();
    expect(properties).toEqual(['cardNumber', 'cvv', 'password']);
  });

  it('合法字段（含 otpCode）能通过校验', async () => {
    const dto = plainToInstance(ApplyWithdrawDto, {
      amount: 500,
      channelId: 2,
      account: '09170000000',
      accountName: 'Ann',
      otpCode: '123456',
    });

    await expect(
      validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toHaveLength(0);
  });
});

describe('ClientWalletService · 提现渠道类型', () => {
  it('充值渠道（type=1）不能提现', async () => {
    const prisma = {
      kycRecord: { findFirst: jest.fn(async () => ({ kycStatus: 4 })) },
      paymentChannel: {
        findUnique: jest.fn(async () => ({ id: 1, type: 1, status: 1 })),
      },
    };
    const service = new ClientWalletService(
      {} as any,
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.applyWithdrawVerified('u1', baseDto()),
    ).rejects.toThrow('Not a withdrawal channel');
  });
});

describe('ClientWalletService · 单笔在途提现', () => {
  function makeWithdrawService(
    options: {
      orders?: Array<{ withdrawId: string; withdrawStatus: number }>;
      transactionError?: unknown;
      freezeError?: unknown;
    } = {},
  ) {
    const calls: string[] = [];
    const orders = options.orders ?? [];
    const findFirst = jest.fn(async (args: any) => {
      calls.push('findFirst');
      const statuses: number[] = args.where.withdrawStatus.in;
      return (
        orders.find((order) => statuses.includes(order.withdrawStatus)) ?? null
      );
    });
    const create = jest.fn(async () => {
      calls.push('create');
      return { withdrawId: 'w-new' } as any;
    });
    const queryRawUnsafe = jest.fn(async () => {
      calls.push('lock');
      return [{ pg_advisory_xact_lock: '' }];
    });
    const tx = {
      $queryRawUnsafe: queryRawUnsafe,
      withdrawOrder: { findFirst, create },
    };
    const prisma = {
      kycRecord: { findFirst: jest.fn(async () => ({ kycStatus: 4 })) },
      paymentChannel: {
        findUnique: jest.fn(async () => ({
          id: 2,
          type: 2,
          status: 1,
          code: 'PH_GCASH',
          name: 'GCash',
          minAmount: null,
          maxAmount: null,
          feeRate: new Prisma.Decimal(0),
          feeFixed: new Prisma.Decimal(0),
        })),
      },
      $transaction: jest.fn(
        async (fn: (ctx: typeof tx) => Promise<unknown>) => {
          if (options.transactionError) throw options.transactionError;
          return fn(tx);
        },
      ),
    };
    const freezeCash = jest.fn(async () => {
      calls.push('freeze');
      if (options.freezeError) throw options.freezeError;
    });
    const service = new ClientWalletService(
      {} as any,
      prisma as any,
      { freezeCash } as any,
      {} as any,
      {} as any,
    );
    return {
      service,
      prisma,
      tx,
      queryRawUnsafe,
      findFirst,
      create,
      freezeCash,
      calls,
    };
  }

  it('已有在途提现：先加锁再查在途，拒绝且不建单不冻结', async () => {
    const { service, queryRawUnsafe, findFirst, create, freezeCash, calls } =
      makeWithdrawService({
        orders: [{ withdrawId: 'w-active', withdrawStatus: 1 }],
      });

    let error: unknown;
    try {
      await service.applyWithdrawVerified('u1', baseDto());
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).message).toBe(
      'Active withdrawal request already exists',
    );
    expect(queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock(hashtext($1))::text',
      'withdraw:u1',
    );
    expect(findFirst).toHaveBeenCalledWith({
      where: { userId: 'u1', withdrawStatus: { in: [1, 2, 3] } },
      select: { withdrawId: true },
    });
    expect(calls).toEqual(['lock', 'findFirst']);
    expect(create).not.toHaveBeenCalled();
    expect(freezeCash).not.toHaveBeenCalled();
  });

  it.each([4, 5, 6])(
    '在途单为终态 %i 时释放资格并可再次申请',
    async (status) => {
      const { service, findFirst, create, freezeCash, calls } =
        makeWithdrawService({
          orders: [{ withdrawId: 'w-terminal', withdrawStatus: status }],
        });

      await expect(
        service.applyWithdrawVerified('u1', baseDto()),
      ).resolves.toEqual({ withdrawId: 'w-new' });

      expect(findFirst.mock.calls[0][0].where.withdrawStatus.in).toEqual([
        1, 2, 3,
      ]);
      expect(calls).toEqual(['lock', 'findFirst', 'create', 'freeze']);
      expect(create).toHaveBeenCalledTimes(1);
      expect(freezeCash).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'u1',
          related: expect.objectContaining({
            id: 'w-new',
            type: expect.anything(),
          }),
        }),
        expect.anything(),
      );
    },
  );

  it('无在途提现：正常建单并冻结', async () => {
    const { service, create, freezeCash } = makeWithdrawService();

    await expect(
      service.applyWithdrawVerified('u1', baseDto()),
    ).resolves.toEqual({ withdrawId: 'w-new' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(freezeCash).toHaveBeenCalledTimes(1);
  });

  it.each([
    { target: ['user_id'] },
    { target: ['withdraw_orders_one_active_per_user_idx'] },
    { constraint: 'withdraw_orders_one_active_per_user_idx' },
  ])('在途唯一索引 P2002（%o）翻译为 409 冲突', async (meta) => {
    const { service } = makeWithdrawService({
      transactionError: Object.assign(new Error('Unique constraint failed'), {
        code: 'P2002',
        meta,
      }),
    });

    await expect(
      service.applyWithdrawVerified('u1', baseDto()),
    ).rejects.toThrow('Active withdrawal request already exists');
  });

  it('其他唯一约束 P2002（withdraw_no）原样抛出，不误翻译', async () => {
    const err = Object.assign(
      new Error('Unique constraint failed on withdraw_no'),
      { code: 'P2002', meta: { target: ['withdraw_no'] } },
    );
    const { service } = makeWithdrawService({ transactionError: err });

    try {
      await service.applyWithdrawVerified('u1', baseDto());
      fail('expected applyWithdrawVerified to reject');
    } catch (error) {
      expect(error).toBe(err);
      expect(error).not.toBeInstanceOf(ConflictException);
    }
  });

  it('冻结失败：事务错误向上传播，不被吞掉', async () => {
    const freezeError = new Error('Insufficient balance');
    const { service, create, freezeCash } = makeWithdrawService({
      freezeError,
    });

    try {
      await service.applyWithdrawVerified('u1', baseDto());
      fail('expected applyWithdrawVerified to reject');
    } catch (error) {
      expect(error).toBe(freezeError);
      expect(error).not.toBeInstanceOf(ConflictException);
    }
    expect(create).toHaveBeenCalledTimes(1);
    expect(freezeCash).toHaveBeenCalledTimes(1);
  });
});
