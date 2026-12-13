import { AiCheckpointRetentionService } from './ai-checkpoint-retention.service';

const getAiConfig = jest.fn();
const setGauge = jest.fn();

jest.mock('@api/admin/ai-config/ai-config.runtime', () => ({
  getAiConfig: (...args: unknown[]) => getAiConfig(...args),
}));
jest.mock('@api/common/metrics/metrics', () => ({
  setGauge: (...args: unknown[]) => setGauge(...args),
}));

function makeService() {
  const prisma: any = {
    conversation: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    $queryRaw: jest.fn(),
  };
  const maintenance = {
    isReady: jest.fn(),
    deleteThread: jest.fn(),
  };
  const service = new AiCheckpointRetentionService(prisma, maintenance as any);
  const warn = jest.spyOn(service['logger'], 'warn').mockImplementation();
  const log = jest.spyOn(service['logger'], 'log').mockImplementation();
  return { service, prisma, maintenance, warn, log };
}

describe('AiCheckpointRetentionService · 保留期', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getAiConfig.mockReturnValue(90);
  });

  it('合法配置直接取整', () => {
    getAiConfig.mockReturnValue(30.9);
    const { service } = makeService();
    expect(service.resolveRetentionDays()).toBe(30);
  });

  it.each([5, 366, 'abc', null, NaN])('非法值 %p 回落 90 并告警', (raw) => {
    getAiConfig.mockReturnValue(raw);
    const { service, warn } = makeService();
    expect(service.resolveRetentionDays()).toBe(90);
    expect(warn).toHaveBeenCalled();
  });
});

describe('AiCheckpointRetentionService · purgeIdle', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getAiConfig.mockReturnValue(90);
  });

  it('未就绪时不访问会话表', async () => {
    const { service, prisma, maintenance } = makeService();
    maintenance.isReady.mockReturnValue(false);

    await expect(service.purgeIdle()).resolves.toEqual({
      deleted: 0,
      failed: 0,
    });
    expect(prisma.conversation.findMany).not.toHaveBeenCalled();
  });

  it('CAS 命中才删除，未命中跳过', async () => {
    const { service, prisma, maintenance } = makeService();
    maintenance.isReady.mockReturnValue(true);
    prisma.conversation.findMany.mockResolvedValue([
      { id: 'c1', threadId: 't1' },
      { id: 'c2', threadId: 't2' },
    ]);
    prisma.conversation.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    maintenance.deleteThread.mockResolvedValue(true);

    await expect(service.purgeIdle()).resolves.toEqual({
      deleted: 1,
      failed: 0,
    });

    expect(prisma.conversation.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: 'c1', threadId: 't1' },
      data: { threadId: null },
    });
    expect(maintenance.deleteThread).toHaveBeenCalledTimes(1);
    expect(maintenance.deleteThread).toHaveBeenCalledWith('t1', 'idle');
  });

  it('删除失败计入 failed', async () => {
    const { service, prisma, maintenance } = makeService();
    maintenance.isReady.mockReturnValue(true);
    prisma.conversation.findMany.mockResolvedValue([
      { id: 'c1', threadId: 't1' },
    ]);
    prisma.conversation.updateMany.mockResolvedValue({ count: 1 });
    maintenance.deleteThread.mockResolvedValue(false);

    await expect(service.purgeIdle()).resolves.toEqual({
      deleted: 0,
      failed: 1,
    });
  });

  it('满批继续下一批，空批停止', async () => {
    const { service, prisma, maintenance } = makeService();
    maintenance.isReady.mockReturnValue(true);
    const batch = Array.from({ length: 200 }, (_, i) => ({
      id: `c${i}`,
      threadId: `t${i}`,
    }));
    prisma.conversation.findMany
      .mockResolvedValueOnce(batch)
      .mockResolvedValueOnce([]);
    prisma.conversation.updateMany.mockResolvedValue({ count: 1 });
    maintenance.deleteThread.mockResolvedValue(true);

    const result = await service.purgeIdle();

    expect(prisma.conversation.findMany).toHaveBeenCalledTimes(2);
    expect(result.deleted).toBe(200);
  });
});

describe('AiCheckpointRetentionService · purgeOrphans', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getAiConfig.mockReturnValue(90);
  });

  it('未就绪时不访问检查点表', async () => {
    const { service, prisma, maintenance } = makeService();
    maintenance.isReady.mockReturnValue(false);

    await expect(service.purgeOrphans()).resolves.toEqual({
      deleted: 0,
      failed: 0,
      backlog: 0,
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('删除孤儿并设置 backlog gauge', async () => {
    const { service, prisma, maintenance } = makeService();
    maintenance.isReady.mockReturnValue(true);
    prisma.$queryRaw
      .mockResolvedValueOnce([{ threadId: 't1' }, { threadId: 't2' }])
      .mockResolvedValueOnce([{ count: 0 }]);
    maintenance.deleteThread.mockResolvedValue(true);

    const result = await service.purgeOrphans();

    expect(maintenance.deleteThread.mock.calls).toEqual([
      ['t1', 'orphan'],
      ['t2', 'orphan'],
    ]);
    expect(result).toEqual({ deleted: 2, failed: 0, backlog: 0 });
    expect(setGauge).toHaveBeenCalledWith(
      'ai_checkpoint_retention_orphan_backlog',
      {},
      0,
    );
  });

  it('满批继续，backlog 反映剩余孤儿', async () => {
    const { service, prisma, maintenance } = makeService();
    maintenance.isReady.mockReturnValue(true);
    const full = Array.from({ length: 500 }, (_, i) => ({ threadId: `t${i}` }));
    prisma.$queryRaw
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ count: 3 }]);
    maintenance.deleteThread.mockResolvedValue(true);

    const result = await service.purgeOrphans();

    expect(result).toEqual({ deleted: 500, failed: 0, backlog: 3 });
    expect(setGauge).toHaveBeenCalledWith(
      'ai_checkpoint_retention_orphan_backlog',
      {},
      3,
    );
  });

  it('重复执行无孤儿时不再删除', async () => {
    const { service, prisma, maintenance } = makeService();
    maintenance.isReady.mockReturnValue(true);
    prisma.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ count: 0 }]);

    const result = await service.purgeOrphans();

    expect(result.deleted).toBe(0);
    expect(maintenance.deleteThread).not.toHaveBeenCalled();
  });
});
