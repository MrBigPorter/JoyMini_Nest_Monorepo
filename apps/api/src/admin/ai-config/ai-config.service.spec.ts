import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Role } from '@lucky/shared';
import { AiConfigService } from './ai-config.service';

interface ItemRow {
  key: string;
  value: unknown;
  version: number;
  updatedBy?: string | null;
}

interface VersionRow {
  id: string;
  key: string;
  version: number;
  value: unknown;
  changeType: string;
  restoredFromVersion: number | null;
  reason: string | null;
  actorId: string | null;
  createdAt: Date;
}

/** 带事务回滚语义的内存 Prisma 桩。 */
function makePrisma(seed?: { item?: ItemRow; versions?: VersionRow[] }) {
  const items = new Map<string, ItemRow>();
  if (seed?.item) items.set(seed.item.key, { ...seed.item });
  const versions: VersionRow[] = (seed?.versions ?? []).map((v) => ({ ...v }));
  let versionSeq = versions.length + 1;

  const api: any = {
    aiConfigItem: {
      findUnique: async ({ where }: any) => {
        const row = items.get(where.key);
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }: any) => {
        const row = items.get(where.key);
        if (!row || row.version !== where.version) return { count: 0 };
        items.set(where.key, { ...row, ...data });
        return { count: 1 };
      },
      create: async ({ data }: any) => {
        if (items.has(data.key)) throw new Error('duplicate item');
        items.set(data.key, { ...data });
        return { ...data };
      },
      delete: async ({ where }: any) => {
        items.delete(where.key);
        return {};
      },
    },
    aiConfigVersion: {
      aggregate: async ({ where }: any) => ({
        _max: {
          version:
            versions
              .filter((v) => v.key === where.key)
              .reduce((max, v) => Math.max(max, v.version), 0) || null,
        },
      }),
      create: async ({ data }: any) => {
        if (
          versions.some((v) => v.key === data.key && v.version === data.version)
        ) {
          throw new Error('duplicate version');
        }
        const row: VersionRow = {
          id: `v-${versionSeq++}`,
          key: data.key,
          version: data.version,
          value: data.value,
          changeType: data.changeType,
          restoredFromVersion: data.restoredFromVersion ?? null,
          reason: data.reason ?? null,
          actorId: data.actorId ?? null,
          createdAt: new Date(),
        };
        versions.push(row);
        return row;
      },
      findUnique: async ({ where }: any) => {
        const row = versions.find(
          (v) =>
            v.key === where.key_version.key &&
            v.version === where.key_version.version,
        );
        return row ? { ...row } : null;
      },
      findMany: async ({ where, orderBy, take }: any) => {
        let list = versions.filter(
          (v) =>
            v.key === where.key &&
            (where.version?.lt === undefined || v.version < where.version.lt),
        );
        list = list.sort((a, b) =>
          orderBy?.version === 'desc'
            ? b.version - a.version
            : a.version - b.version,
        );
        return list.slice(0, take).map((v) => ({ ...v }));
      },
    },
    adminUser: {
      findMany: async ({ where }: any) =>
        where.id.in.map((id: string) => ({ id, username: `user-${id}` })),
    },
  };

  // 事务：失败时恢复快照，验证 fail-closed 不会留下半截配置。
  const prisma: any = {
    ...api,
    $transaction: async (fn: any) => {
      const itemsSnapshot = new Map(
        [...items].map(([k, value]) => [k, { ...value }]),
      );
      const versionsSnapshot = versions.map((v) => ({ ...v }));
      try {
        return await fn(api);
      } catch (error) {
        items.clear();
        for (const [k, value] of itemsSnapshot) items.set(k, value);
        versions.length = 0;
        versions.push(...versionsSnapshot);
        throw error;
      }
    },
  };

  return { prisma, items, versions };
}

