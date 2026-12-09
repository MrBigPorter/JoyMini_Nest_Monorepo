import { AiSecurityService } from './ai-security.service';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';

function makeService() {
  const prisma: any = {
    aiSecurityEvent: {
      count: jest.fn().mockResolvedValue(1),
      groupBy: jest.fn(),
      findFirst: jest.fn().mockResolvedValue({ createdAt: new Date() }),
      findUnique: jest.fn().mockResolvedValue({ id: 'evt-1', status: 'NEW' }),
      update: jest
        .fn()
        .mockResolvedValue({ id: 'evt-1', status: 'FALSE_POSITIVE' }),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (arg: any) =>
    typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
  );
  const auditLog = { recordTx: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  const aiConfigCache = { get: jest.fn().mockResolvedValue(undefined) };
  return {
    service: new AiSecurityService(
      prisma,
      auditLog as any,
      aiConfigCache as any,
    ),
    prisma,
    auditLog,
    aiConfigCache,
  };
}

describe('AiSecurityService', () => {
  it('triage 写入处置状态与审核人', async () => {
    const { service, prisma } = makeService();

    await service.triage(
      'evt-1',
      { status: 'FALSE_POSITIVE', note: '测试关键词' },
      'admin-1',
    );

    expect(prisma.aiSecurityEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-1' },
      data: expect.objectContaining({
        status: 'FALSE_POSITIVE',
        note: '测试关键词',
        reviewedBy: 'admin-1',
      }),
    });
  });

  it('triage 在同一事务写审计，含 before/after 状态', async () => {
    const { service, auditLog } = makeService();

    await service.triage('evt-1', { status: 'BLOCKED' }, 'admin-1');

    expect(auditLog.recordTx).toHaveBeenCalledWith(expect.anything(), {
      module: AUDIT_MODULE.SECURITY,
      action: AUDIT_ACTION.SECURITY_TRIAGE,
      target: 'evt-1',
      from: 'status=NEW',
      to: 'status=FALSE_POSITIVE',
      reason: null,
      actorId: 'admin-1',
    });
  });

  it('审计写失败时处置整体失败（fail-closed）', async () => {
    const { service, auditLog } = makeService();
    auditLog.recordTx.mockRejectedValue(new Error('audit down'));

    await expect(
      service.triage('evt-1', { status: 'BLOCKED' }, 'admin-1'),
    ).rejects.toThrow('audit down');
  });

  it('事件不存在时 404 且不写审计', async () => {
    const { service, prisma, auditLog } = makeService();
    prisma.aiSecurityEvent.findUnique.mockResolvedValue(null);

    await expect(
      service.triage('evt-404', { status: 'BLOCKED' }, 'admin-1'),
    ).rejects.toThrow('Security event not found');
    expect(auditLog.recordTx).not.toHaveBeenCalled();
  });

  it('summary 返回按状态分布', async () => {
    const { service, prisma } = makeService();
    prisma.aiSecurityEvent.groupBy
      .mockResolvedValueOnce([{ type: 'prompt_override', _count: { id: 1 } }])
      .mockResolvedValueOnce([{ mode: 'log', _count: { id: 1 } }])
      .mockResolvedValueOnce([{ status: 'NEW', _count: { id: 1 } }]);

    const result = await service.summary({} as any);

    expect(result.byStatus).toEqual([{ status: 'NEW', count: 1 }]);
  });

  it('summary 返回前等待配置刷新，避免把过期误报成刷新失败', async () => {
    const { service, prisma, aiConfigCache } = makeService();
    prisma.aiSecurityEvent.groupBy.mockResolvedValue([]);

    await service.summary({} as any);

    expect(aiConfigCache.get).toHaveBeenCalledWith('security.injectionMode');
  });

  it('summary 展示 detector 生效模式，并标记配置不一致', async () => {
    const { service, prisma } = makeService();
    prisma.aiSecurityEvent.groupBy.mockResolvedValue([]);
    const original = process.env.AI_INJECTION_DETECTION_MODE;
    process.env.AI_INJECTION_DETECTION_MODE = 'strict';
    try {
      const result = await service.summary({} as any);

      // 两处默认必须一致：detector 对非法值回落 enforce，summary 也用同一次解析。
      expect(result.mode).toBe('enforce');
      expect(result.configuredMode).toBe('strict');
      expect(result.modeMismatch).toBe(true);
    } finally {
      if (original === undefined)
        delete process.env.AI_INJECTION_DETECTION_MODE;
      else process.env.AI_INJECTION_DETECTION_MODE = original;
    }
  });
});
