import { MemorySaver } from '@langchain/langgraph';
import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import {
  createCheckpointWriteTracker,
  runWithCheckpointWrites,
  wrapCheckpointerWithWriteTracking,
} from './graph/checkpointer';
import {
  getCheckpointerRuntimeStatus,
  resetAiRuntimeStatusForTest,
} from './ai-runtime-status';

jest.mock('uuid', () => ({ v4: jest.fn(() => 'test-token') }));
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

// setup() 抛错路径：模拟数据库不可达
jest.mock('@langchain/langgraph-checkpoint-postgres', () => ({
  PostgresSaver: {
    fromConnString: jest.fn(() => ({
      setup: jest.fn(async () => {
        throw new Error('db down');
      }),
    })),
  },
}));

const unused = () => ({}) as any;

function makeService(config: Record<string, string | undefined>) {
  const configService = {
    get: (key: string) => config[key],
  } as any;
  const service = new (require('./ai-customer.service').AiCustomerService)(
    configService,
    ...Array.from({ length: 20 }, unused),
  );
  return service as any;
}

describe('createCheckpointer · fail-loud', () => {
  beforeEach(() => {
    resetMetricsForTest();
    resetAiRuntimeStatusForTest();
  });

  it('显式 memory：WARN + 降级状态可见 + gauge=1', async () => {
    const service = makeService({ AI_CHECKPOINTER: 'memory' });
    const warn = jest.spyOn(service.logger, 'warn').mockImplementation();

    const { saver, mode } = await service.createCheckpointer();

    expect(mode).toBe('memory');
    expect(saver).toBeInstanceOf(MemorySaver);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('memory'));
    expect(renderMetrics()).toContain('ai_checkpointer_degraded 1');
    expect(getCheckpointerRuntimeStatus()).toMatchObject({
      mode: 'memory',
      degraded: true,
      reason: 'explicit_memory',
    });
  });

  it('DATABASE_URL 缺失：ERROR（不是 warn）+ memory-degraded', async () => {
    const original = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;

    try {
      const service = makeService({});
      const error = jest.spyOn(service.logger, 'error').mockImplementation();
      const warn = jest.spyOn(service.logger, 'warn').mockImplementation();

      const { mode } = await service.createCheckpointer();

      expect(mode).toBe('memory-degraded');
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('DATABASE_URL missing'),
      );
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining('DATABASE_URL missing'),
      );
      expect(renderMetrics()).toContain('ai_checkpointer_degraded 1');
      expect(getCheckpointerRuntimeStatus()).toMatchObject({
        mode: 'memory-degraded',
        degraded: true,
        reason: 'missing_database_url',
      });
    } finally {
      if (original === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = original;
    }
  });

  it('setup() 抛错：ERROR + init_failed 降级状态', async () => {
    const service = makeService({ DATABASE_URL: 'postgres://fake/db' });
    const error = jest.spyOn(service.logger, 'error').mockImplementation();

    const { saver, mode } = await service.createCheckpointer();

    expect(mode).toBe('memory-degraded');
    expect(saver).toBeInstanceOf(MemorySaver);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('degraded to MemorySaver'),
    );
    expect(renderMetrics()).toContain('ai_checkpointer_degraded 1');
    expect(getCheckpointerRuntimeStatus()).toMatchObject({
      mode: 'memory-degraded',
      degraded: true,
      reason: 'init_failed',
    });
  });
});

describe('checkpointer 写入追踪', () => {
  beforeEach(() => {
    resetMetricsForTest();
  });

  it('put 失败：计数、ERROR 日志、该轮 statePersisted=false，错误继续上抛', async () => {
    const saver = {
      put: jest.fn(async () => {
        throw new Error('write failed');
      }),
      putWrites: jest.fn(async () => 'ok'),
      getTuple: jest.fn(async () => 'tuple'),
    };
    const logger = { error: jest.fn() };
    const wrapped = wrapCheckpointerWithWriteTracking(
      saver as any,
      logger as any,
    ) as any;
    const tracker = createCheckpointWriteTracker();

    await expect(
      runWithCheckpointWrites(tracker, () => wrapped.put('thread', {}, {})),
    ).rejects.toThrow('write failed');

    expect(tracker.statePersisted).toBe(false);
    expect(tracker.failures).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('state not persisted'),
    );
    expect(renderMetrics()).toContain('ai_checkpointer_write_failures_total 1');
    // 非写入方法原样透传
    expect(await wrapped.getTuple('thread')).toBe('tuple');
  });

  it('写入成功：不留失败标记，也不计数', async () => {
    const saver = { put: jest.fn(async () => 'ok'), getTuple: jest.fn() };
    const logger = { error: jest.fn() };
    const wrapped = wrapCheckpointerWithWriteTracking(
      saver as any,
      logger as any,
    ) as any;
    const tracker = createCheckpointWriteTracker();

    await runWithCheckpointWrites(tracker, () => wrapped.put('thread', {}, {}));

    expect(tracker.statePersisted).toBe(true);
    expect(logger.error).not.toHaveBeenCalled();
    expect(renderMetrics()).not.toContain(
      'ai_checkpointer_write_failures_total 1',
    );
  });
});
