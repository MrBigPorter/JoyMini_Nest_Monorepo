import { BadRequestException } from '@nestjs/common';
import { EvalDatasetVersionService } from './eval-dataset-version.service';
import { hashCanonical } from './eval-canonical-json';

const SAMPLE_FACTS = [
  {
    factId: 'f1',
    factText: '2-4 天',
    sourceRefs: [{ docKey: 'shipping' }],
  },
];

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
  const admins = new Map<string, any>();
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
    admins,
    adminUser: {
      findMany: jest.fn(async ({ where }: any) => {
        const ids = new Set(where.id.in);
        return [...admins.values()].filter((row) => ids.has(row.id));
      }),
    },
    adminOperationLog: {
      findMany: jest.fn(async () => []),
    },
    aiEvalRun: {
      findMany: jest.fn(async () => []),
    },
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
        if (where.id) {
          const row = datasetVersions.get(where.id);
          if (!row || row.datasetId !== where.datasetId) return null;
          return row;
        }
        if (where.version?.lt !== undefined) {
          const rows = [...datasetVersions.values()]
            .filter(
              (row) =>
                row.datasetId === where.datasetId &&
                row.version < where.version.lt,
            )
            .sort((a, b) => b.version - a.version);
          return rows[0] ?? null;
        }
        return null;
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
  requiredFacts?: unknown;
  version?: number;
}) {
  const version = options.version ?? 1;
  const requiredFacts =
    options.requiredFacts !== undefined
      ? options.requiredFacts
      : options.expectedAnswer
        ? SAMPLE_FACTS
        : null;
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
    requiredFacts,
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
    requiredFacts?: unknown;
  },
) {
  const requiredFacts =
    options.requiredFacts !== undefined
      ? options.requiredFacts
      : options.expectedAnswer
        ? SAMPLE_FACTS
        : null;
  fake.caseVersions.set(`${caseId}:${version}`, {
    caseId,
    version,
    question: options.question,
    answer: options.answer ?? '交付时间 2-4 个工作日',
    expect: {},
    tags: null,
    expected: null,
    expectedAnswer: options.expectedAnswer ?? null,
    requiredFacts,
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
    expect(version.cases).toEqual([
      { caseId: 'c1', caseVersion: 1, requiredFacts: SAMPLE_FACTS },
    ]);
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
      { caseId: 'c1', caseVersion: 1, requiredFacts: SAMPLE_FACTS },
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
      { caseId: 'c1', caseVersion: 2, requiredFacts: SAMPLE_FACTS },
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

  it('发布新版本时持久化去空白后的原因', async () => {
    const service = build();
    addCase({ id: 'c1', question: '多久发货？' });

    const { version } = await service.publish(
      'ds-1',
      'admin-1',
      '  补充售后回归题  ',
    );

    expect(version.reason).toBe('补充售后回归题');
  });

  it('发布原因为空或仅空白时版本原因为 null', async () => {
    const service = build();
    addCase({ id: 'c1', question: '多久发货？' });

    const { version } = await service.publish('ds-1', 'admin-1', '   ');

    expect(version.reason).toBeNull();
  });

  it('同内容重复发布保留原版本的发布原因', async () => {
    const service = build();
    addCase({ id: 'c1', question: '多久发货？' });

    const first = await service.publish('ds-1', 'admin-1', '首次发布原因');
    const second = await service.publish('ds-1', 'admin-1', '再次发布原因');

    expect(second.created).toBe(false);
    expect(second.version.id).toBe(first.version.id);
    expect(second.version.reason).toBe('首次发布原因');
    expect(fake.datasets.get('ds-1').activeVersionId).toBe(first.version.id);
  });

  it('版本历史返回相邻版本变更摘要、发布原因与发布人', async () => {
    const service = build();
    fake.admins.set('admin-1', { id: 'admin-1', username: 'alice' });
    addCase({
      id: 'c1',
      question: 'v1 问题',
      expectedAnswer: 'v1 答案',
    });
    const v1 = await service.publish('ds-1', 'admin-1', '首版');

    fake.cases.get('c1').version = 2;
    fake.cases.get('c1').question = 'v2 问题';
    addCaseVersion('c1', 2, {
      question: 'v2 问题',
      expectedAnswer: 'v2 答案',
    });
    addCase({ id: 'c2', question: '新增题', expectedAnswer: '答案' });
    const v2 = await service.publish('ds-1', 'admin-1', '  补充新题  ');

    fake.cases.get('c2').isDeleted = true;
    const v3 = await service.publish('ds-1', 'admin-1', '删除旧题');

    // 历史版本无持久化原因时回查审计；无审计记录时为 null。
    fake.datasetVersions.get(v1.version.id).reason = null;
    fake.datasetVersions.get(v2.version.id).reason = null;
    fake.adminOperationLog.findMany.mockResolvedValue([
      {
        details: JSON.stringify({
          target: 'ds-1',
          to: `v1:${v1.version.id}`,
          reason: '审计里的首版原因',
        }),
      },
      {
        details: JSON.stringify({
          target: 'other-ds',
          to: `v2:${v2.version.id}`,
          reason: '别的数据集',
        }),
      },
      {
        details: JSON.stringify({
          target: 'ds-1',
          to: 'v2:dsv-unknown',
          reason: '别的版本',
        }),
      },
    ]);

    const versions = await service.listVersions('ds-1');

    expect(versions.map((row: any) => row.version)).toEqual([3, 2, 1]);
    expect(versions[0]).toMatchObject({
      publishReason: '删除旧题',
      createdByName: 'alice',
      changeSummary: {
        baseVersion: 2,
        isFirstVersion: false,
        total: 1,
        added: 0,
        modified: 0,
        removed: 1,
        unchanged: 1,
      },
    });
    expect(versions[1]).toMatchObject({
      publishReason: null,
      changeSummary: {
        baseVersion: 1,
        isFirstVersion: false,
        total: 2,
        added: 1,
        modified: 1,
        removed: 0,
        unchanged: 0,
      },
    });
    expect(versions[2]).toMatchObject({
      publishReason: '审计里的首版原因',
      createdByName: 'alice',
      changeSummary: {
        baseVersion: null,
        isFirstVersion: true,
        total: 1,
        added: 1,
        modified: 0,
        removed: 0,
        unchanged: 0,
      },
    });
    expect(fake.adminOperationLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          action: expect.any(String),
          details: { contains: 'ds-1' },
        }),
      }),
    );
  });

  it('版本历史按基线优先、全量兜底选择关联运行，排除子集并归一指标', async () => {
    const service = build();
    addCase({ id: 'c1', question: '题一' });
    const v1 = await service.publish('ds-1', null as any, 'v1');
    addCase({ id: 'c2', question: '题二' });
    const v2 = await service.publish('ds-1', null as any, 'v2');
    addCase({ id: 'c3', question: '题三' });
    const v3 = await service.publish('ds-1', null as any, 'v3');

    fake.aiEvalRun.findMany.mockResolvedValue([
      {
        id: 'run-v2-newer-full',
        datasetVersionId: v2.version.id,
        mode: 'EXTERNAL',
        scope: 'full',
        isBaseline: false,
        metricFamily: 'answer_accuracy-v3',
        startedAt: new Date('2026-12-16T10:00:00Z'),
        finishedAt: new Date('2026-12-16T10:10:00Z'),
        judgeModel: 'newer-model',
        judgeVendor: 'groq',
        judgeSpecVersion: 'judge-v1',
        judgePromptHash: 'aaaaaaaa',
        metricSpecVersion: 'metric-v3',
        codeVersion: 'sha-new',
        variableMappingVersionId: 'map-1',
        knowledgeFingerprint: 'kp-1',
        summary: { accuracy: 0.9, judgedCases: 10, coverage: 0.8 },
      },
      {
        id: 'run-v2-baseline',
        datasetVersionId: v2.version.id,
        mode: 'EXTERNAL',
        scope: 'full',
        isBaseline: true,
        metricFamily: 'answer_accuracy-v3',
        startedAt: new Date('2026-12-15T10:00:00Z'),
        finishedAt: new Date('2026-12-15T10:10:00Z'),
        judgeModel: 'baseline-model',
        judgeVendor: 'groq',
        judgeSpecVersion: 'judge-v1',
        judgePromptHash: 'bbbbbbbb',
        metricSpecVersion: 'metric-v3',
        codeVersion: 'sha-base',
        variableMappingVersionId: 'map-1',
        knowledgeFingerprint: 'kp-1',
        summary: {
          accuracy: 0.8,
          judgedCases: 8,
          coverage: 1,
          correct: 7,
          incorrect: 1,
          judgeError: 0,
          judgeAgreement: 0.95,
          judgeAgreementMeasured: 8,
        },
      },
      {
        id: 'run-v1-subset-newer',
        datasetVersionId: v1.version.id,
        mode: 'EXTERNAL',
        scope: 'subset',
        isBaseline: false,
        metricFamily: 'answer_accuracy-v3',
        startedAt: new Date('2026-12-16T10:00:00Z'),
        finishedAt: new Date('2026-12-16T10:10:00Z'),
        summary: { accuracy: 0.1 },
      },
      {
        id: 'run-v1-full',
        datasetVersionId: v1.version.id,
        mode: 'LIVE',
        scope: 'full',
        isBaseline: false,
        metricFamily: null,
        startedAt: new Date('2026-12-14T10:00:00Z'),
        finishedAt: new Date('2026-12-14T10:10:00Z'),
        judgeModel: null,
        summary: {
          passRate: 0.75,
          validPassRate: 0.8,
          judged: 8,
          total: 10,
          judgeErrorRate: 0.1,
          executionErrorRate: 0,
          metricFamily: 'verdict3',
        },
      },
      {
        id: 'run-v1-older-full',
        datasetVersionId: v1.version.id,
        mode: 'LIVE',
        scope: null,
        isBaseline: false,
        metricFamily: 'verdict3',
        startedAt: new Date('2026-12-13T10:00:00Z'),
        finishedAt: new Date('2026-12-13T10:10:00Z'),
        summary: { passRate: 0.5 },
      },
    ]);

    const versions = await service.listVersions('ds-1');
    const byVersion = new Map(versions.map((row: any) => [row.version, row]));

    expect(byVersion.get(2).latestRun).toMatchObject({
      id: 'run-v2-baseline',
      mode: 'EXTERNAL',
      isBaseline: true,
      metricFamily: 'answer_accuracy-v3',
      judgeModel: 'baseline-model',
      metrics: {
        rateKind: 'accuracy',
        rate: 0.8,
        judgedCases: 8,
        coverage: 1,
        correct: 7,
        incorrect: 1,
        judgeError: 0,
        judgeAgreement: 0.95,
        judgeAgreementMeasured: 8,
      },
    });
    expect(byVersion.get(1).latestRun).toMatchObject({
      id: 'run-v1-full',
      mode: 'LIVE',
      metricFamily: 'verdict3',
      judgeModel: null,
      metrics: {
        rateKind: 'passRate',
        rate: 0.75,
        validPassRate: 0.8,
        judged: 8,
        total: 10,
        judgeErrorRate: 0.1,
        executionErrorRate: 0,
      },
    });
    expect(byVersion.get(3).latestRun).toBeNull();
  });

  it('版本变更明细：首版列出全部用例', async () => {
    const service = build();
    addCase({ id: 'c1', question: '题一' });
    addCase({ id: 'c2', question: '题二' });
    const v1 = await service.publish('ds-1', null as any, '首版');

    const result = await service.readVersionChanges('ds-1', v1.version.id);

    expect(result).toMatchObject({
      versionId: v1.version.id,
      version: 1,
      baseVersion: null,
      isFirstVersion: true,
      summary: { total: 2, added: 2, modified: 0, removed: 0, unchanged: 0 },
      modified: [],
      removed: [],
      unchanged: 0,
    });
    expect(result.added.map((item: any) => item.caseId)).toEqual(['c1', 'c2']);
    expect(result.added[0]).toMatchObject({
      question: '题一',
      toVersion: 1,
    });
  });

  it('版本变更明细：返回修改字段与删除项，并校验版本归属', async () => {
    const service = build();
    addCase({ id: 'c1', question: '题一', expectedAnswer: '答一' });
    addCase({ id: 'c2', question: '题二' });
    const v1 = await service.publish('ds-1');

    fake.cases.get('c1').version = 2;
    fake.cases.get('c1').question = '题一改';
    addCaseVersion('c1', 2, {
      question: '题一改',
      expectedAnswer: '答二',
    });
    fake.cases.get('c2').isDeleted = true;
    addCase({ id: 'c3', question: '题三' });
    const v2 = await service.publish('ds-1');

    const result = await service.readVersionChanges('ds-1', v2.version.id);

    expect(result).toMatchObject({
      versionId: v2.version.id,
      version: 2,
      baseVersion: v1.version.version,
      isFirstVersion: false,
      summary: { total: 2, added: 1, modified: 1, removed: 1, unchanged: 0 },
    });
    expect(result.modified).toEqual([
      expect.objectContaining({
        caseId: 'c1',
        question: '题一改',
        changedFields: ['question', 'expectedAnswer'],
        fromVersion: 1,
        toVersion: 2,
      }),
    ]);
    expect(result.removed).toEqual([
      expect.objectContaining({
        caseId: 'c2',
        question: '题二',
        fromVersion: 1,
      }),
    ]);
    expect(result.added).toEqual([
      expect.objectContaining({ caseId: 'c3', question: '题三', toVersion: 1 }),
    ]);

    await expect(
      service.readVersionChanges('ds-1', 'missing-version'),
    ).rejects.toThrow('数据集版本不存在');

    fake.datasetVersions.set('dsv-other', {
      id: 'dsv-other',
      datasetId: 'ds-other',
      version: 1,
      cases: [],
    });
    await expect(
      service.readVersionChanges('ds-1', 'dsv-other'),
    ).rejects.toThrow('数据集版本不存在');
  });

  it('版本历史查询审计或运行失败时显式报错', async () => {
    const service = build();
    addCase({ id: 'c1', question: '题' });
    await service.publish('ds-1', null as any, 'v1');
    fake.datasetVersions.values().next().value.reason = null;

    fake.adminOperationLog.findMany.mockRejectedValueOnce(
      new Error('audit down'),
    );
    await expect(service.listVersions('ds-1')).rejects.toThrow('audit down');

    fake.adminOperationLog.findMany.mockResolvedValueOnce([]);
    fake.aiEvalRun.findMany.mockRejectedValueOnce(new Error('run db down'));
    await expect(service.listVersions('ds-1')).rejects.toThrow('run db down');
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

  it('知识用例缺少 requiredFacts 时拒绝发布并返回字段级原因', async () => {
    const service = build();
    addCase({
      id: 'c1',
      question: '多久发货？',
      expectedAnswer: '2-4 天',
      requiredFacts: null,
    });

    await expect(service.publish('ds-1')).rejects.toMatchObject({
      response: expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({
            caseId: 'c1',
            field: 'requiredFacts',
            path: 'requiredFacts',
          }),
        ]),
      }),
    });
    expect(fake.datasetVersions.size).toBe(0);
    expect(fake.datasets.get('ds-1').activeVersionId).toBeNull();
  });

  it('requiredFacts 非法（重复 factId）时拒绝发布', async () => {
    const service = build();
    addCase({
      id: 'c1',
      question: '多久发货？',
      expectedAnswer: '2-4 天',
      requiredFacts: [
        { factId: 'dup', factText: 'a', sourceRefs: [{ docKey: 'k' }] },
        { factId: 'dup', factText: 'b', sourceRefs: [{ docKey: 'k' }] },
      ],
    });

    await expect(service.publish('ds-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fake.datasetVersions.size).toBe(0);
  });

  it('合法 knowledge requiredFacts 可发布且进入快照', async () => {
    const service = build();
    addCase({ id: 'c1', question: '多久发货？', expectedAnswer: '2-4 天' });

    const { version } = await service.publish('ds-1');

    expect(version.cases).toEqual([
      { caseId: 'c1', caseVersion: 1, requiredFacts: SAMPLE_FACTS },
    ]);
  });

  it('e2e 外部快照数据集缺 requiredFacts 时允许发布（运行期 missing_reference 兜底）', async () => {
    const service = build();
    fake.datasets.set('e2e:full', {
      id: 'e2e:full',
      name: 'e2e:full',
      inputSchema: null,
      expectedOutputSchema: null,
      activeVersionId: null,
    });
    const original = fake.aiEvalDataset.findUnique;
    fake.aiEvalDataset.findUnique = jest.fn(async ({ where, include }: any) => {
      if (where.id === 'e2e:full') {
        const dataset = fake.datasets.get('e2e:full');
        if (!dataset) return null;
        const rows = [...fake.cases.values()].filter(
          (row) => row.datasetId === dataset.id && !row.isDeleted,
        );
        return { ...dataset, cases: rows };
      }
      return original({ where, include });
    });
    addCase({
      id: 'c1',
      question: 'e2e 题',
      expectedAnswer: '答案',
      requiredFacts: null,
    });
    fake.cases.get('c1').datasetId = 'e2e:full';
    fake.caseVersions.set('c1:1', {
      ...fake.caseVersions.get('c1:1'),
      requiredFacts: null,
    });
    // addCase 把数据集写为 ds-1，单独补一份 e2e 用例行
    fake.cases.set('c1', {
      ...fake.cases.get('c1'),
      datasetId: 'e2e:full',
    });

    const { version, created } = await service.publish('e2e:full');
    expect(created).toBe(true);
    expect(version.cases).toEqual([{ caseId: 'c1', caseVersion: 1 }]);
  });

  it('无 requiredFacts 的旧形态用例内容 hash 与旧快照口径一致', async () => {
    const service = build();
    addCase({ id: 'c1', question: '纯规则题' });

    const { version } = await service.publish('ds-1');

    expect(version.cases).toEqual([{ caseId: 'c1', caseVersion: 1 }]);
    expect(version.contentHash).toBe(
      hashCanonical({
        inputSchema: null,
        expectedOutputSchema: null,
        cases: [{ caseId: 'c1', caseVersion: 1 }],
      }),
    );
  });

  it('requiredFacts 变更产生新版本并在版本变更明细中列出字段', async () => {
    const service = build();
    addCase({ id: 'c1', question: '题一', expectedAnswer: '答一' });
    const v1 = await service.publish('ds-1');
    const v1Hash = v1.version.contentHash;

    fake.cases.get('c1').version = 2;
    fake.cases.get('c1').requiredFacts = [
      { factId: 'f1', factText: '答一', sourceRefs: [{ docKey: 'k2' }] },
    ];
    addCaseVersion('c1', 2, {
      question: '题一',
      expectedAnswer: '答一',
      requiredFacts: [
        { factId: 'f1', factText: '答一', sourceRefs: [{ docKey: 'k2' }] },
      ],
    });
    const v2 = await service.publish('ds-1');

    expect(v2.version.contentHash).not.toBe(v1Hash);
    expect(fake.datasetVersions.get(v1.version.id).cases).toEqual([
      { caseId: 'c1', caseVersion: 1, requiredFacts: SAMPLE_FACTS },
    ]);
    const changes = await service.readVersionChanges('ds-1', v2.version.id);
    expect(changes.modified).toEqual([
      expect.objectContaining({
        caseId: 'c1',
        changedFields: ['requiredFacts'],
      }),
    ]);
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
