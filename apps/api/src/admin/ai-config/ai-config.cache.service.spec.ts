import { AiConfigCacheService } from './ai-config.cache.service';
import {
  getAiConfig,
  getAiConfigEntry,
  setAiConfigRuntime,
} from './ai-config.runtime';
import { findAiConfigDefinition } from './ai-config.registry';

function makeService(
  overrides: {
    redisGet?: jest.Mock;
    redisDown?: boolean;
    dbRow?: { value: unknown; version: number } | null;
    dbDown?: boolean;
  } = {},
) {
  const prisma: any = {
    aiConfigItem: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  if (overrides.dbDown) {
    prisma.aiConfigItem.findUnique.mockRejectedValue(new Error('db down'));
    prisma.aiConfigItem.findMany.mockRejectedValue(new Error('db down'));
  } else {
    prisma.aiConfigItem.findUnique.mockResolvedValue(
      overrides.dbRow === undefined ? null : overrides.dbRow,
    );
  }

  const redis: any = {
    get: overrides.redisGet ?? jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(1),
    publish: jest.fn().mockResolvedValue(1),
    duplicateClient: jest.fn(),
  };
  if (overrides.redisDown) {
    redis.get.mockRejectedValue(new Error('redis down'));
    redis.set.mockRejectedValue(new Error('redis down'));
    redis.del.mockRejectedValue(new Error('redis down'));
    redis.publish.mockRejectedValue(new Error('redis down'));
  }

  const service = new AiConfigCacheService(prisma, redis);
  return { service, prisma, redis };
}

describe('AiConfigCacheService', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    setAiConfigRuntime(null);
    process.env = originalEnv;
  });

  it('DB 覆盖优先于 env/default，并带上版本与来源', async () => {
    const { service } = makeService({
      dbRow: { value: 0.82, version: 3 },
    });
    const entry = await service.get('intent.executionMinScore');
    expect(entry).toMatchObject({
      key: 'intent.executionMinScore',
      value: 0.82,
      version: 3,
      source: 'db',
      stale: false,
    });
  });

  it('无覆盖时走 env，再退回默认值', async () => {
    const { service } = makeService({ dbRow: null });
    process.env.SUPPORT_SLA_MINUTES = '9';
    const envEntry = await service.get('support.slaMinutes');
    expect(envEntry).toMatchObject({
      value: 9,
      source: 'env',
      version: 0,
    });

    delete process.env.SUPPORT_SLA_MINUTES;
    const fresh = makeService({ dbRow: null });
    const defaultEntry = await fresh.service.get('support.slaMinutes');
    expect(defaultEntry).toMatchObject({ value: 5, source: 'default' });
  });

  it('Redis 命中时不再查 DB', async () => {
    const { service, prisma } = makeService({
      redisGet: jest
        .fn()
        .mockResolvedValue(JSON.stringify({ value: 'log', version: 4 })),
    });
    const entry = await service.get('security.injectionMode');
    expect(entry).toMatchObject({
      value: 'log',
      version: 4,
      source: 'db',
    });
    expect(prisma.aiConfigItem.findUnique).not.toHaveBeenCalled();
  });

  it('Redis 与 DB 都不可用时返回 stale 兜底值', async () => {
    const { service } = makeService({ redisDown: true, dbDown: true });
    const entry = await service.get('security.injectionMode');
    expect(entry).toMatchObject({
      value: 'enforce',
      source: 'default',
      stale: true,
    });
  });

  it('刷新失败时保留最后已知值并标记 stale', async () => {
    const { service, prisma, redis } = makeService({
      dbRow: { value: 0.66, version: 2 },
    });
    await service.get('intent.executionMinScore');

    prisma.aiConfigItem.findUnique.mockRejectedValue(new Error('db down'));
    redis.get.mockRejectedValue(new Error('redis down'));
    await (service as any).refresh(
      'intent.executionMinScore',
      findAiConfigDefinition('intent.executionMinScore'),
    );

    const record = (service as any).records.get('intent.executionMinScore');
    expect(record.entry.value).toBe(0.66);
    expect(record.entry.stale).toBe(true);
  });

  it('同步读取未命中时用 env/default 且不阻塞', () => {
    const { service } = makeService({ dbRow: null });
    const entry = service.getEntrySync('intent.llmFallbackScore');
    expect(entry).toMatchObject({ value: 0.5, source: 'default' });
  });

  it('写入后本实例立即可读，并写 Redis + 广播', async () => {
    const { service, redis } = makeService({ dbRow: null });
    await service.applyAfterWrite('intent.executionMinScore', 0.75, 5);

    expect(service.getEntrySync('intent.executionMinScore')).toMatchObject({
      value: 0.75,
      version: 5,
      source: 'db',
    });
    expect(redis.set).toHaveBeenCalledWith(
      'ai:config:intent.executionMinScore',
      JSON.stringify({ value: 0.75, version: 5 }),
      15,
    );
    expect(redis.publish).toHaveBeenCalledWith(
      'ai:config:invalidate',
      JSON.stringify({ key: 'intent.executionMinScore' }),
    );
  });

  it('收到失效广播后过期本地快照并重新拉取', async () => {
    const { service, prisma } = makeService({
      dbRow: { value: 0.7, version: 1 },
    });
    (service as any).records.set(
      'intent.executionMinScore',
      (service as any).buildDbRecord(
        findAiConfigDefinition('intent.executionMinScore'),
        0.7,
        1,
      ),
    );

    prisma.aiConfigItem.findUnique.mockResolvedValue({
      value: 0.9,
      version: 2,
    });
    (service as any).handleInvalidate(
      JSON.stringify({ key: 'intent.executionMinScore' }),
    );
    await (service as any).refreshing.get('intent.executionMinScore');

    expect(service.getEntrySync('intent.executionMinScore')).toMatchObject({
      value: 0.9,
      version: 2,
    });
  });

  it('runtime 未注入时回退 env/default，注入后走快照', async () => {
    setAiConfigRuntime(null);
    process.env.SUPPORT_SLA_MINUTES = '7';
    expect(getAiConfig('support.slaMinutes')).toBe(7);

    const { service } = makeService({ dbRow: { value: 12, version: 2 } });
    await service.get('support.slaMinutes');
    setAiConfigRuntime(service);
    expect(getAiConfigEntry('support.slaMinutes')).toMatchObject({
      value: 12,
      source: 'db',
    });
  });

  it('未注册 key 在 runtime 读取时不抛错', () => {
    expect(getAiConfig('not.registered')).toBeUndefined();
  });
});
