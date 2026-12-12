import { BadRequestException, ConflictException } from '@nestjs/common';
import { EvalEvaluatorService } from './eval-evaluator.service';

/**
 * 判官版本服务单测：
 * - 编辑产生新版本并切指针，旧版内容不变
 * - 回滚只切指针
 * - 内置版本不可删、激活版本不可删、被引用版本不可删
 * - 草案软删可恢复，同 (evaluatorId, version) 仍唯一
 */

function makeFakePrisma() {
  const evaluators = new Map<string, any>();
  const versions = new Map<string, any>();
  const scores: any[] = [];
  const assignments: any[] = [];
  let seq = 0;

  evaluators.set('ev-custom', {
    id: 'ev-custom',
    key: 'custom-judge',
    name: 'Custom',
    description: null,
    source: 'CUSTOM',
    activeVersionId: 'evv-1',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  versions.set('evv-1', {
    id: 'evv-1',
    evaluatorId: 'ev-custom',
    version: 1,
    promptTemplate: 'v1 prompt',
    promptHash: 'hash-1',
    model: 'deepseek-chat',
    vendor: 'deepseek',
    modelParams: {},
    outputDefinition: {},
    variableMapping: {},
    isDeleted: false,
    deletedAt: null,
    createdAt: new Date(),
  });
  evaluators.set('ev-builtin', {
    id: 'ev-builtin',
    key: 'rag-faithfulness',
    name: 'Builtin',
    description: null,
    source: 'BUILTIN',
    activeVersionId: 'evv-b1',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  versions.set('evv-b1', {
    id: 'evv-b1',
    evaluatorId: 'ev-builtin',
    version: 1,
    promptTemplate: 'builtin prompt',
    promptHash: 'hash-b',
    isDeleted: false,
    createdAt: new Date(),
  });
  seq = 100;

  const versionWithEvaluator = (row: any) => ({
    ...row,
    evaluator: evaluators.get(row.evaluatorId),
  });

  const withActiveVersion = (row: any) => ({
    ...row,
    activeVersion: row.activeVersionId
      ? (versions.get(row.activeVersionId) ?? null)
      : null,
  });

  return {
    evaluators,
    versions,
    scores,
    assignments,
    evalEvaluator: {
      findUnique: jest.fn(async ({ where, include }: any) => {
        const row = where.id
          ? (evaluators.get(where.id) ?? null)
          : ([...evaluators.values()].find((e) => e.key === where.key) ??
            null);
        if (!row) return null;
        return include?.activeVersion ? withActiveVersion(row) : row;
      }),
      findUniqueOrThrow: jest.fn(async ({ where, include }: any) => {
        const row = evaluators.get(where.id);
        if (!row) throw new Error('Eval evaluator not found');
        return include?.activeVersion ? withActiveVersion(row) : row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const row of evaluators.values()) {
          if (row.id !== where.id) continue;
          if (
            'activeVersionId' in where &&
            row.activeVersionId !== where.activeVersionId
          ) {
            continue;
          }
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      }),
      create: jest.fn(async ({ data }: any) => {
        if ([...evaluators.values()].some((e) => e.key === data.key)) {
          throw Object.assign(new Error('P2002'), { code: 'P2002' });
        }
        const row = {
          id: `ev-${++seq}`,
          activeVersionId: null,
          ...data,
        };
        evaluators.set(row.id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = evaluators.get(where.id);
        Object.assign(row, data);
        return row;
      }),
      findMany: jest.fn(async ({ include }: any = {}) =>
        [...evaluators.values()].map((row) => ({
          ...row,
          ...(include?.activeVersion
            ? { activeVersion: withActiveVersion(row).activeVersion }
            : {}),
          ...(include?.versions
            ? {
                versions: [...versions.values()]
                  .filter((v) => v.evaluatorId === row.id)
                  .sort((a, b) => b.version - a.version),
              }
            : {}),
        })),
      ),
    },
    evalEvaluatorVersion: {
      findUnique: jest.fn(async ({ where, include }: any) => {
        const row = versions.get(where.id) ?? null;
        if (row && include?.evaluator) return versionWithEvaluator(row);
        return row;
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        if (where.id) {
          const row = versions.get(where.id);
          if (!row) return null;
          if (where.evaluatorId && row.evaluatorId !== where.evaluatorId) {
            return null;
          }
          if (where.isDeleted === false && row.isDeleted) return null;
          return row;
        }
        const rows = [...versions.values()].filter(
          (v) =>
            v.evaluatorId === where.evaluatorId &&
            (where.isDeleted === undefined || v.isDeleted === where.isDeleted),
        );
        if (rows.length === 0) return null;
        return rows.sort((a, b) => b.version - a.version)[0];
      }),
      aggregate: jest.fn(async ({ where }: any) => {
        const rows = [...versions.values()].filter(
          (v) => v.evaluatorId === where.evaluatorId,
        );
        return {
          _max: { version: rows.reduce((m, v) => Math.max(m, v.version), 0) },
        };
      }),
      create: jest.fn(async ({ data }: any) => {
        const dup = [...versions.values()].some(
          (v) =>
            v.evaluatorId === data.evaluatorId && v.version === data.version,
        );
        if (dup) throw Object.assign(new Error('P2002'), { code: 'P2002' });
        const row = { id: `evv-${++seq}`, isDeleted: false, ...data };
        versions.set(row.id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = versions.get(where.id);
        Object.assign(row, data);
        return row;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        [...versions.values()].filter(
          (v) => v.evaluatorId === where.evaluatorId,
        ),
      ),
    },
    evalScore: {
      count: jest.fn(async ({ where }: any) => scores.length),
    },
    evalRuleEvaluatorAssignment: {
      count: jest.fn(async ({ where }: any) => assignments.length),
    },
    $transaction: jest.fn(async (cb: (tx: any) => unknown) => cb(fake)),
    $queryRawUnsafe: jest.fn(async () => [{ lock: '' }]),
  } as any;
}

let fake: any;
let audit: any;

function makeService() {
  return new EvalEvaluatorService(fake, audit);
}

// $transaction 回调拿到的是 fake 自身，需要用同一引用；
// makeFakePrisma 返回对象在创建后再赋给模块级变量。
// 事务回调抛错时把两张表恢复到事务前的快照，模拟数据库回滚。
function build() {
  fake = makeFakePrisma();
  audit = { recordTx: jest.fn(async () => ({ id: 'audit-1' })) };
  fake.$transaction = jest.fn(async (cb: (tx: any) => unknown) => {
    const evaluatorSnapshot = new Map(
      [...fake.evaluators].map(([key, row]) => [key, { ...row }]),
    );
    const versionSnapshot = new Map(
      [...fake.versions].map(([key, row]) => [key, { ...row }]),
    );
    try {
      return await cb(fake);
    } catch (error) {
      fake.evaluators.clear();
      for (const [key, row] of evaluatorSnapshot) {
        fake.evaluators.set(key, row);
      }
      fake.versions.clear();
      for (const [key, row] of versionSnapshot) {
        fake.versions.set(key, row);
      }
      throw error;
    }
  });
  return makeService();
}

describe('EvalEvaluatorService', () => {
  it('编辑产生新版本并激活，旧版本内容不变', async () => {
    const service = build();
    const version = await service.createVersion(
      'ev-custom',
      {
        promptTemplate: 'v2 prompt',
        model: 'deepseek-chat',
        vendor: 'deepseek',
      },
      'admin-1',
    );

    expect(version.version).toBe(2);
    expect(fake.evaluators.get('ev-custom').activeVersionId).toBe(version.id);
    expect(fake.versions.get('evv-1').promptTemplate).toBe('v1 prompt');
  });

  it('回滚只切换激活指针', async () => {
    const service = build();
    const v2 = await service.createVersion('ev-custom', {
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
    });

    await service.activate('ev-custom', 'evv-1');

    expect(fake.evaluators.get('ev-custom').activeVersionId).toBe('evv-1');
    expect(fake.versions.get(v2.id).promptTemplate).toBe('v2 prompt');
  });

  it('列表返回激活版本与全部历史版本（含软删），供 UI 标当前/恢复', async () => {
    const service = build();
    fake.versions.get('evv-1').isDeleted = true;

    const list = await service.list();

    expect(fake.evalEvaluator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          activeVersion: true,
          versions: expect.objectContaining({ orderBy: { version: 'desc' } }),
        }),
      }),
    );
    const custom = list.find((row: any) => row.id === 'ev-custom')!;
    expect(custom.activeVersion).toMatchObject({ id: 'evv-1', version: 1 });
    expect(custom.versions.map((v: any) => v.id)).toEqual(['evv-1']);
    expect(custom.versions[0].isDeleted).toBe(true);
  });

  it('内置判官不能派生新版本', async () => {
    const service = build();

    await expect(
      service.createVersion('ev-builtin', {
        promptTemplate: 'changed',
        model: 'deepseek-chat',
        vendor: 'deepseek',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('内置版本不可删除，只能停用', async () => {
    const service = build();

    await expect(service.softDeleteVersion('evv-b1')).rejects.toThrow(
      '内置判官版本不可删除，只能停用',
    );
  });

  it('激活中的版本不可删除', async () => {
    const service = build();

    await expect(service.softDeleteVersion('evv-1')).rejects.toThrow(
      '该版本仍是激活版本',
    );
  });

  it('被分数引用的版本不可删除', async () => {
    const service = build();
    const v2 = await service.createVersion('ev-custom', {
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
    });
    await service.activate('ev-custom', 'evv-1');
    fake.scores.push({ evaluatorVersionId: v2.id });

    await expect(service.softDeleteVersion(v2.id)).rejects.toThrow('不能删除');
  });

  it('草案软删后可恢复，版本号仍唯一', async () => {
    const service = build();
    const v2 = await service.createVersion('ev-custom', {
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
    });
    await service.activate('ev-custom', 'evv-1');

    const deleted = await service.softDeleteVersion(v2.id);
    expect(deleted.isDeleted).toBe(true);

    const restored = await service.restoreVersion(v2.id);
    expect(restored.isDeleted).toBe(false);

    // 再编辑一次：版本号必须接着 3，而不是复用被删的 2
    const v3 = await service.createVersion('ev-custom', {
      promptTemplate: 'v3 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
    });
    expect(v3.version).toBe(3);
  });

  it('expectedVersion 与激活版本一致时复制成功', async () => {
    const service = build();

    const v2 = await service.createVersion('ev-custom', {
      expectedVersion: 1,
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
    });

    expect(v2.version).toBe(2);
  });

  it('expectedVersion 与激活版本不一致时返回 409 且不产生新版本', async () => {
    const service = build();

    await expect(
      service.createVersion('ev-custom', {
        expectedVersion: 7,
        promptTemplate: 'v2 prompt',
        model: 'deepseek-chat',
        vendor: 'deepseek',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect([...fake.versions.values()]).toHaveLength(2);
  });

  it('激活时 expectedVersion 不一致返回 409 且指针不变', async () => {
    const service = build();
    const v2 = await service.createVersion('ev-custom', {
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
    });

    await expect(
      service.activate('ev-custom', 'evv-1', 1),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(fake.evaluators.get('ev-custom').activeVersionId).toBe(v2.id);
  });

  it('激活时 expectedVersion 一致则切指针，重复激活保持幂等', async () => {
    const service = build();
    await service.createVersion('ev-custom', {
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
    });

    const rolledBack = await service.activate('ev-custom', 'evv-1', 2);
    expect(rolledBack.activeVersionId).toBe('evv-1');

    // 已是 evv-1，再带当前版本号 1 提交同一激活请求不报错、不产生新行。
    const again = await service.activate('ev-custom', 'evv-1', 1);
    expect(again.activeVersionId).toBe('evv-1');
    // 初始 2 个版本 + 本次复制 1 个；重复激活不产生新版本。
    expect([...fake.versions.values()]).toHaveLength(3);
  });

  it('停用时 expectedVersion 不一致返回 409；一致则清空指针', async () => {
    const service = build();

    await expect(service.deactivate('ev-custom', 9)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(fake.evaluators.get('ev-custom').activeVersionId).toBe('evv-1');

    await service.deactivate('ev-custom', 1);
    expect(fake.evaluators.get('ev-custom').activeVersionId).toBeNull();
  });

  it('未携带 expectedVersion 时保持旧行为', async () => {
    const service = build();

    const v2 = await service.createVersion('ev-custom', {
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
    });
    expect(v2.version).toBe(2);

    const activated = await service.activate('ev-custom', 'evv-1');
    expect(activated.activeVersionId).toBe('evv-1');

    const deactivated = await service.deactivate('ev-custom');
    expect(deactivated.activeVersionId).toBeNull();
  });

  it('重复复制相同内容只产生一个版本', async () => {
    const service = build();
    const dto = {
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
      modelParams: { temperature: 0 },
      outputDefinition: { scoreType: 'BOOLEAN' },
    };

    const first = await service.createVersion('ev-custom', dto);
    expect(first.created).toBe(true);
    expect(first.version).toBe(2);

    const second = await service.createVersion('ev-custom', dto);
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
    expect(second.version).toBe(2);
    expect(
      [...fake.versions.values()].filter(
        (v) => v.evaluatorId === 'ev-custom',
      ),
    ).toHaveLength(2);
  });

  it('force 为 true 时相同内容也新建版本', async () => {
    const service = build();
    const dto = {
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
    };

    await service.createVersion('ev-custom', dto);
    const forced = await service.createVersion('ev-custom', {
      ...dto,
      force: true,
    });

    expect(forced.created).toBe(true);
    expect(forced.version).toBe(3);
  });

  it('内容指纹对键顺序不敏感，但对模型参数变化敏感', async () => {
    const service = build();
    const first = await service.createVersion('ev-custom', {
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
      modelParams: { temperature: 0, topP: 1 },
    });

    // 键顺序打乱仍然幂等
    const reordered = await service.createVersion('ev-custom', {
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
      modelParams: { topP: 1, temperature: 0 },
    });
    expect(reordered.id).toBe(first.id);

    // 参数值变化必须产生新版本
    const changed = await service.createVersion('ev-custom', {
      promptTemplate: 'v2 prompt',
      model: 'deepseek-chat',
      vendor: 'deepseek',
      modelParams: { temperature: 0.2, topP: 1 },
    });
    expect(changed.created).toBe(true);
    expect(changed.version).toBe(3);
  });

  it('复制版本在同一事务内写审计（含改前/改后与原因）', async () => {
    const service = build();

    await service.createVersion(
      'ev-custom',
      {
        promptTemplate: 'v2 prompt',
        model: 'deepseek-chat',
        vendor: 'deepseek',
        reason: '修正判分口径',
      },
      'admin-1',
    );

    expect(audit.recordTx).toHaveBeenCalledWith(
      fake,
      expect.objectContaining({
        module: 'ai-eval',
        action: 'evaluator-version-create',
        target: 'custom-judge',
        from: 1,
        to: 2,
        reason: '修正判分口径',
        actorId: 'admin-1',
      }),
    );
  });

  it('审计写入失败时配置变更回滚', async () => {
    const service = build();
    audit.recordTx.mockRejectedValueOnce(new Error('audit down'));

    await expect(
      service.createVersion('ev-custom', {
        promptTemplate: 'v2 prompt',
        model: 'deepseek-chat',
        vendor: 'deepseek',
      }),
    ).rejects.toThrow('audit down');

    expect([...fake.versions.values()]).toHaveLength(2);
    expect(fake.evaluators.get('ev-custom').activeVersionId).toBe('evv-1');
  });

  it('重复 key 新建判官返回冲突', async () => {
    const service = build();

    await expect(
      service.create({
        key: 'custom-judge',
        name: 'dup',
        promptTemplate: 'p',
        model: 'm',
        vendor: 'v',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
