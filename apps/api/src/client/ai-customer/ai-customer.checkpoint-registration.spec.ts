import { MemorySaver } from '@langchain/langgraph';
import { resetMetricsForTest } from '@api/common/metrics/metrics';
import { resetAiRuntimeStatusForTest } from './ai-runtime-status';

jest.mock('uuid', () => ({ v4: jest.fn(() => 'test-token') }));
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

const fromConnString = jest.fn();
jest.mock('@langchain/langgraph-checkpoint-postgres', () => ({
  PostgresSaver: {
    fromConnString: (...args: unknown[]) => fromConnString(...args),
  },
}));

const unused = () => ({}) as any;

function makeService(config: Record<string, string | undefined>) {
  const configService = {
    get: (key: string) => config[key],
  } as any;
  const service = new (require('./ai-customer.service').AiCustomerService)(
    configService,
    ...Array.from({ length: 25 }, unused),
  );
  const maintenance = { registerCheckpointer: jest.fn() };
  service.checkpointMaintenance = maintenance;
  return { service, maintenance };
}

describe('AiCustomerService · 向清理服务注册 deleteThread', () => {
  beforeEach(() => {
    resetMetricsForTest();
    resetAiRuntimeStatusForTest();
    fromConnString.mockReset();
  });

  it('postgres 模式注册可用删除函数，调用转发到 saver.deleteThread', async () => {
    const deleteThread = jest.fn().mockResolvedValue(undefined);
    const saver = {
      setup: jest.fn().mockResolvedValue(undefined),
      deleteThread,
    };
    fromConnString.mockReturnValue(saver);

    const { service, maintenance } = makeService({
      DATABASE_URL: 'postgres://fake/db',
    });

    const { mode } = await service.createCheckpointer();

    expect(mode).toBe('postgres');
    expect(maintenance.registerCheckpointer).toHaveBeenCalledTimes(1);
    const registered = maintenance.registerCheckpointer.mock.calls[0][0];
    expect(typeof registered).toBe('function');
    await registered('thread_1');
    expect(deleteThread).toHaveBeenCalledWith('thread_1');
  });

  it('memory 模式注册不可用（null）', async () => {
    const { service, maintenance } = makeService({ AI_CHECKPOINTER: 'memory' });

    const { mode, saver } = await service.createCheckpointer();

    expect(mode).toBe('memory');
    expect(saver).toBeInstanceOf(MemorySaver);
    expect(maintenance.registerCheckpointer).toHaveBeenCalledWith(null);
  });

  it('初始化失败降级到内存时注册不可用（null）', async () => {
    fromConnString.mockReturnValue({
      setup: jest.fn(async () => {
        throw new Error('db down');
      }),
    });
    const { service, maintenance } = makeService({
      DATABASE_URL: 'postgres://fake/db',
    });

    const { mode } = await service.createCheckpointer();

    expect(mode).toBe('memory-degraded');
    expect(maintenance.registerCheckpointer).toHaveBeenCalledWith(null);
  });
});
