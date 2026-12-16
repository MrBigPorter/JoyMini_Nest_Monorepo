import { BadRequestException } from '@nestjs/common';
import { EvalDatasetVersionService } from './eval-dataset-version.service';

/**
 * 数据集版本服务单测：
 * - 首次发布产生带内容 hash 的 v1 并激活
 * - 重复发布同一内容不产生新版本
 * - 编辑后用新版本发布，旧版本内容与 hash 不变
 * - 回滚只切激活指针，历史版本按钉住内容读取
 * - 并发发布同一内容只产生一个版本
 */

function makeFakePrisma() {
  const datasets = new Map<string, any>();
  const cases = new Map<string, any>();
  const caseVersions = new Map<string, any>();
  const datasetVersions = new Map<string, any>();
  let seq = 0;

  const uniqueError = () =>
    Object.assign(new Error('P2002'), { code: 'P2002' });

  datasets.set('ds-1', {
    id: 'ds-1',
    inputSchema: null,
    expectedOutputSchema: null,
    activeVersionId: null,
  });

  const fake: any = {
    datasets,
    cases,
    caseVersions,
    datasetVersions,
    aiEvalDataset: {
      findUnique: jest.fn(async ({ where, include }: any) => {
        const dataset = datasets.get(where.id);
        if (!dataset) return null;
        if (!include?.cases) return dataset;
        const rows = [...cases.values()].filter(
          (row) => row.datasetId === dataset.id && !row.isDeleted,
        );
        return { ...dataset, cases: rows };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = datasets.get(where.id);
        Object.assign(row, data);
        return row;
      }),
    },
    evalDatasetVersion: {
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.id) return datasetVersions.get(where.id) ?? null;
        const { datasetId, contentHash } = where.datasetId_contentHash;
        return (
          [...datasetVersions.values()].find(
            (row) =>
              row.datasetId === datasetId && row.contentHash === contentHash,
          ) ?? null
        );
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        const row = datasetVersions.get(where.id);
        if (!row || row.datasetId !== where.datasetId) return null;
        return row;
      }),
      aggregate: jest.fn(async ({ where }: any) => {
        const rows = [...datasetVersions.values()].filter(
          (row) => row.datasetId === where.datasetId,
        );
        return {
          _max: { version: rows.reduce((m, v) => Math.max(m, v.version), 0) },
        };
      }),
      create: jest.fn(async ({ data }: any) => {
        const rows = [...datasetVersions.values()];
        if (
          rows.some(
            (row) =>
              row.datasetId === data.datasetId && row.version === data.version,
          ) ||
          rows.some(
            (row) =>
              row.datasetId === data.datasetId &&
              row.contentHash === data.contentHash,
          )
        ) {
          throw uniqueError();
        }
        const row = {
          id: `dsv-${++seq}`,
          createdAt: new Date(),
          ...data,
        };
        datasetVersions.set(row.id, row);
        return row;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        [...datasetVersions.values()]
          .filter((row) => row.datasetId === where.datasetId)
          .sort((a, b) => b.version - a.version),
      ),
    },
    aiEvalCaseVersion: {
      findMany: jest.fn(async ({ where }: any) => {
        const caseIds = new Set(where.caseId.in);
        const versions = new Set(where.version.in);
        return [...caseVersions.values()].filter(
          (row) => caseIds.has(row.caseId) && versions.has(row.version),
        );
      }),
    },
    aiEvalCase: {
      findMany: jest.fn(async ({ where }: any) => {
        const ids = new Set(where.id.in);
        return [...cases.values()].filter((row) => ids.has(row.id));
      }),
    },
    $queryRawUnsafe: jest.fn(async () => [{ lock: '' }]),
  };

  // 事务串行化：模拟 advisory xact lock 对同一数据集的并发发布排队。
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
  return new EvalDatasetVersionService(fake);
}

function addCase(options: {
  id: string;
  question: string;
  answer?: string;
  expectedAnswer?: string | null;
  version?: number;
}) {
  const version = options.version ?? 1;
  fake.cases.set(options.id, {
    id: options.id,
    datasetId: 'ds-1',
    version,
    isDeleted: false,
    question: options.question,
    answer: options.answer ?? '交付时间 2-4 个工作日',
    expect: {},
    tags: null,
    expected: null,
    expectedAnswer: options.expectedAnswer ?? null,
    metadata: null,
  });
  addCaseVersion(options.id, version, options);
}

function addCaseVersion(
  caseId: string,
  version: number,
  options: {
    question: string;
    answer?: string;
    expectedAnswer?: string | null;
  },
) {
  fake.caseVersions.set(`${caseId}:${version}`, {
    caseId,
    version,
    question: options.question,
    answer: options.answer ?? '交付时间 2-4 个工作日',
    expect: {},
    tags: null,
    expected: null,
    expectedAnswer: options.expectedAnswer ?? null,
    metadata: null,
  });
}

