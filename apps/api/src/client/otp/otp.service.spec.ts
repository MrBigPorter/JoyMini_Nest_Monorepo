import { CODE_TYPE, SEND_STATUS, VERIFY_STATUS } from '@lucky/shared';
import { otpHash } from '@api/common/otp.util';
import { OtpService } from './otp.service';

function makeService(configValues: Record<string, string | undefined> = {}) {
  const prisma = {
    smsVerificationCode: {
      findFirst: jest.fn(async () => null as any),
      create: jest.fn(async () => ({ id: 'rec-1' })),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  const sms = {
    send: jest.fn(async () => ({
      provider: 'test',
      messageId: 'msg-1',
      status: 'Pending',
    })),
  };
  const config = {
    get: jest.fn((key: string) => configValues[key]),
  };
  return {
    service: new OtpService(prisma as any, config as any, sms as any),
    prisma,
    sms,
    config,
    configValues,
  };
}

describe('OtpService.request · 尝试预算', () => {
  it('请求新验证码前作废旧 PENDING，避免 5N 次猜测', async () => {
    const { service, prisma } = makeService();

    await service.request({
      phone: '09171234567',
      codeType: CODE_TYPE.WITHDRAW,
    });

    expect(prisma.smsVerificationCode.updateMany).toHaveBeenCalledWith({
      where: {
        phone: '09171234567',
        codeType: CODE_TYPE.WITHDRAW,
        verifyStatus: VERIFY_STATUS.PENDING,
      },
      data: { verifyStatus: VERIFY_STATUS.EXPIRED },
    });

    const expireAt =
      prisma.smsVerificationCode.updateMany.mock.invocationCallOrder[0];
    const createAt =
      prisma.smsVerificationCode.create.mock.invocationCallOrder[0];
    expect(expireAt).toBeLessThan(createAt);
  });

  it('发送失败时不把记录标成 SENT', async () => {
    const { service, prisma, sms } = makeService();
    sms.send.mockRejectedValueOnce(new Error('sms down'));

    await expect(
      service.request({ phone: '09171234567', codeType: CODE_TYPE.WITHDRAW }),
    ).rejects.toThrow('sms down');

    expect(prisma.smsVerificationCode.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: {
        sendStatus: SEND_STATUS.FAILED,
        sendResult: 'sms down',
      },
    });
  });

  it('发送成功时记录供应商、消息 ID 与受理状态', async () => {
    const { service, prisma } = makeService();

    await service.request({
      phone: '09171234567',
      codeType: CODE_TYPE.WITHDRAW,
    });

    expect(prisma.smsVerificationCode.update).toHaveBeenCalledWith({
      where: { id: 'rec-1' },
      data: {
        sendStatus: SEND_STATUS.SENT,
        smsProvider: 'test',
        smsMessageId: 'msg-1',
        sendResult: 'Pending',
      },
    });
  });
});

describe('OtpService · 配置读取时机（N-19）', () => {
  const originalFixedCode = process.env.OTP_FIXED_CODE;

  afterEach(() => {
    if (originalFixedCode === undefined) {
      delete process.env.OTP_FIXED_CODE;
    } else {
      process.env.OTP_FIXED_CODE = originalFixedCode;
    }
  });

  it('request 在调用时读取 ConfigService 的 pepper，而非构造/导入时缓存', async () => {
    process.env.OTP_FIXED_CODE = '123456';
    const { service, prisma, configValues } = makeService({
      NODE_ENV: 'development',
      OTP_PEPPER: 'stale-pepper',
    });
    configValues.OTP_PEPPER = 'runtime-pepper';

    await service.request({ phone: '09171234567', codeType: CODE_TYPE.LOGIN });

    expect(prisma.smsVerificationCode.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        codeHash: otpHash('09171234567', '123456', 'runtime-pepper'),
      }),
    });
  });

  it('verify 在调用时读取 ConfigService 的 pepper 校验 codeHash', async () => {
    const { service, prisma, configValues } = makeService({
      OTP_PEPPER: 'stale-pepper',
    });
    configValues.OTP_PEPPER = 'runtime-pepper';
    prisma.smsVerificationCode.findFirst.mockResolvedValueOnce({
      id: 'rec-1',
      expiresAt: new Date(Date.now() + 60_000),
      verifyTimes: 0,
      maxVerifyTimes: 5,
      codeHash: otpHash('09171234567', '123456', 'runtime-pepper'),
    });

    await expect(
      service.verify({ phone: '09171234567', code: '123456' }),
    ).resolves.toBe('9999');
  });
});
