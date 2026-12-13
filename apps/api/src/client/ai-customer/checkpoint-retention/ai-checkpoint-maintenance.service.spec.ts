import { AiCheckpointMaintenanceService } from './ai-checkpoint-maintenance.service';

const getAiConfig = jest.fn();
const incCounter = jest.fn();

jest.mock('@api/admin/ai-config/ai-config.runtime', () => ({
  getAiConfig: (...args: unknown[]) => getAiConfig(...args),
}));
jest.mock('@api/common/metrics/metrics', () => ({
  incCounter: (...args: unknown[]) => incCounter(...args),
}));

describe('AiCheckpointMaintenanceService', () => {
  let service: AiCheckpointMaintenanceService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AiCheckpointMaintenanceService();
    jest.spyOn(service['logger'], 'warn').mockImplementation();
  });

  it('开关关闭时即使已注册也不删除', async () => {
    getAiConfig.mockReturnValue(false);
    const fn = jest.fn().mockResolvedValue(undefined);
    service.registerCheckpointer(fn);

    expect(service.isReady()).toBe(false);
    await expect(service.deleteThread('t1', 'idle')).resolves.toBe(false);
    expect(fn).not.toHaveBeenCalled();
    expect(incCounter).not.toHaveBeenCalled();
  });

  it('未注册（内存/降级）时不删除', async () => {
    getAiConfig.mockReturnValue(true);
    service.registerCheckpointer(null);

    expect(service.isReady()).toBe(false);
    await expect(service.deleteThread('t1', 'idle')).resolves.toBe(false);
  });

  it('已注册且开启时删除并计数', async () => {
    getAiConfig.mockReturnValue(true);
    const fn = jest.fn().mockResolvedValue(undefined);
    service.registerCheckpointer(fn);

    await expect(service.deleteThread('t1', 'account')).resolves.toBe(true);
    expect(fn).toHaveBeenCalledWith('t1');
    expect(incCounter).toHaveBeenCalledWith(
      'ai_checkpoint_retention_deleted_total',
      { scope: 'account' },
    );
  });

  it('删除抛错时返回 false 并记录失败指标', async () => {
    getAiConfig.mockReturnValue(true);
    service.registerCheckpointer(
      jest.fn().mockRejectedValue(new Error('db down')),
    );

    await expect(service.deleteThread('t1', 'orphan')).resolves.toBe(false);
    expect(incCounter).toHaveBeenCalledWith(
      'ai_checkpoint_retention_failed_total',
      { scope: 'orphan' },
    );
  });

  it('cleanupThreads 去重并过滤空值', async () => {
    getAiConfig.mockReturnValue(true);
    const fn = jest.fn().mockResolvedValue(undefined);
    service.registerCheckpointer(fn);

    const result = await service.cleanupThreads(
      ['a', null, 'a', undefined, 'b'],
      'leave',
    );

    expect(fn.mock.calls).toEqual([['a'], ['b']]);
    expect(result).toEqual({ deleted: 2, failed: 0 });
  });

  it('cleanupThreads 未就绪时直接返回 0/0', async () => {
    getAiConfig.mockReturnValue(false);
    const fn = jest.fn();
    service.registerCheckpointer(fn);

    await expect(service.cleanupThreads(['a'], 'leave')).resolves.toEqual({
      deleted: 0,
      failed: 0,
    });
    expect(fn).not.toHaveBeenCalled();
  });
});