function makeService(
  prisma: any,
  auditRecordTx: jest.Mock = jest.fn().mockResolvedValue({ id: 'audit-1' }),
) {
  const cache: any = {
    getAll: jest.fn().mockResolvedValue([]),
    applyAfterWrite: jest.fn().mockResolvedValue(undefined),
    applyReset: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { recordTx: auditRecordTx };
  return {
    service: new AiConfigService(prisma, cache, audit as any),
    cache,
    audit,
  };
}

const ADMIN_ACTOR = { id: 'admin-1', role: Role.ADMIN };
const SUPER_ACTOR = { id: 'root-1', role: Role.SUPER_ADMIN };

describe('AiConfigService', () => {
  it('首次写入创建条目、版本行并写审计', async () => {
    const { prisma, items, versions } = makePrisma();
    const { service, cache, audit } = makeService(prisma);

    const result = await service.update(
      'intent.executionMinScore',
      { value: 0.8, expectedVersion: 0, reason: '调高门槛' },
      ADMIN_ACTOR,
    );

    expect(result).toMatchObject({
      key: 'intent.executionMinScore',
      value: 0.8,
      version: 1,
      previousVersion: 0,
      source: 'db',
    });
    expect(items.get('intent.executionMinScore')?.version).toBe(1);
    expect(versions[0]).toMatchObject({
      key: 'intent.executionMinScore',
      version: 1,
      changeType: 'update',
      reason: '调高门槛',
    });
    expect(audit.recordTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        module: 'ai-config',
        action: 'config-update',
        target: 'intent.executionMinScore',
        from: null,
        to: 0.8,
        actorId: 'admin-1',
        role: Role.ADMIN,
      }),
    );
    expect(cache.applyAfterWrite).toHaveBeenCalledWith(
      'intent.executionMinScore',
      0.8,
      1,
    );
  });

  it('expectedVersion 不匹配返回 409 且不写入', async () => {
    const { prisma, items } = makePrisma({
      item: { key: 'intent.executionMinScore', value: 0.7, version: 2 },
    });
    const { service, audit } = makeService(prisma);

    await expect(
      service.update(
        'intent.executionMinScore',
        { value: 0.9, expectedVersion: 1 },
        ADMIN_ACTOR,
      ),
    ).rejects.toThrow(ConflictException);
    expect(items.get('intent.executionMinScore')?.value).toBe(0.7);
    expect(audit.recordTx).not.toHaveBeenCalled();
  });

  it('并发写入同一 expectedVersion 只有一个成功', async () => {
    const key = 'intent.executionMinScore';
    const { prisma } = makePrisma({
      item: { key, value: 0.7, version: 1 },
      versions: [
        {
          id: 'v-1',
          key,
          version: 1,
          value: 0.7,
          changeType: 'update',
          restoredFromVersion: null,
          reason: null,
          actorId: null,
          createdAt: new Date(),
        },
      ],
    });
    const { service } = makeService(prisma);

    const results = await Promise.allSettled([
      service.update(key, { value: 0.75, expectedVersion: 1 }, ADMIN_ACTOR),
      service.update(key, { value: 0.8, expectedVersion: 1 }, ADMIN_ACTOR),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const fulfilled = results.find((r) => r.status === 'fulfilled') as
      | PromiseFulfilledResult<{ version: number }>
      | undefined;
    expect(fulfilled?.value.version).toBe(2);
    const rejected = results.find((r) => r.status === 'rejected') as
      | PromiseRejectedResult
      | undefined;
    expect(rejected?.reason).toBeInstanceOf(ConflictException);
  });

  it('回滚恢复历史值并生成新版本；reset 删除覆盖回到默认', async () => {
    const key = 'intent.executionMinScore';
    const { prisma, items, versions } = makePrisma({
      item: { key, value: 0.8, version: 3 },
      versions: [
        {
          id: 'v-1',
          key,
          version: 1,
          value: 0.5,
          changeType: 'update',
          restoredFromVersion: null,
          reason: null,
          actorId: 'admin-1',
          createdAt: new Date(),
        },
        {
          id: 'v-2',
          key,
          version: 2,
          value: 0.6,
          changeType: 'update',
          restoredFromVersion: null,
          reason: null,
          actorId: 'admin-1',
          createdAt: new Date(),
        },
        {
          id: 'v-3',
          key,
          version: 3,
          value: 0.8,
          changeType: 'update',
          restoredFromVersion: null,
          reason: null,
          actorId: 'admin-1',
          createdAt: new Date(),
        },
      ],
    });
    const { service, cache, audit } = makeService(prisma);

    const rolledBack = await service.rollback(
      key,
      { version: 1, expectedVersion: 3, reason: '效果不好' },
      ADMIN_ACTOR,
    );
    expect(rolledBack).toMatchObject({ value: 0.5, version: 4 });
    expect(items.get(key)?.value).toBe(0.5);
    expect(versions[versions.length - 1]).toMatchObject({
      version: 4,
      changeType: 'rollback',
      restoredFromVersion: 1,
      reason: '效果不好',
    });
    expect(audit.recordTx).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'config-rollback',
        from: 0.8,
        to: 0.5,
      }),
    );
    expect(cache.applyAfterWrite).toHaveBeenCalledWith(key, 0.5, 4);

    const reset = await service.reset(
      key,
      { expectedVersion: 4, reason: '恢复默认' },
      ADMIN_ACTOR,
    );
    expect(reset).toMatchObject({ value: 0.7, version: 0, source: 'default' });
    expect(items.has(key)).toBe(false);
    expect(versions[versions.length - 1]).toMatchObject({
      version: 5,
      changeType: 'reset',
      value: 0.7,
    });
    expect(audit.recordTx).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'config-reset', from: 0.5, to: 0.7 }),
    );
    expect(cache.applyReset).toHaveBeenCalledWith(key);
  });

  it('回滚到当前版本返回 409', async () => {
    const key = 'intent.executionMinScore';
    const { prisma } = makePrisma({
      item: { key, value: 0.7, version: 2 },
      versions: [
        {
          id: 'v-2',
          key,
          version: 2,
          value: 0.7,
          changeType: 'update',
          restoredFromVersion: null,
          reason: null,
          actorId: null,
          createdAt: new Date(),
        },
      ],
    });
    const { service } = makeService(prisma);

    await expect(
      service.rollback(key, { version: 2, expectedVersion: 2 }, ADMIN_ACTOR),
    ).rejects.toThrow(ConflictException);
  });

  it('审计写入失败时配置不落地（fail-closed）', async () => {
    const { prisma, items } = makePrisma();
    const { service } = makeService(
      prisma,
      jest.fn().mockRejectedValue(new Error('audit down')),
    );

    await expect(
      service.update(
        'intent.executionMinScore',
        { value: 0.8, expectedVersion: 0 },
        ADMIN_ACTOR,
      ),
    ).rejects.toThrow('audit down');
    expect(items.has('intent.executionMinScore')).toBe(false);
  });

  it('权限矩阵：VIEWER 拒绝、ADMIN 不能写危险项、SUPER_ADMIN 需 confirm', async () => {
    const { prisma } = makePrisma();
    const { service } = makeService(prisma);

    await expect(
      service.update(
        'intent.executionMinScore',
        { value: 0.8, expectedVersion: 0 },
        { id: 'viewer-1', role: Role.VIEWER },
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.update(
        'security.injectionMode',
        { value: 'log', expectedVersion: 0 },
        ADMIN_ACTOR,
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.update(
        'security.injectionMode',
        { value: 'log', expectedVersion: 0 },
        SUPER_ACTOR,
      ),
    ).rejects.toThrow(BadRequestException);

    const ok = await service.update(
      'security.injectionMode',
      { value: 'log', expectedVersion: 0, confirm: true },
      SUPER_ACTOR,
    );
    expect(ok).toMatchObject({ value: 'log', source: 'db' });
  });

  it('未注册 key 与非法值返回 400', async () => {
    const { prisma } = makePrisma();
    const { service } = makeService(prisma);

    await expect(
      service.update(
        'llm.apiKey',
        { value: 'x', expectedVersion: 0 },
        ADMIN_ACTOR,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.update(
        'intent.executionMinScore',
        { value: 2, expectedVersion: 0 },
        ADMIN_ACTOR,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('版本列表返回倒序并补演员名', async () => {
    const key = 'intent.executionMinScore';
    const { prisma } = makePrisma({
      versions: [1, 2].map((version) => ({
        id: `v-${version}`,
        key,
        version,
        value: 0.7,
        changeType: 'update',
        restoredFromVersion: null,
        reason: null,
        actorId: 'admin-1',
        createdAt: new Date(),
      })),
    });
    const { service } = makeService(prisma);

    const result = await service.listVersions(key);
    expect(result.list.map((row) => row.version)).toEqual([2, 1]);
    expect(result.list[0].actorName).toBe('user-admin-1');
  });

  it('会话属性预览返回生效 schema 与抽取指令', () => {
    const { service } = makeService(makePrisma().prisma);

    const preview = service.getSessionAttributePreview();

    expect(Array.isArray(preview.schema)).toBe(true);
    expect(preview.schema.length).toBeGreaterThan(0);
    expect(preview.schema[0]).toHaveProperty('key');
    expect(preview.prompt).toContain('budget');
    expect(preview.prompt).toContain('只从「用户本轮发言」中抽取');
    expect(['db', 'env', 'default']).toContain(preview.source);
    expect(typeof preview.version).toBe('number');
  });

  it('memory.keySchema 空数组合法保存', async () => {
    const { prisma } = makePrisma();
    const { service } = makeService(prisma);

    const saved = await service.update(
      'memory.keySchema',
      { value: [], expectedVersion: 0 },
      ADMIN_ACTOR,
    );

    expect(saved).toMatchObject({ value: [], source: 'db' });
  });

  it('memory.keySchema 非法值返回 400', async () => {
    const { prisma } = makePrisma();
    const { service } = makeService(prisma);

    await expect(
      service.update(
        'memory.keySchema',
        {
          value: [
            {
              kind: 'preference',
              key: 'order_status',
              label: '订单',
              description: '业务事实不允许进入长期记忆。',
              examples: [],
              core: false,
              enabled: true,
            },
          ],
          expectedVersion: 0,
        },
        ADMIN_ACTOR,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.update(
        'memory.keySchema',
        { value: 'not-an-array', expectedVersion: 0 },
        ADMIN_ACTOR,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('memory.keySchema 并发保存同一 expectedVersion 只有一个成功', async () => {
    const key = 'memory.keySchema';
    const current = [
      {
        kind: 'preference',
        key: 'nickname',
        label: '昵称',
        description: '用户希望被称呼的昵称。',
        examples: [],
        core: true,
        enabled: true,
      },
    ];
    const { prisma } = makePrisma({
      item: { key, value: current, version: 1 },
      versions: [
        {
          id: 'v-1',
          key,
          version: 1,
          value: current,
          changeType: 'update',
          restoredFromVersion: null,
          reason: null,
          actorId: null,
          createdAt: new Date(),
        },
      ],
    });
    const { service } = makeService(prisma);

    const results = await Promise.allSettled([
      service.update(key, { value: [], expectedVersion: 1 }, ADMIN_ACTOR),
      service.update(
        key,
        { value: [{ ...current[0], key: 'alias' }], expectedVersion: 1 },
        ADMIN_ACTOR,
      ),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as
      | PromiseRejectedResult
      | undefined;
    expect(rejected?.reason).toBeInstanceOf(ConflictException);
  });

  it('memory.keySchema 拒绝 VIEWER 保存', async () => {
    const { prisma } = makePrisma();
    const { service } = makeService(prisma);

    await expect(
      service.update(
        'memory.keySchema',
        { value: [], expectedVersion: 0 },
        { id: 'viewer-1', role: Role.VIEWER },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('长期记忆键预览返回生效 schema、策略与抽取指令', () => {
    const { service } = makeService(makePrisma().prisma);

    const preview = service.getMemoryKeyPreview();

    expect(preview.schema.map((def) => def.key)).toEqual([
      'language',
      'addressAs',
      'city',
      'kyc_verified',
      'name',
    ]);
    expect(preview.policy).toBe('allow');
    expect(preview.prompt).toContain('可抽取的长期记忆键');
    expect(preview.prompt).toContain('preference.addressAs（称呼）');
    expect(preview.source).toBe('default');
    expect(preview.version).toBe(0);
  });
});