describe('EvalDatasetVersionService', () => {
  it('首次发布产生 v1 并激活，快照与内容 hash 齐全', async () => {
    const service = build();
    addCase({ id: 'c1', question: '多久发货？', expectedAnswer: '2-4 天' });

    const { version, created } = await service.publish('ds-1', 'admin-1');

    expect(created).toBe(true);
    expect(version.version).toBe(1);
    expect(version.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(version.cases).toEqual([{ caseId: 'c1', caseVersion: 1 }]);
    expect(fake.datasets.get('ds-1').activeVersionId).toBe(version.id);
  });

  it('重复发布同一内容不产生新版本，只把指针指回已有版本', async () => {
    const service = build();
    addCase({ id: 'c1', question: '多久发货？', expectedAnswer: '2-4 天' });

    const first = await service.publish('ds-1');
    await service.activate('ds-1', first.version.id);
    fake.datasets.get('ds-1').activeVersionId = null;
    const second = await service.publish('ds-1');

    expect(second.created).toBe(false);
    expect(second.version.id).toBe(first.version.id);
    expect(fake.datasetVersions.size).toBe(1);
    expect(fake.datasets.get('ds-1').activeVersionId).toBe(first.version.id);
  });

  it('编辑已发布版本后发布新版本，旧版本内容与 hash 不变', async () => {
    const service = build();
    addCase({
      id: 'c1',
      question: '多久发货？',
      expectedAnswer: '2-4 天',
    });
    const v1 = await service.publish('ds-1');
    const v1Hash = v1.version.contentHash;

    // 编辑：用例版本 +1，历史版本行保留。
    fake.cases.get('c1').version = 2;
    fake.cases.get('c1').question = '多久发货？加急呢？';
    addCaseVersion('c1', 2, {
      question: '多久发货？加急呢？',
      expectedAnswer: '加急 1-2 天',
    });

    const v2 = await service.publish('ds-1');

    expect(v2.version.version).toBe(2);
    expect(v2.version.contentHash).not.toBe(v1Hash);
    expect(fake.datasetVersions.get(v1.version.id).contentHash).toBe(v1Hash);
    expect(fake.datasetVersions.get(v1.version.id).cases).toEqual([
      { caseId: 'c1', caseVersion: 1 },
    ]);
    expect(fake.datasets.get('ds-1').activeVersionId).toBe(v2.version.id);

    const pinnedV1 = await service.readPinnedCases('ds-1', v1.version.id);
    expect(pinnedV1[0].question).toBe('多久发货？');
    const pinnedV2 = await service.readPinnedCases('ds-1', v2.version.id);
    expect(pinnedV2[0].question).toBe('多久发货？加急呢？');
  });

  it('回滚只切换激活指针，历史版本仍按钉住内容读取', async () => {
    const service = build();
    addCase({ id: 'c1', question: 'v1 问题', expectedAnswer: 'v1 答案' });
    const v1 = await service.publish('ds-1');

    fake.cases.get('c1').version = 2;
    addCaseVersion('c1', 2, { question: 'v2 问题', expectedAnswer: 'v2 答案' });
    const v2 = await service.publish('ds-1');

    const rolledBack = await service.activate('ds-1', v1.version.id);

    expect(rolledBack.activeVersionId).toBe(v1.version.id);
    expect(fake.datasetVersions.get(v2.version.id).cases).toEqual([
      { caseId: 'c1', caseVersion: 2 },
    ]);
    const pinnedV2 = await service.readPinnedCases('ds-1', v2.version.id);
    expect(pinnedV2[0].question).toBe('v2 问题');
  });

  it('发布记录原因与版本号审计，操作者为传入管理员', async () => {
    fake = makeFakePrisma();
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new EvalDatasetVersionService(fake, audit as any);
    addCase({ id: 'c1', question: '多久发货？' });

    const { version } = await service.publish(
      'ds-1',
      'admin-1',
      '补充售后回归题',
    );

    expect(audit.record).toHaveBeenCalledWith({
      module: expect.any(String),
      action: expect.any(String),
      target: 'ds-1',
      to: `v${version.version}:${version.id}`,
      reason: '补充售后回归题',
      actorId: 'admin-1',
    });
  });

  it('两实例并发发布同一内容只产生一个版本', async () => {
    const service = build();
    addCase({ id: 'c1', question: '并发问题', expectedAnswer: '答案' });

    const [left, right] = await Promise.all([
      service.publish('ds-1'),
      service.publish('ds-1'),
    ]);

    expect(fake.datasetVersions.size).toBe(1);
    expect(left.version.id).toBe(right.version.id);
    expect([left.created, right.created].filter(Boolean)).toHaveLength(1);
  });

  it('已删除数据集拒绝发布且不产生版本', async () => {
    const service = build();
    fake.datasets.set('ds-deleted', {
      id: 'ds-deleted',
      inputSchema: null,
      expectedOutputSchema: null,
      activeVersionId: null,
      deletedAt: new Date('2026-12-17T00:00:00.000Z'),
    });
    addCase({ id: 'c1', question: '已删除集的题' });

    await expect(service.publish('ds-deleted')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fake.datasetVersions.size).toBe(0);
    expect(fake.datasets.get('ds-deleted').activeVersionId).toBeNull();
  });
});
