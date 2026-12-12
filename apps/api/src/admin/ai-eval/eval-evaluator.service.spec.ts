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

  return {
    evaluators,
    versions,
    scores,
    assignments,
    evalEvaluator: {
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.id) return evaluators.get(where.id) ?? null;
        return (
          [...evaluators.values()].find((e) => e.key === where.key) ?? null
        );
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
      findMany: jest.fn(async () => [...evaluators.values()]),
    },
    evalEvaluatorVersion: {
      findUnique: jest.fn(async ({ where, include }: any) => {
        const row = versions.get(where.id) ?? null;
        if (row && include?.evaluator) return versionWithEvaluator(row);
        return row;
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        const row = versions.get(where.id);
        if (!row) return null;
        if (row.evaluatorId !== where.evaluatorId) return null;
        if (where.isDeleted === false && row.isDeleted) return null;
        return row;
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

function makeService() {
  return new EvalEvaluatorService(fake);
}

// $transaction 回调拿到的是 fake 自身，需要用同一引用；
// makeFakePrisma 返回对象在创建后再赋给模块级变量。
function build() {
  fake = makeFakePrisma();
  // 让事务回调拿到的 tx 与顶层同源
  fake.$transaction = jest.fn(async (cb: (tx: any) => unknown) => cb(fake));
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
