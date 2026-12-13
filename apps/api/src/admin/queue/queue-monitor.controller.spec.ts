import { QueueMonitorController } from './queue-monitor.controller';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';

function makeController() {
  const queueMonitorService = {
    pauseQueue: jest.fn(),
    resumeQueue: jest.fn(),
    cleanQueue: jest.fn(),
    replayAiJob: jest.fn(),
  };
  const outbox = { replayFailed: jest.fn() };
  const auditLog = { record: jest.fn().mockResolvedValue(undefined) };
  const controller = new QueueMonitorController(
    queueMonitorService as any,
    outbox as any,
    auditLog as any,
  );
  return { controller, queueMonitorService, outbox, auditLog };
}

describe('QueueMonitorController 审计（ai-ops-audit-coverage 5.4）', () => {
  it('暂停成功写一条审计，失败不写', async () => {
    const { controller, queueMonitorService, auditLog } = makeController();
    queueMonitorService.pauseQueue
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    await controller.pauseQueue(
      { queueName: 'ai-processing' } as any,
      'admin-1',
    );
    await controller.pauseQueue(
      { queueName: 'ai-processing' } as any,
      'admin-1',
    );

    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith({
      module: AUDIT_MODULE.QUEUES,
      action: AUDIT_ACTION.QUEUE_PAUSE,
      target: 'ai-processing',
      from: 'state=running',
      to: 'state=paused',
      actorId: 'admin-1',
    });
  });

  it('清理成功写一条含数量的聚合审计', async () => {
    const { controller, queueMonitorService, auditLog } = makeController();
    queueMonitorService.cleanQueue.mockResolvedValue({
      cleanedCount: 8,
      failedCleanedCount: 2,
    });

    await controller.cleanQueue(
      { queueName: 'ai-processing', includeFailed: true } as any,
      'admin-1',
    );

    expect(auditLog.record).toHaveBeenCalledWith({
      module: AUDIT_MODULE.QUEUES,
      action: AUDIT_ACTION.QUEUE_CLEAN,
      target: 'ai-processing',
      from: 'grace=86400000,includeFailed=true',
      to: 'completed=8,failed=2',
      actorId: 'admin-1',
    });
  });

  it('清理异常时返回失败且不写审计', async () => {
    const { controller, queueMonitorService, auditLog } = makeController();
    queueMonitorService.cleanQueue.mockRejectedValue(new Error('redis down'));

    const result = await controller.cleanQueue(
      { queueName: 'ai-processing' } as any,
      'admin-1',
    );

    expect(result.success).toBe(false);
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('重放成功写审计，未重放不写', async () => {
    const { controller, queueMonitorService, outbox, auditLog } =
      makeController();
    queueMonitorService.replayAiJob
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, reason: 'missing' });
    outbox.replayFailed
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    await controller.replayAiJob('msg-1', 'admin-1');
    await controller.replayAiJob('msg-2', 'admin-1');
    await controller.replayAiOutbox('msg-3', 'admin-1');
    await controller.replayAiOutbox('msg-4', 'admin-1');

    expect(auditLog.record).toHaveBeenCalledTimes(2);
    expect(auditLog.record).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        action: AUDIT_ACTION.QUEUE_REPLAY,
        target: 'msg-1',
      }),
    );
    expect(auditLog.record).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        action: AUDIT_ACTION.QUEUE_REPLAY,
        target: 'msg-3',
      }),
    );
  });
});
