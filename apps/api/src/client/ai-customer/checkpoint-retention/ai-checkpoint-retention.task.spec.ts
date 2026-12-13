import { AiCheckpointRetentionTask } from './ai-checkpoint-retention.task';

function makeTask() {
  const lockService = { runWithLock: jest.fn() };
  const retention = {
    purgeIdle: jest.fn(),
    purgeOrphans: jest.fn(),
  };
  const task = new AiCheckpointRetentionTask(
    lockService as any,
    retention as any,
  );
  const errorSpy = jest.spyOn(task['logger'], 'error').mockImplementation();
  const logSpy = jest.spyOn(task['logger'], 'log').mockImplementation();
  return { task, lockService, retention, errorSpy, logSpy };
}

describe('AiCheckpointRetentionTask', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('抢锁失败时直接返回，不执行清理', async () => {
    const { task, lockService, retention } = makeTask();
    lockService.runWithLock.mockResolvedValue(undefined);

    await task.purge();

    expect(retention.purgeIdle).not.toHaveBeenCalled();
    expect(retention.purgeOrphans).not.toHaveBeenCalled();
  });

  it('持锁时执行 idle 与 orphan 清理', async () => {
    const { task, lockService, retention, logSpy } = makeTask();
    lockService.runWithLock.mockImplementation(
      async (_key: string, _ttl: number, cb: () => Promise<unknown>) => cb(),
    );
    retention.purgeIdle.mockResolvedValue({ deleted: 2, failed: 0 });
    retention.purgeOrphans.mockResolvedValue({
      deleted: 1,
      failed: 0,
      backlog: 0,
    });

    await task.purge();

    expect(retention.purgeIdle).toHaveBeenCalledTimes(1);
    expect(retention.purgeOrphans).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalled();
  });

  it('异常不向调度器抛出', async () => {
    const { task, lockService, errorSpy } = makeTask();
    lockService.runWithLock.mockRejectedValue(new Error('redis down'));

    await expect(task.purge()).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
  });
});
