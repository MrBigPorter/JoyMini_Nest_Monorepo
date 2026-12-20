import { BadRequestException } from '@nestjs/common';
import { EvalVariableMappingService } from './eval-variable-mapping.service';
import {
  BUILTIN_JUDGE_INPUT_MAPPING,
  BUILTIN_JUDGE_INPUT_MAPPING_V8,
} from '@api/admin/rag/variable-mapping.definitions';

/**
 * 变量映射服务单测：
 * - 内置 judge-input-v5 幂等（重复/并发只有一份 v1）
 * - 编辑 = 新版本 + 切指针；回滚只切指针
 * - 内置映射不可派生版本
 * - 非法 DSL 返回 400
 */

function makeFakePrisma() {
  const mappings = new Map<string, any>();
  const versions = new Map<string, any>();
  let seq = 0;

  const uniqueError = () =>
    Object.assign(new Error('P2002'), { code: 'P2002' });

  const fake: any = {
    mappings,
    versions,
    evalVariableMapping: {
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.id) return mappings.get(where.id) ?? null;
        return (
          [...mappings.values()].find((row) => row.key === where.key) ?? null
        );
      }),
      findMany: jest.fn(async () => [...mappings.values()]),
      create: jest.fn(async ({ data }: any) => {
        if ([...mappings.values()].some((row) => row.key === data.key)) {
          throw uniqueError();
        }
        const row = {
          id: `map-${++seq}`,
          activeVersionId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        mappings.set(row.id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = mappings.get(where.id);
        Object.assign(row, data);
        return row;
      }),
    },
    evalVariableMappingVersion: {
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.id) return versions.get(where.id) ?? null;
        const { mappingId, version } = where.mappingId_version;
        return (
          [...versions.values()].find(
            (row) => row.mappingId === mappingId && row.version === version,
          ) ?? null
        );
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        const row = versions.get(where.id);
        if (!row || row.mappingId !== where.mappingId) return null;
        return row;
      }),
      aggregate: jest.fn(async ({ where }: any) => {
        const rows = [...versions.values()].filter(
          (row) => row.mappingId === where.mappingId,
        );
        return {
          _max: { version: rows.reduce((m, v) => Math.max(m, v.version), 0) },
        };
      }),
      create: jest.fn(async ({ data }: any) => {
        if (
          [...versions.values()].some(
            (row) =>
              row.mappingId === data.mappingId &&
              row.version === data.version,
          )
        ) {
          throw uniqueError();
        }
        const row = { id: `mapv-${++seq}`, createdAt: new Date(), ...data };
        versions.set(row.id, row);
        return row;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        [...versions.values()].filter(
          (row) => row.mappingId === where.mappingId,
        ),
      ),
    },
    $queryRawUnsafe: jest.fn(async () => [{ lock: '' }]),
  };

  let queue: Promise<unknown> = Promise.resolve();
  fake.$transaction = jest.fn((cb: (tx: any) => unknown) => {
    const run = queue.then(() => cb(fake));
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  });

  return fake;
}

let fake: any;

function build() {
  fake = makeFakePrisma();
  return new EvalVariableMappingService(fake);
}

function customMapping(question = '问题') {
  return {
    variables: [
      { templateVariable: 'QUESTION', source: 'case', column: 'question', required: true },
      { templateVariable: 'ANSWER', source: 'result', column: 'answer', required: true },
      { templateVariable: 'EXPECTED_ANSWER', source: 'case', column: 'expectedAnswer', required: true },
    ],
  };
}

describe('EvalVariableMappingService', () => {
  it('内置 judge-input-v5 首次写入一份 v1 并激活，重复执行不新增', async () => {
    const service = build();

    const first = await service.ensureBuiltin('judge-input-v5');
    const second = await service.ensureBuiltin('judge-input-v5');

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(fake.mappings.size).toBe(1);
    expect(fake.versions.size).toBe(1);
    const mapping = [...fake.mappings.values()][0];
    expect(mapping.source).toBe('BUILTIN');
    expect(mapping.activeVersionId).toEqual(expect.any(String));
    const version = [...fake.versions.values()][0];
    expect(version.mapping).toEqual(BUILTIN_JUDGE_INPUT_MAPPING);
  });

  it('内置 judge-input-v8 幂等预置并保留 specVersion 与 REQUIRED_FACTS', async () => {
    const service = build();

    const first = await service.ensureBuiltin(
      'judge-input-v8',
      BUILTIN_JUDGE_INPUT_MAPPING_V8,
    );
    const second = await service.ensureBuiltin(
      'judge-input-v8',
      BUILTIN_JUDGE_INPUT_MAPPING_V8,
    );

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(fake.versions.size).toBe(1);
    const version = [...fake.versions.values()][0];
    expect(version.mapping).toEqual(BUILTIN_JUDGE_INPUT_MAPPING_V8);
    expect(version.mapping.specVersion).toBe('v8');
    expect(
      version.mapping.variables.map((v: any) => v.templateVariable),
    ).toEqual([
      'QUESTION',
      'ANSWER',
      'REQUIRED_FACTS',
      'REFERENCE_SOURCES',
      'CITED_SOURCES',
    ]);
  });

  it('并发执行内置种子只产生一份映射与版本', async () => {
    const service = build();

    await Promise.all([
      service.ensureBuiltin('judge-input-v5'),
      service.ensureBuiltin('judge-input-v5'),
    ]);

    expect(fake.mappings.size).toBe(1);
    expect(fake.versions.size).toBe(1);
  });

  it('自定义映射：编辑产生新版本并激活，回滚只切指针', async () => {
    const service = build();
    const { mapping } = await service.create(
      { key: 'custom-map', name: 'Custom', mapping: customMapping('v1 问题') },
      'admin-1',
    );

    const v2 = await service.createVersion(
      mapping.id,
      { mapping: customMapping('v2 问题') },
      'admin-1',
    );

    expect(v2.version).toBe(2);
    expect(fake.mappings.get(mapping.id).activeVersionId).toBe(v2.id);
    const v1 = [...fake.versions.values()].find((row) => row.version === 1);
    expect(v1.mapping.variables[0]).toMatchObject({
      templateVariable: 'QUESTION',
    });
    expect(v1.mapping).toEqual(customMapping('v1 问题'));

    await service.activate(mapping.id, v1.id);
    expect(fake.mappings.get(mapping.id).activeVersionId).toBe(v1.id);
    expect(fake.versions.get(v2.id).mapping).toEqual(customMapping('v2 问题'));
  });

  it('内置映射不可派生新版本', async () => {
    const service = build();
    await service.ensureBuiltin('judge-input-v5');
    const mapping = [...fake.mappings.values()][0];

    await expect(
      service.createVersion(mapping.id, { mapping: customMapping() }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('非法映射 DSL 返回 400 并指出问题', async () => {
    const service = build();

    await expect(
      service.create({
        key: 'bad-map',
        name: 'Bad',
        mapping: { variables: [] },
      }),
    ).rejects.toThrow('非空 variables');
  });
});
