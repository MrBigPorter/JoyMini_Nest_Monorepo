import { Logger } from '@nestjs/common';
import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import { runWithAuditContext } from '@api/common/logger/trace-context';
import { AuditLogService } from './audit-log.service';

function createPrismaMock() {
  return {
    adminOperationLog: {
      create: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
    },
    adminUser: { findUnique: jest.fn() },
  };
}

type PrismaMock = ReturnType<typeof createPrismaMock>;

describe('AuditLogService', () => {
  let prisma: PrismaMock;
  let service: AuditLogService;

  beforeEach(() => {
    resetMetricsForTest();
    prisma = createPrismaMock();
    service = new AuditLogService(prisma as never);
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('writes serialized details with provided actor name', async () => {
    await service.record({
      module: 'ai-ops-alerts',
      action: 'ack',
      target: 'alert-1',
      from: 'OPEN',
      to: 'ACK',
      actorId: 'admin-1',
      actorName: 'alice',
      ip: '1.2.3.4',
    });

    expect(prisma.adminUser.findUnique).not.toHaveBeenCalled();
    expect(prisma.adminOperationLog.create).toHaveBeenCalledTimes(1);
    const data = prisma.adminOperationLog.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      adminId: 'admin-1',
      adminName: 'alice',
      module: 'ai-ops-alerts',
      action: 'ack',
      requestIp: '1.2.3.4',
    });
    expect(JSON.parse(data.details)).toEqual({
      target: 'alert-1',
      from: 'OPEN',
      to: 'ACK',
      actorId: 'admin-1',
    });
  });

  it('resolves actor name from admin user when not provided', async () => {
    prisma.adminUser.findUnique.mockResolvedValueOnce({ username: 'bob' });

    await service.record({
      module: 'ai-eval',
      action: 'promote',
      actorId: 'admin-2',
    });

    expect(prisma.adminUser.findUnique).toHaveBeenCalledWith({
      where: { id: 'admin-2' },
      select: { username: true },
    });
    const data = prisma.adminOperationLog.create.mock.calls[0][0].data;
    expect(data.adminName).toBe('bob');
  });

  it('falls back to unknown when admin user is missing', async () => {
    prisma.adminUser.findUnique.mockResolvedValueOnce(null);

    await service.record({
      module: 'ai-prompt',
      action: 'activate',
      actorId: 'admin-3',
    });

    const data = prisma.adminOperationLog.create.mock.calls[0][0].data;
    expect(data.adminName).toBe('unknown:admin-3');
  });

  it('falls back to unknown when actor lookup fails', async () => {
    prisma.adminUser.findUnique.mockRejectedValueOnce(new Error('db down'));

    await expect(
      service.record({
        module: 'ai-prompt',
        action: 'rollback',
        actorId: 'admin-4',
      }),
    ).resolves.toBeUndefined();

    const data = prisma.adminOperationLog.create.mock.calls[0][0].data;
    expect(data.adminName).toBe('unknown:admin-4');
  });

  it('does not throw and counts failure when audit write fails', async () => {
    prisma.adminOperationLog.create.mockRejectedValueOnce(new Error('db down'));

    await expect(
      service.record({
        module: 'ai-ops-alerts',
        action: 'ack',
        actorName: 'alice',
      }),
    ).resolves.toBeUndefined();

    expect(renderMetrics()).toContain(
      'ai_audit_write_failures_total{action="ack",module="ai-ops-alerts"} 1',
    );
  });

  it('uses system actor when actorId is absent', async () => {
    await service.record({
      module: 'ai-eval',
      action: 'cancel',
    });

    expect(prisma.adminUser.findUnique).not.toHaveBeenCalled();
    const data = prisma.adminOperationLog.create.mock.calls[0][0].data;
    expect(data.adminId).toBeNull();
    expect(data.adminName).toBe('system');
  });

  it('falls back to request context for actor, role, ip and requestId', async () => {
    await runWithAuditContext(
      {
        actorId: 'admin-ctx',
        actorName: 'ctx-user',
        role: 'ADMIN',
        ip: '9.9.9.9',
        requestId: 'req-9',
      },
      () =>
        service.record({
          module: 'knowledge-base',
          action: 'delete',
          target: 'doc-1',
        }),
    );

    const data = prisma.adminOperationLog.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      adminId: 'admin-ctx',
      adminName: 'ctx-user',
      requestIp: '9.9.9.9',
      requestId: 'req-9',
    });
    expect(JSON.parse(data.details).role).toBe('ADMIN');
  });

  it('recordTx writes through the transaction client', async () => {
    const tx = {
      adminOperationLog: { create: jest.fn().mockResolvedValue({}) },
      adminUser: { findUnique: jest.fn().mockResolvedValue({ username: 'tx-user' }) },
    };

    await service.recordTx(tx as never, {
      module: 'ai-prompt',
      action: 'activate',
      target: 'prompt-1',
      actorId: 'admin-5',
    });

    expect(tx.adminOperationLog.create).toHaveBeenCalledTimes(1);
    const data = tx.adminOperationLog.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      adminId: 'admin-5',
      adminName: 'tx-user',
      module: 'ai-prompt',
      action: 'activate',
    });
  });

  it('recordTx returns the audit row id for later finalization', async () => {
    const tx = {
      adminOperationLog: {
        create: jest.fn().mockResolvedValue({ id: 'audit-9' }),
      },
      adminUser: { findUnique: jest.fn().mockResolvedValue(null) },
    };

    await expect(
      service.recordTx(tx as never, {
        module: 'ai-kb-candidates',
        action: 'batch-approve',
        actorId: 'admin-5',
      }),
    ).resolves.toEqual({ id: 'audit-9' });
    expect(tx.adminOperationLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ select: { id: true } }),
    );
  });

  it('finalizeDetails merges counts into the same audit row', async () => {
    prisma.adminOperationLog.findUnique.mockResolvedValueOnce({
      details: JSON.stringify({ target: 'a,b', from: 'pending=2' }),
    });

    await service.finalizeDetails('audit-9', {
      to: 'applied=2,rejected=0,failed=0',
    });

    expect(prisma.adminOperationLog.update).toHaveBeenCalledWith({
      where: { id: 'audit-9' },
      data: {
        details: JSON.stringify({
          target: 'a,b',
          from: 'pending=2',
          to: 'applied=2,rejected=0,failed=0',
        }),
      },
    });
  });

  it('finalizeDetails stays fail-open and counts failures', async () => {
    prisma.adminOperationLog.findUnique.mockRejectedValueOnce(
      new Error('db down'),
    );

    await expect(
      service.finalizeDetails('audit-9', { to: 'applied=1' }),
    ).resolves.toBeUndefined();

    expect(renderMetrics()).toContain(
      'ai_audit_write_failures_total{action="finalize",module="audit"} 1',
    );
  });

  it('recordTx throws when the audit write fails', async () => {
    const tx = {
      adminOperationLog: {
        create: jest.fn().mockRejectedValue(new Error('tx down')),
      },
      adminUser: { findUnique: jest.fn().mockResolvedValue(null) },
    };

    await expect(
      service.recordTx(tx as never, {
        module: 'ai-security',
        action: 'triage',
        target: 'event-1',
        actorId: 'admin-6',
      }),
    ).rejects.toThrow('tx down');
  });
});
