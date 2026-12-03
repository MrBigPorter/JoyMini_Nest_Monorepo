import { AiOpsSnapshotTask } from './ai-ops-snapshot.task';

function createMocks() {
  return {
    snapshot: { snapshotRecentDays: jest.fn() },
    locks: { runWithLock: jest.fn() },
  };
}

type Mocks = ReturnType<typeof createMocks>;

function createTask(mocks: Mocks): AiOpsSnapshotTask {
  return new AiOpsSnapshotTask(
    mocks.snapshot as never,
    mocks.locks as never,
  );
}

describe('AiOpsSnapshotTask', () => {
  it('锁被占用时跳过，不查询数据也不抛错', async () => {
    const mocks = createMocks();
    // throwOnFail=false 的语义：锁忙返回 undefined。
    mocks.locks.runWithLock.mockResolvedValue(undefined);
    const task = createTask(mocks);

    const result = await task.handleDailySnapshot();

    expect(result).toMatchObject({ skipped: true, reason: 'lock_busy' });
    expect(mocks.snapshot.snapshotRecentDays).not.toHaveBeenCalled();
  });

  it('Redis 不可用时跳过并记录，不抛错', async () => {
    const mocks = createMocks();
    mocks.locks.runWithLock.mockRejectedValue(
      new Error('Redis Lock Client is not connected'),
    );
    const task = createTask(mocks);

    await expect(task.handleDailySnapshot()).resolves.toMatchObject({
      skipped: true,
      reason: 'lock_unavailable',
    });
    expect(mocks.snapshot.snapshotRecentDays).not.toHaveBeenCalled();
  });

  it('拿到锁后重算最近 3 个完整日并返回结果', async () => {
    const mocks = createMocks();
    mocks.locks.runWithLock.mockImplementation(
      async (_key: string, _ttl: number, callback: () => unknown) => callback(),
    );
    mocks.snapshot.snapshotRecentDays.mockResolvedValue([
      { day: '2026-12-02', ok: true, rows: 10 },
    ]);
    const task = createTask(mocks);

    const result = await task.handleDailySnapshot();

    expect(mocks.locks.runWithLock).toHaveBeenCalledWith(
      'ai-ops:snapshot',
      expect.any(Number),
      expect.any(Function),
      false,
    );
    expect(mocks.snapshot.snapshotRecentDays).toHaveBeenCalledWith(3);
    expect(result).toMatchObject({
      skipped: false,
      results: [{ day: '2026-12-02', ok: true }],
    });
  });
});
