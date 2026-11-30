import { AiActionLifecycleService } from './ai-action-lifecycle.service';

function makeService() {
  const prisma = {
    aiActionRequest: {
      create: jest.fn(async ({ data }: any) => ({
        id: 'act-1',
        expiresAt: data.expiresAt,
      })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      findFirst: jest.fn(async () => null),
    },
  };
  return { service: new AiActionLifecycleService(prisma as any), prisma };
}

describe('AiActionLifecycleService', () => {
  it('创建确认卡片记录并写入过期时间', async () => {
    const { service, prisma } = makeService();
    const result = await service.createConfirm({
      conversationId: 'c1',
      userId: 'u1',
      messageId: 'm1',
      action: 'claim_coupon',
      params: { couponId: 'coupon-1' },
      summary: { name: 'Big Spender' },
    });

    expect(result?.id).toBe('act-1');
    expect(prisma.aiActionRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          conversationId: 'c1',
          messageId: 'm1',
          status: 'CONFIRM_CREATED',
          action: 'claim_coupon',
        }),
      }),
    );
  });

  it('同 messageId 复用卡片时同步续期并返回新截止时间', async () => {
    const { service, prisma } = makeService();
    const oldExpiry = new Date(Date.now() + 1_000);
    prisma.aiActionRequest.findFirst.mockResolvedValueOnce({
      id: 'act-1',
      expiresAt: oldExpiry,
    } as any);
    const before = Date.now();

    const result = await service.createConfirm({
      conversationId: 'c1',
      userId: 'u1',
      messageId: 'm1',
      action: 'claim_coupon',
      params: { couponId: 'coupon-1' },
      summary: { name: 'Big Spender' },
    });

    expect(prisma.aiActionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'act-1', status: 'CONFIRM_CREATED' },
        data: { expiresAt: expect.any(Date) },
      }),
    );
    expect(prisma.aiActionRequest.create).not.toHaveBeenCalled();
    expect(result?.id).toBe('act-1');
    expect(result!.expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + 60_000,
    );
  });

  it('执行成功写 EXECUTED 与结果', async () => {
    const { service, prisma } = makeService();
    await service.markExecuted('act-1', { ok: true });

    expect(prisma.aiActionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'act-1', status: { in: ['CONFIRMED'] } },
        data: expect.objectContaining({
          status: 'EXECUTED',
          executedAt: expect.any(Date),
        }),
      }),
    );
  });

  it('失败写 FAILED 与错误摘要，且不覆盖已执行终态', async () => {
    const { service, prisma } = makeService();
    await service.markFailed('act-1', 'coupon sold out');

    expect(prisma.aiActionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'act-1',
          status: { in: ['CONFIRM_CREATED', 'CONFIRMED'] },
        },
        data: expect.objectContaining({
          status: 'FAILED',
          error: 'coupon sold out',
        }),
      }),
    );
  });

  it('执行认领后业务失败：只允许 EXECUTED 回写 FAILED', async () => {
    const { service, prisma } = makeService();
    await service.markFailedAfterExecution('act-1', 'wallet timeout');

    expect(prisma.aiActionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'act-1', status: { in: ['EXECUTED'] } },
        data: { status: 'FAILED', error: 'wallet timeout' },
      }),
    );
  });

  it('确认 CAS 失败只回收 CONFIRM_CREATED 的过期行', async () => {
    const { service, prisma } = makeService();
    await service.markExpiredIfCreated('act-1', 'expired or handled');

    expect(prisma.aiActionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'act-1', status: { in: ['CONFIRM_CREATED'] } },
        data: {
          status: 'EXPIRED',
          error: 'expired or handled',
        },
      }),
    );
  });

  it('用户取消写 CANCELLED 终态（与 EXPIRED 区分）', async () => {
    const { service, prisma } = makeService();
    await service.markCancelled('act-1');

    expect(prisma.aiActionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'act-1',
          status: { in: ['CONFIRM_CREATED', 'CONFIRMED'] },
        },
        data: { status: 'CANCELLED' },
      }),
    );
  });

  it('新消息让未完成的卡片过期', async () => {
    const { service, prisma } = makeService();
    await service.expireForConversation('c1');

    expect(prisma.aiActionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          conversationId: 'c1',
          status: { in: ['REQUESTED', 'CONFIRM_CREATED'] },
        },
        data: expect.objectContaining({ status: 'EXPIRED' }),
      }),
    );
  });

  it('定时任务同时收口未确认卡片与已确认未完成动作', async () => {
    const { service, prisma } = makeService();
    await service.expireDue();

    expect(prisma.aiActionRequest.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { status: 'CONFIRM_CREATED', expiresAt: { lt: expect.any(Date) } },
        data: { status: 'EXPIRED', error: 'confirm token expired' },
      }),
    );
    expect(prisma.aiActionRequest.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { status: 'CONFIRMED', expiresAt: { lt: expect.any(Date) } },
        data: {
          status: 'EXPIRED',
          error: 'confirmed but not completed before expiry',
        },
      }),
    );
  });

  it('扫描只认两个前置状态与已过截止时间，不碰其他终态', async () => {
    const { service, prisma } = makeService();
    await service.expireDue();

    const calls = prisma.aiActionRequest.updateMany.mock.calls as any[][];
    expect(calls).toHaveLength(2);
    expect(calls.map(([arg]) => arg.where.status)).toEqual([
      'CONFIRM_CREATED',
      'CONFIRMED',
    ]);
    for (const [arg] of calls) {
      expect(arg.where.expiresAt).toEqual({ lt: expect.any(Date) });
    }
  });

  it('markExpiredIfConfirmed 只从 CONFIRMED 迁移', async () => {
    const { service, prisma } = makeService();
    await service.markExpiredIfConfirmed(
      'act-1',
      'otp not verified before action expiry',
    );

    expect(prisma.aiActionRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'act-1', status: { in: ['CONFIRMED'] } },
      data: {
        status: 'EXPIRED',
        error: 'otp not verified before action expiry',
      },
    });
  });
});

describe('AiActionLifecycleService · 转人工撤销', () => {
  it('markTransferred 同时作废 CONFIRMED（待 OTP 提现）', async () => {
    const { service, prisma } = makeService();
    await service.markTransferred('c1');

    expect(prisma.aiActionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          conversationId: 'c1',
          status: { in: ['REQUESTED', 'CONFIRM_CREATED', 'CONFIRMED'] },
        },
        data: { status: 'TRANSFERRED' },
      }),
    );
  });

  it('transferred 过期包含 CONFIRMED', async () => {
    const { service, prisma } = makeService();
    await service.expireForConversation('c1', 'transferred');

    expect(prisma.aiActionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          conversationId: 'c1',
          status: { in: ['REQUESTED', 'CONFIRM_CREATED', 'CONFIRMED'] },
        },
      }),
    );
  });

  it('superseded（新消息）不误伤 CONFIRMED 等待中的提现', async () => {
    const { service, prisma } = makeService();
    await service.expireForConversation('c1');

    expect(prisma.aiActionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          conversationId: 'c1',
          status: { in: ['REQUESTED', 'CONFIRM_CREATED'] },
        },
      }),
    );
  });
});
