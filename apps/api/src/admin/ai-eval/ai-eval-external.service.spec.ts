import { BadRequestException } from '@nestjs/common';
import {
  AiEvalDatasetService,
  EXTERNAL_RUN_STALE_MS,
  PROMOTE_BASELINE_LOCK_KEY,
} from './ai-eval-dataset.service';

/**
 * 外部（harness）运行单测：
 * - 首次按 fingerprint 物化数据集，同 fingerprint 复用
 * - 结果只写 answerVerdict / answerScore，verdict / score 为 null
 * - 三态分账：judge_error 不进准确率分母
 * - EXTERNAL 不受内部 stale 清扫与单 RUNNING 守卫影响
 */

function snapshotCases() {
  return [
    {
      caseId: 'q1',
      kind: 'kb',
      question: '联系 alice@example.com 怎么退款',
      expectedDocIds: ['doc-1'],
      lang: 'zh',
    },
    {
      caseId: 'q2',
      kind: 'kb',
      question: '到账要多久',
      expectedDocIds: ['doc-2'],
      lang: 'zh',
    },
    {
      caseId: 'q3',
      kind: 'kb',
      question: '优惠券怎么用',
      expectedDocIds: ['doc-3'],
      lang: 'zh',
    },
  ];
}

function makeExternalRun() {
  const cases = snapshotCases();
  return {
    id: 'run-ext-1',
    datasetId: 'ds-e2e',
    status: 'RUNNING',
    mode: 'EXTERNAL',
    baselineRunId: null,
    datasetSnapshot: { hash: 'fp1234', cases },
    codeVersion: 'sha-abc',
    gateMode: 'shadow',
    judgeSpecVersion: 'v1',
    metricSpecVersion: '3',
    datasetVersionId: 'dsv-1',
    variableMappingVersionId: 'mapv-1',
    knowledgeFingerprint: 'corpus-1',
    scope: 'full',
    knowledgeSnapshot: {
      fingerprint: 'corpus-1',
      before: { server: 'corpus-1', harness: 'corpus-1' },
    },
    dataset: {
      id: 'ds-e2e',
      name: 'e2e:fp1234',
      cases: cases.map((item, index) => ({
        id: `case-db-${index + 1}`,
        metadata: { e2eCaseId: item.caseId },
      })),
    },
  };
}

/** 满足最低样本量（总数 150、每种 kind ≥12）的全量用例快照。 */
function promotableCases() {
  return Array.from({ length: 150 }, (_, i) => ({
    caseId: `q${i}`,
    kind: i < 75 ? 'kb' : 'multi',
    question: `问题 ${i}`,
  }));
}

function promotableRun(overrides: Record<string, any> = {}) {
  return {
    id: 'run-ext-1',
    mode: 'EXTERNAL',
    datasetId: 'ds-e2e',
    status: 'COMPLETED',
    summary: {
      metricFamily: 'answer_accuracy-v5',
      judgeErrorRate: 0.01,
      judgeErrorKinds: [],
      judgeAgreement: 0.98,
      judgeAgreementMeasured: 40,
      judgeDisagreement: 1,
    },
    codeVersion: 'sha-abc',
    judgeSpecVersion: 'v8',
    metricSpecVersion: '7',
    datasetSnapshot: { hash: 'fp1234', cases: promotableCases() },
    knowledgeSnapshot: { stable: true, stableReason: 'stable' },
    datasetVersionId: 'dsv-1',
    variableMappingVersionId: 'mapv-1',
    scope: 'full',
    ...overrides,
  };
}

const V2_EXACT_REF = {
  documentVersionId: 'ver-shipping-1',
  docKey: 'shipping',
  chunkId: 'chunk-shipping-1',
  sectionPath: 'Shipping Timeline',
};

/** 150 条可发布契约 v2 用例：每条知识用例带 must_have 精确来源。 */
function v2PromotableCases(factText = '2-4 天') {
  return promotableCases().map((item) => ({
    ...item,
    expectedDocIds: ['shipping'],
    requiredFacts: [
      {
        factId: 'f1',
        factText,
        essentiality: 'must_have',
        sourceRefs: [V2_EXACT_REF],
      },
    ],
  }));
}

/** 满足 v2 来源校验的知识库行；activeVersion 可改为 2 模拟来源过期。 */
function mockValidProvenance(prisma: any, activeVersion = 1) {
  prisma.knowledgeDocument.findMany.mockResolvedValue([
    {
      id: 'doc-shipping',
      docId: 'shipping',
      activeVersion,
      deletedAt: null,
      isActive: true,
    },
  ]);
  prisma.knowledgeDocumentVersion.findMany.mockResolvedValue([
    {
      id: 'ver-shipping-1',
      documentId: 'doc-shipping',
      version: 1,
    },
  ]);
  prisma.documentChunk.findMany.mockResolvedValue([
    {
      id: 'chunk-shipping-1',
      documentId: 'doc-shipping',
      documentVersion: 1,
      headingPath: 'Shipping Timeline',
    },
  ]);
}

function promotableV6Run(
  overrides: Record<string, any> = {},
  cases: unknown[] = v2PromotableCases(),
) {
  const base = promotableRun({
    summary: {
      ...promotableRun().summary,
      metricFamily: 'answer_accuracy-v6',
      datasetContractVersion: 'required_facts_v2',
      judgePromptVersion: 'correctness-v5',
    },
    judgeSpecVersion: 'v9',
    metricSpecVersion: '8',
    datasetSnapshot: {
      hash: 'fp1234',
      contractVersion: 'required_facts_v2',
      judgePromptVersion: 'correctness-v5',
      cases,
    },
  });
  return { ...base, ...overrides };
}

function makeService() {
  const prisma: any = {
    aiEvalDataset: { findUnique: jest.fn(), create: jest.fn() },
    aiEvalRun: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    aiEvalResult: {
      createMany: jest.fn().mockResolvedValue({ count: 3 }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    aiEvalJudgeAttempt: {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    aiScore: { create: jest.fn() },
    evalScore: { findMany: jest.fn().mockResolvedValue([]) },
    evalDatasetVersion: {
      findFirst: jest.fn().mockResolvedValue({ id: 'dsv-1' }),
    },
    evalVariableMappingVersion: {
      findUnique: jest.fn().mockResolvedValue({ id: 'mapv-1' }),
    },
    conversation: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    knowledgeDocument: { findMany: jest.fn().mockResolvedValue([]) },
    knowledgeDocumentVersion: { findMany: jest.fn().mockResolvedValue([]) },
    documentChunk: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRawUnsafe: jest.fn().mockResolvedValue([{}]),
  };
  prisma.$transaction = jest.fn(async (cb: (tx: any) => unknown) => cb(prisma));
  const judge = { judge: jest.fn() };
  const aiCustomer = { testChat: jest.fn() };
  const queue = { add: jest.fn() };
  const corpusFingerprint = {
    getCurrent: jest.fn().mockResolvedValue({
      fingerprint: 'corpus-1',
      docs: [
        {
          id: 'doc-1',
          docId: 'refund-policy',
          locale: 'en',
          title: 'Refund',
          activeVersion: 1,
          activeChunkHash: 'chunk-hash',
          activeChunkCount: 2,
        },
      ],
      pendingActivation: [],
      generatedAt: '2026-11-24T00:00:00.000Z',
    }),
  };
  const releaseManifest = {
    ensureFromRun: jest.fn().mockResolvedValue(null),
    find: jest.fn(),
    markMissing: jest.fn(),
    currentPromptVersion: jest.fn(),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const scores = {
    listForAgreement: jest.fn().mockResolvedValue([]),
    listByRun: jest.fn().mockResolvedValue([]),
    write: jest.fn(),
  };
  const datasetVersions = {
    publish: jest.fn().mockResolvedValue({ version: { id: 'dv-test' } }),
  };
  const service = new AiEvalDatasetService(
    prisma,
    judge as any,
    aiCustomer as any,
    queue as any,
    corpusFingerprint as any,
    releaseManifest as any,
    audit as any,
    { resolve: jest.fn().mockResolvedValue([]) } as any,
    { run: jest.fn() } as any,
    scores as any,
    datasetVersions as any,
  );
  return {
    service,
    prisma,
    judge,
    corpusFingerprint,
    releaseManifest,
    audit,
    scores,
    datasetVersions,
  };
}

describe('AiEvalDatasetService external runs', () => {
  it('降级数据源拒绝启动运行，并带上降级原因', async () => {
    const { service, prisma } = makeService();

    await expect(
      service.createExternalRun({
        datasetFingerprint: 'fp1234',
        cases: snapshotCases(),
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v1',
        metricSpecVersion: '4',
        datasetSource: 'jsonl',
        datasetDegraded: true,
        datasetDegradedReason: 'db timeout',
        datasetVersionId: 'dsv-1',
        variableMappingVersionId: 'mapv-1',
      }),
    ).rejects.toThrow(/degraded.*db timeout/i);
    expect(prisma.aiEvalRun.create).not.toHaveBeenCalled();
  });

  it('首次创建按 fingerprint 物化数据集，并脱敏快照中的 PII', async () => {
    const { service, prisma } = makeService();
    const cases = snapshotCases();
    prisma.aiEvalDataset.findUnique.mockResolvedValue(null);
    prisma.aiEvalDataset.create.mockImplementation(({ data }: any) => ({
      id: 'ds-e2e',
      name: data.name,
      cases: data.cases.create.map((item: any, index: number) => ({
        id: `case-db-${index + 1}`,
        metadata: item.metadata,
      })),
    }));
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-ext-1' });

    await service.createExternalRun(
      {
        datasetFingerprint: 'fp1234',
        cases,
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v1',
        metricSpecVersion: '2',
        datasetVersionId: 'dsv-1',
        variableMappingVersionId: 'mapv-1',
      },
      'admin-1',
    );

    const datasetData = prisma.aiEvalDataset.create.mock.calls[0][0].data;
    expect(datasetData.name).toBe('e2e:fp1234');
    expect(datasetData.cases.create[0].metadata.e2eCaseId).toBe('q1');
    expect(datasetData.cases.create[0].question).toContain('a***@example.com');
    expect(datasetData.cases.create[0].answer).toBe('');

    const runData = prisma.aiEvalRun.create.mock.calls[0][0].data;
    expect(runData.mode).toBe('EXTERNAL');
    expect(runData.datasetSnapshot.hash).toBe('fp1234');
    expect(runData.datasetSnapshot.cases[0].question).toContain(
      'a***@example.com',
    );
    expect(runData.codeVersion).toBe('sha-abc');
    expect(runData.metricSpecVersion).toBe('2');
    expect(runData.datasetVersionId).toBe('dsv-1');
    expect(runData.variableMappingVersionId).toBe('mapv-1');
    expect(runData.knowledgeFingerprint).toBe('corpus-1');
    expect(runData.scope).toBe('full');
    expect(runData.knowledgeSnapshot.stable).toBe(false);
    expect(runData.knowledgeSnapshot.before.server).toBe('corpus-1');
    expect(runData.knowledgeSnapshot.docs).toHaveLength(1);
  });

  it('同 fingerprint 复用已有数据集，不重复创建', async () => {
    const { service, prisma } = makeService();
    const run = makeExternalRun();
    prisma.aiEvalDataset.findUnique.mockResolvedValue(run.dataset);
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-ext-1' });

    await service.createExternalRun({
      datasetFingerprint: 'fp1234',
      cases: snapshotCases(),
      codeVersion: 'sha-abc',
      gateMode: 'shadow',
      judgeSpecVersion: 'v1',
      metricSpecVersion: '2',
      datasetVersionId: 'dsv-1',
      variableMappingVersionId: 'mapv-1',
    });

    expect(prisma.aiEvalDataset.create).not.toHaveBeenCalled();
    expect(prisma.aiEvalRun.create.mock.calls[0][0].data.datasetId).toBe(
      'ds-e2e',
    );
  });

  it('快照与已有数据集用例数不一致时拒绝', async () => {
    const { service, prisma } = makeService();
    const run = makeExternalRun();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      ...run.dataset,
      cases: run.dataset.cases.slice(0, 1),
    });

    await expect(
      service.createExternalRun({
        datasetFingerprint: 'fp1234',
        cases: snapshotCases(),
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v1',
        metricSpecVersion: '2',
        datasetVersionId: 'dsv-1',
        variableMappingVersionId: 'mapv-1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('缺少数据集版本或映射版本时拒绝启动运行', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue(
      makeExternalRun().dataset,
    );

    await expect(
      service.createExternalRun({
        datasetFingerprint: 'fp1234',
        cases: snapshotCases(),
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v1',
        metricSpecVersion: '2',
        variableMappingVersionId: 'mapv-1',
      } as any),
    ).rejects.toThrow(/datasetVersionId/);
    await expect(
      service.createExternalRun({
        datasetFingerprint: 'fp1234',
        cases: snapshotCases(),
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v1',
        metricSpecVersion: '2',
        datasetVersionId: 'dsv-1',
      } as any),
    ).rejects.toThrow(/variableMappingVersionId/);
    expect(prisma.aiEvalRun.create).not.toHaveBeenCalled();
  });

  it('上送版本不属于物化数据集时，为数据集发布版本并钉住', async () => {
    const { service, prisma, datasetVersions } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue(
      makeExternalRun().dataset,
    );
    prisma.evalDatasetVersion.findFirst.mockResolvedValue(null);
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-ext-1' });

    await service.createExternalRun({
      datasetFingerprint: 'fp1234',
      cases: snapshotCases(),
      codeVersion: 'sha-abc',
      gateMode: 'shadow',
      judgeSpecVersion: 'v1',
      metricSpecVersion: '2',
      datasetVersionId: 'dsv-other',
      variableMappingVersionId: 'mapv-1',
    });

    expect(datasetVersions.publish).toHaveBeenCalledWith('ds-e2e', undefined);
    expect(prisma.aiEvalRun.create.mock.calls[0][0].data.datasetVersionId).toBe(
      'dv-test',
    );
  });

  it('上送版本已属于物化数据集时直接钉住，不重复发布', async () => {
    const { service, prisma, datasetVersions } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue(
      makeExternalRun().dataset,
    );
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-ext-1' });

    await service.createExternalRun({
      datasetFingerprint: 'fp1234',
      cases: snapshotCases(),
      codeVersion: 'sha-abc',
      gateMode: 'shadow',
      judgeSpecVersion: 'v1',
      metricSpecVersion: '2',
      datasetVersionId: 'dsv-1',
      variableMappingVersionId: 'mapv-1',
    });

    expect(datasetVersions.publish).not.toHaveBeenCalled();
    expect(prisma.aiEvalRun.create.mock.calls[0][0].data.datasetVersionId).toBe(
      'dsv-1',
    );
  });

  it('映射版本不存在时拒绝启动运行', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue(
      makeExternalRun().dataset,
    );
    prisma.evalVariableMappingVersion.findUnique.mockResolvedValue(null);

    await expect(
      service.createExternalRun({
        datasetFingerprint: 'fp1234',
        cases: snapshotCases(),
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v1',
        metricSpecVersion: '2',
        datasetVersionId: 'dsv-1',
        variableMappingVersionId: 'mapv-404',
      }),
    ).rejects.toThrow(/does not exist/);
    expect(prisma.aiEvalRun.create).not.toHaveBeenCalled();
  });

  it('EXTERNAL run 不被 executeRun 重跑', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.executeRun('run-ext-1');

    expect(judge.judge).not.toHaveBeenCalled();
    expect(prisma.aiEvalResult.createMany).not.toHaveBeenCalled();
  });

  it('stale 清扫对 EXTERNAL 使用 24 小时阈值，且不混入内部清扫', async () => {
    const { service, prisma } = makeService();

    await (service as any).sweepStaleRuns();

    const calls = prisma.aiEvalRun.updateMany.mock.calls.map(
      (call: any[]) => call[0].where,
    );
    expect(calls[0].mode).toEqual({ not: 'EXTERNAL' });
    expect(calls[1].mode).toBe('EXTERNAL');
    const externalCutoff = calls[1].startedAt.lt.getTime();
    expect(Date.now() - externalCutoff).toBeGreaterThanOrEqual(
      EXTERNAL_RUN_STALE_MS - 5_000,
    );
  });

  it('收尾写入知识快照：服务端与 harness 前后一致时 stable=true', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
      knowledgeFingerprintBefore: 'corpus-1',
      knowledgeFingerprintAfter: 'corpus-1',
    });

    const data = prisma.aiEvalRun.update.mock.calls[0][0].data;
    expect(data.knowledgeSnapshot.stable).toBe(true);
    expect(data.knowledgeSnapshot.stableReason).toBe('stable');
    expect(data.knowledgeSnapshot.after).toEqual({
      server: 'corpus-1',
      harness: 'corpus-1',
    });
    expect(data.knowledgeSnapshot.docs).toHaveLength(1);
    expect(data.summary.datasetVersionId).toBe('dsv-1');
    expect(data.summary.variableMappingVersionId).toBe('mapv-1');
  });

  it('运行中语料变化时快照记 stable=false 并给出原因', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
      knowledgeFingerprintBefore: 'corpus-1',
      knowledgeFingerprintAfter: 'corpus-2',
    });

    const data = prisma.aiEvalRun.update.mock.calls[0][0].data;
    expect(data.knowledgeSnapshot.stable).toBe(false);
    expect(data.knowledgeSnapshot.stableReason).toBe('harness_corpus_changed');
  });

  it('外部结果带 conversationId 时把运行/用例回写到会话', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        {
          caseId: 'q1',
          answerVerdict: 'correct',
          reason: 'ok',
          conversationId: 'conv-1',
        },
        { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
    });

    expect(prisma.conversation.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.conversation.updateMany).toHaveBeenCalledWith({
      where: { id: 'conv-1' },
      data: { evalRunId: 'run-ext-1', evalCaseId: 'case-db-1' },
    });
  });

  it('外部结果不带 conversationId 时不写会话关联', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
    });

    expect(prisma.conversation.updateMany).not.toHaveBeenCalled();
  });

  it('写入三态结果：verdict/score 留空，judge_error 不进准确率分母', async () => {
    const { service, prisma } = makeService();
    const run = makeExternalRun();
    prisma.aiEvalRun.findUnique.mockResolvedValue(run);

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        {
          caseId: 'q1',
          answerVerdict: 'correct',
          reason: 'ok',
          grounding: 'kb',
          judgeAgreement: 1,
          judgeSuccessfulAttempts: 3,
        },
        {
          caseId: 'q2',
          answerVerdict: 'incorrect',
          reason: 'no',
          grounding: 'kb',
          judgeAgreement: 0.67,
          judgeSuccessfulAttempts: 3,
        },
        {
          caseId: 'q3',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'timeout',
          reason: 'judge timeout',
          grounding: 'kb',
          judgeAgreement: 1,
          judgeSuccessfulAttempts: 3,
          judgeDisagreement: true,
        },
      ],
    });

    const rows = prisma.aiEvalResult.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(3);
    expect(rows[0]).not.toHaveProperty('verdict');
    expect(rows[0]).not.toHaveProperty('score');
    expect(rows[0].answerScore).toBe(1);
    expect(rows[1].answerScore).toBe(0);
    expect(rows[2].judgeSpecVersion).toBe('v1');

    const summary = prisma.aiEvalRun.update.mock.calls[0][0].data.summary;
    expect(summary.total).toBe(3);
    expect(summary.accuracy).toBe(0.5);
    expect(summary.judgeErrorRate).toBe(0.3333);
    expect(summary.judgeErrorKinds).toEqual([{ kind: 'timeout', count: 1 }]);
    expect(summary.answerVerdicts).toEqual({
      correct: 1,
      incomplete: 0,
      incorrect: 1,
      reference_gap: 0,
      missing_reference: 0,
      judge_error: 1,
    });
    expect(summary.grounding).toEqual({ kb: 3 });
    expect(summary.mode).toBe('EXTERNAL');
    // 族随数字走：外部口径固定 answer_accuracy-v5，消费方不用猜 key 属于哪族。
    expect(summary.metricFamily).toBe('answer_accuracy-v5');
    // 判官稳定性进 summary Json（不加数据库列）：3 条都有 ≥2 次成功，1 条全票一致。
    expect(summary.judgeAgreement).toBe(0.3333);
    expect(summary.judgeAgreementMeasured).toBe(3);
    expect(summary.judgeDisagreement).toBe(1);
    // harness 没有上报多路 EvalScore：模型间一致率如实标不可计算，
    // 不拿重复采样冒充，也不影响 accuracy 与运行状态。
    expect(summary.judgeModelAgreement).toEqual({
      status: 'not_computable',
      value: null,
      sampleSize: 0,
      evaluators: [],
    });
  });

  it('外部 ingest 把判官尝试与结果同批写入，来源为依据判定且原始输出脱敏', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        {
          caseId: 'q1',
          answerVerdict: 'correct',
          reason: 'ok',
          judgeInputHash: 'hash-1',
          judgeAttempts: [
            {
              attemptIndex: 0,
              outcome: 'success',
              verdict: 'faithful',
              score: 1,
              rawOutput: '{"faithful":true,"reason":"联系 13800000000"}',
              judgeVersion: 'strict-v1',
            },
          ],
        },
        { caseId: 'q2', answerVerdict: 'incorrect', reason: 'no' },
        {
          caseId: 'q3',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'timeout',
          reason: 'judge timeout',
        },
      ],
    });

    // 与结果行同一事务写入（成功路径只开一次事务）。
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const attempts = prisma.aiEvalJudgeAttempt.createMany.mock.calls[0][0].data;
    expect(attempts).toEqual([
      {
        runId: 'run-ext-1',
        caseId: 'case-db-1',
        source: 'faithfulness',
        attemptIndex: 0,
        outcome: 'success',
        verdict: 'faithful',
        score: 1,
        errorKind: null,
        rawOutput: '{"faithful":true,"reason":"联系 138****0000"}',
        rawTruncated: false,
        judgeVersion: 'strict-v1',
        judgeInputHash: 'hash-1',
        missingFactIds: null,
        gapFactIds: null,
        omittedSupportingFactIds: null,
      },
    ]);
  });

  it('外部 ingest 保留 correctness-v4 的 missingFactIds / gapFactIds', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        {
          caseId: 'q1',
          answerVerdict: 'incomplete',
          reason: '漏了时效',
          judgeAttempts: [
            {
              attemptIndex: 0,
              outcome: 'success',
              verdict: 'incomplete',
              score: 0.5,
              missingFactIds: ['refund_timing'],
              gapFactIds: [],
            },
          ],
        },
        {
          caseId: 'q2',
          answerVerdict: 'reference_gap',
          reason: 'KB 无出处',
          judgeAttempts: [
            {
              attemptIndex: 0,
              outcome: 'success',
              verdict: 'reference_gap',
              gapFactIds: ['return_path'],
            },
          ],
        },
        {
          caseId: 'q3',
          answerVerdict: 'correct',
          reason: 'ok',
        },
      ],
    });

    const attempts = prisma.aiEvalJudgeAttempt.createMany.mock.calls[0][0].data;
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({
      caseId: 'case-db-1',
      verdict: 'incomplete',
      missingFactIds: ['refund_timing'],
      gapFactIds: [],
    });
    expect(attempts[1]).toMatchObject({
      caseId: 'case-db-2',
      verdict: 'reference_gap',
      missingFactIds: null,
      gapFactIds: ['return_path'],
    });
  });

  it('外部 ingest 保留 correctness-v5 的 omittedSupportingFactIds', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        {
          caseId: 'q1',
          answerVerdict: 'correct',
          reason: '必答事实覆盖，可选事实未提',
          judgeAttempts: [
            {
              attemptIndex: 0,
              outcome: 'success',
              verdict: 'faithful',
              score: 1,
              missingFactIds: [],
              gapFactIds: [],
              omittedSupportingFactIds: ['refund_note'],
            },
          ],
        },
        { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
    });

    const attempts = prisma.aiEvalJudgeAttempt.createMany.mock.calls[0][0].data;
    expect(attempts).toEqual([
      expect.objectContaining({
        caseId: 'case-db-1',
        verdict: 'faithful',
        missingFactIds: [],
        gapFactIds: [],
        omittedSupportingFactIds: ['refund_note'],
      }),
    ]);
  });

  it('分层分母：reference_gap / missing_reference / judge_error 不进准确率分母', async () => {
    const { service } = makeService();

    const summary = await (service as any).buildExternalSummary(
      {
        id: 'run-ext-1',
        baselineRunId: null,
        datasetSnapshot: { hash: 'fp1234', cases: [] },
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v8',
        metricSpecVersion: '7',
      },
      [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'incomplete', reason: 'missing' },
        { caseId: 'q3', answerVerdict: 'incorrect', reason: 'wrong' },
        { caseId: 'q4', answerVerdict: 'reference_gap', reason: 'gap' },
        {
          caseId: 'q5',
          answerVerdict: 'missing_reference',
          reason: 'no reference',
        },
        {
          caseId: 'q6',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'timeout',
          reason: 'judge timeout',
        },
      ],
    );

    // 准确率分母 = correct + incomplete + incorrect = 3，
    // 不含 reference_gap / missing_reference / judge_error。
    expect(summary.accuracy).toBe(0.3333);
    expect(summary.groundedCorrectRate).toBe(0.3333);
    expect(summary.answerCompleteness).toBe(0.5);
    expect(summary.referenceGap).toBe(1);
    expect(summary.kbGapCount).toBe(1);
    expect(summary.referenceGapRate).toBe(0.25);
    expect(summary.missingReference).toBe(1);
    expect(summary.judgeError).toBe(1);
    // 判官失败率分母 = 4 条成功判定（含 reference_gap）+ 1 条超时失败 = 5；
    // missing_reference 未调用判官，不进分母。
    expect(summary.judgeErrorRate).toBe(0.2);
    expect(summary.judgedCases).toBe(3);
    expect(summary.coverage).toBe(0.5);
    expect(summary.judgeUnavailable).toBe(false);
    expect(summary.answerVerdicts).toEqual({
      correct: 1,
      incomplete: 1,
      incorrect: 1,
      reference_gap: 1,
      missing_reference: 1,
      judge_error: 1,
    });
  });

  it('旧客户端不带判官尝试时照常收录，不写尝试记录', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'incorrect', reason: 'no' },
        {
          caseId: 'q3',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'timeout',
          reason: 'judge timeout',
        },
      ],
    });

    expect(prisma.aiEvalJudgeAttempt.createMany).not.toHaveBeenCalled();
    expect(prisma.aiEvalRun.update.mock.calls[0][0].data.status).toBe(
      'COMPLETED',
    );
  });

  it('尝试记录写入失败只告警，运行仍收尾为已完成', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());
    prisma.aiEvalJudgeAttempt.createMany.mockRejectedValue(
      new Error('relation "ai_eval_judge_attempts" does not exist'),
    );

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        {
          caseId: 'q1',
          answerVerdict: 'correct',
          reason: 'ok',
          judgeAttempts: [{ outcome: 'success', verdict: 'faithful' }],
        },
        { caseId: 'q2', answerVerdict: 'incorrect', reason: 'no' },
        {
          caseId: 'q3',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'timeout',
          reason: 'judge timeout',
        },
      ],
    });

    // 事务回滚后不带尝试重写一次；结果与运行状态照常落库。
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    const updateCalls = prisma.aiEvalRun.update.mock.calls;
    const update = updateCalls[updateCalls.length - 1][0];
    expect(update.data.status).toBe('COMPLETED');
    expect(prisma.aiEvalResult.createMany).toHaveBeenCalledTimes(2);
  });

  it('基线对比跳过未判定条目：判官失败不算回归，也不算修复', async () => {
    const { service, prisma } = makeService();
    const run = { ...makeExternalRun(), baselineRunId: 'run-base' };
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(run) // 本次 run
      .mockResolvedValueOnce({
        // 基线的 summary + 每条 answerVerdict
        summary: {
          metricFamily: 'answer_accuracy-v5',
          metricSpecVersion: '7',
          accuracy: 0.5,
        },
        datasetSnapshot: run.datasetSnapshot,
        results: [
          { caseId: 'q1', answerVerdict: 'correct' },
          { caseId: 'q2', answerVerdict: 'judge_error' },
          { caseId: 'q3', answerVerdict: 'incorrect' },
        ],
      })
      .mockResolvedValueOnce({ status: 'RUNNING' }) // 事务内状态复核
      .mockResolvedValueOnce({ ...run, status: 'COMPLETED' }); // getRun

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        // 基线 correct、本次判官失败：判官故障不能被记成一次回归。
        {
          caseId: 'q1',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'timeout',
          reason: 'judge timeout',
        },
        // 基线判官失败、本次 correct：也不是「修复」，因为上一次根本没判定。
        { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q3', answerVerdict: 'incorrect', reason: 'no' },
      ],
      knowledgeFingerprintBefore: 'corpus-1',
      knowledgeFingerprintAfter: 'corpus-1',
    });

    const summary = prisma.aiEvalRun.update.mock.calls[0][0].data.summary;
    expect(summary.newFailures).toBe(0);
    expect(summary.fixed).toBe(0);
    // 准确率只看判过的：1 correct / 2 judged，与基线 0.5 持平。
    expect(summary.accuracy).toBe(0.5);
    expect(summary.delta).toBe(0);
  });

  it('requiredFacts 指纹与基线不同源时拒绝相减并给可读原因', async () => {
    const { service, prisma } = makeService();
    const baseRun = makeExternalRun();
    const facts = (text: string) =>
      baseRun.datasetSnapshot.cases.map((item) => ({
        ...item,
        requiredFacts: [
          {
            factId: 'f1',
            factText: text,
            sourceRefs: [{ docKey: 'refund-policy' }],
          },
        ],
      }));
    const run = {
      ...baseRun,
      baselineRunId: 'run-base',
      datasetSnapshot: {
        ...baseRun.datasetSnapshot,
        cases: facts('新口径'),
      },
    };
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(run)
      .mockResolvedValueOnce({
        summary: {
          metricFamily: 'answer_accuracy-v5',
          metricSpecVersion: '7',
          accuracy: 0.5,
        },
        datasetSnapshot: {
          ...baseRun.datasetSnapshot,
          cases: facts('旧口径'),
        },
        results: [{ caseId: 'q1', answerVerdict: 'correct' }],
      })
      .mockResolvedValueOnce({ status: 'RUNNING' })
      .mockResolvedValueOnce({ ...run, status: 'COMPLETED' });

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'incorrect', reason: 'no' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
      knowledgeFingerprintBefore: 'corpus-1',
      knowledgeFingerprintAfter: 'corpus-1',
    });

    const summary = prisma.aiEvalRun.update.mock.calls[0][0].data.summary;
    expect(summary.baselineIncomparableReason).toMatch(
      /requiredFacts fingerprint mismatch: .* required facts changed/,
    );
    expect(summary).not.toHaveProperty('baselineAccuracy');
    expect(summary).not.toHaveProperty('delta');
    expect(summary.requiredFactsFingerprint).toBeTruthy();
  });

  it('基线 datasetContractVersion 不同源时拒绝相减并给可读原因', async () => {
    const { service, prisma } = makeService();
    const run = { ...makeExternalRun(), baselineRunId: 'run-base' };
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(run)
      .mockResolvedValueOnce({
        summary: {
          metricFamily: 'answer_accuracy-v5',
          metricSpecVersion: '7',
          datasetContractVersion: 'required_facts_v2',
          accuracy: 0.5,
        },
        datasetSnapshot: run.datasetSnapshot,
        results: [{ caseId: 'q1', answerVerdict: 'correct' }],
      })
      .mockResolvedValueOnce({ status: 'RUNNING' })
      .mockResolvedValueOnce({ ...run, status: 'COMPLETED' });

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'incorrect', reason: 'no' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
      knowledgeFingerprintBefore: 'corpus-1',
      knowledgeFingerprintAfter: 'corpus-1',
    });

    const summary = prisma.aiEvalRun.update.mock.calls[0][0].data.summary;
    expect(summary.baselineIncomparableReason).toBe(
      'datasetContractVersion mismatch: legacy_v1 vs required_facts_v2; ' +
        'the fact contract changed and results are not comparable',
    );
    expect(summary).not.toHaveProperty('baselineAccuracy');
    expect(summary).not.toHaveProperty('delta');
    expect(summary).not.toHaveProperty('newFailures');
  });

  it('基线与本次判官输入/提示词配对不一致时拒绝相减并给可读原因', async () => {
    const { service, prisma } = makeService();
    const run = {
      ...makeExternalRun(),
      baselineRunId: 'run-base',
      judgeSpecVersion: 'v8',
    };
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(run)
      .mockResolvedValueOnce({
        summary: {
          metricFamily: 'answer_accuracy-v5',
          metricSpecVersion: '7',
          datasetContractVersion: 'legacy_v1',
          judgePromptVersion: 'correctness-v3',
          accuracy: 0.5,
        },
        datasetSnapshot: run.datasetSnapshot,
        results: [{ caseId: 'q1', answerVerdict: 'correct' }],
      })
      .mockResolvedValueOnce({ status: 'RUNNING' })
      .mockResolvedValueOnce({ ...run, status: 'COMPLETED' });

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'incorrect', reason: 'no' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
      knowledgeFingerprintBefore: 'corpus-1',
      knowledgeFingerprintAfter: 'corpus-1',
    });

    const summary = prisma.aiEvalRun.update.mock.calls[0][0].data.summary;
    expect(summary.baselineIncomparableReason).toBe(
      'judgePromptVersion mismatch: correctness-v4 vs correctness-v3; ' +
        'the judge prompt changed and results are not comparable',
    );
    expect(summary).not.toHaveProperty('baselineAccuracy');
    expect(summary).not.toHaveProperty('delta');
    expect(summary).not.toHaveProperty('newFailures');
  });

  it('EXTERNAL 不把内部 verdict3 基线算进同族 delta，并给出跨族原因', async () => {
    const { service, prisma } = makeService();
    const run = { ...makeExternalRun(), baselineRunId: 'run-internal' };
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(run)
      .mockResolvedValueOnce({
        // 内部 run 的 summary：同名 key 是任务通过率，不是答案准确率。
        summary: { metricFamily: 'verdict3', passRate: 0.8 },
        results: [{ caseId: 'q1', verdict: 'solved' }],
      })
      .mockResolvedValueOnce({ status: 'RUNNING' })
      .mockResolvedValueOnce({ ...run, status: 'COMPLETED' });

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'incorrect', reason: 'no' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
      knowledgeFingerprintBefore: 'corpus-1',
      knowledgeFingerprintAfter: 'corpus-1',
    });

    const summary = prisma.aiEvalRun.update.mock.calls[0][0].data.summary;
    expect(summary.metricFamily).toBe('answer_accuracy-v5');
    expect(summary.baselineIncomparableReason).toBe(
      'cross-family comparison: answer_accuracy-v5 vs verdict3',
    );
    expect(summary).not.toHaveProperty('baselineAccuracy');
    expect(summary).not.toHaveProperty('delta');
    expect(summary).not.toHaveProperty('newFailures');
    expect(summary).not.toHaveProperty('fixed');
  });

  it('旧指标族 v4 基线拒绝比较并给可读原因，旧运行本身仍可读', async () => {
    const { service, prisma } = makeService();
    const run = {
      ...makeExternalRun(),
      baselineRunId: 'run-v4',
      metricSpecVersion: '7',
    };
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(run)
      .mockResolvedValueOnce({
        summary: {
          metricFamily: 'answer_accuracy-v4',
          metricSpecVersion: '6',
          accuracy: 0.8,
        },
        results: [{ caseId: 'q1', answerVerdict: 'correct' }],
      })
      .mockResolvedValueOnce({ status: 'RUNNING' })
      .mockResolvedValueOnce({ ...run, status: 'COMPLETED' });

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'incorrect', reason: 'no' },
        { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
      knowledgeFingerprintBefore: 'corpus-1',
      knowledgeFingerprintAfter: 'corpus-1',
    });

    const summary = prisma.aiEvalRun.update.mock.calls[0][0].data.summary;
    expect(summary.baselineIncomparableReason).toBe(
      'cross-family comparison: answer_accuracy-v5 vs answer_accuracy-v4',
    );
    expect(summary).not.toHaveProperty('baselineAccuracy');
    expect(summary).not.toHaveProperty('delta');
    expect(summary).not.toHaveProperty('newFailures');
    // 来源摘要仍写清本次运行自己的族与版本，旧基线不被重算或改写。
    expect(summary.metricFamily).toBe('answer_accuracy-v5');
    expect(summary.metricSpecVersion).toBe('7');
    expect(prisma.aiEvalRun.update).toHaveBeenCalledTimes(1);
  });

  it('缺 metricFamily 的历史基线不与 v5 直接比较，给可读原因', async () => {
    const { service, prisma } = makeService();
    const run = { ...makeExternalRun(), baselineRunId: 'run-legacy' };
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(run)
      .mockResolvedValueOnce({
        summary: { accuracy: 0.5 },
        results: [{ caseId: 'q1', answerVerdict: 'correct' }],
      })
      .mockResolvedValueOnce({ status: 'RUNNING' })
      .mockResolvedValueOnce({ ...run, status: 'COMPLETED' });

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
      knowledgeFingerprintBefore: 'corpus-1',
      knowledgeFingerprintAfter: 'corpus-1',
    });

    const summary = prisma.aiEvalRun.update.mock.calls[0][0].data.summary;
    expect(summary.baselineIncomparableReason).toBe(
      'cross-family comparison: answer_accuracy-v5 vs unknown',
    );
    expect(summary).not.toHaveProperty('baselineAccuracy');
    expect(summary).not.toHaveProperty('delta');
  });

  it('指标规范版本 6（回滚口径）产出旧族 answer_accuracy-v4 摘要且分母不变', async () => {
    const { service } = makeService();
    const summary = await (service as any).buildExternalSummary(
      {
        id: 'run-ext-v4',
        baselineRunId: null,
        datasetSnapshot: { hash: 'fp1234', cases: [] },
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v7',
        metricSpecVersion: '6',
      },
      [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'incomplete', reason: 'partial' },
        { caseId: 'q3', answerVerdict: 'incorrect', reason: 'no' },
        { caseId: 'q4', answerVerdict: 'reference_gap', reason: 'gap' },
        { caseId: 'q5', answerVerdict: 'missing_reference', reason: 'none' },
      ],
    );
    expect(summary.metricFamily).toBe('answer_accuracy-v4');
    expect(summary.metricSpecVersion).toBe('6');
    expect(summary.accuracy).toBe(0.3333);
    expect(summary.answerCompleteness).toBe(0.5);
    expect(summary.referenceGapRate).toBe(0.25);
    expect(summary.missingReference).toBe(1);
  });

  it('回滚口径 run（spec 6 / v4）与 v5 基线互相拒绝比较并给可读原因', async () => {
    const { service, prisma } = makeService();
    const run = {
      ...makeExternalRun(),
      baselineRunId: 'run-v5',
      judgeSpecVersion: 'v7',
      metricSpecVersion: '6',
    };
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(run)
      .mockResolvedValueOnce({
        summary: {
          metricFamily: 'answer_accuracy-v5',
          metricSpecVersion: '7',
          accuracy: 0.8,
        },
        results: [{ caseId: 'q1', answerVerdict: 'correct' }],
      })
      .mockResolvedValueOnce({ status: 'RUNNING' })
      .mockResolvedValueOnce({ ...run, status: 'COMPLETED' });

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
      knowledgeFingerprintBefore: 'corpus-1',
      knowledgeFingerprintAfter: 'corpus-1',
    });

    const summary = prisma.aiEvalRun.update.mock.calls[0][0].data.summary;
    expect(summary.metricFamily).toBe('answer_accuracy-v4');
    expect(summary.metricSpecVersion).toBe('6');
    expect(summary.baselineIncomparableReason).toBe(
      'cross-family comparison: answer_accuracy-v4 vs answer_accuracy-v5',
    );
    expect(summary).not.toHaveProperty('baselineAccuracy');
    expect(summary).not.toHaveProperty('delta');
  });

  it('汇总按 judgeErrorKind 输出错误类型分布（降序、同数按类型名）', async () => {
    const { service } = makeService();

    const summary = await (service as any).buildExternalSummary(
      {
        id: 'run-ext-1',
        baselineRunId: null,
        datasetSnapshot: { hash: 'fp1234', cases: [] },
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v2',
        metricSpecVersion: '2',
      },
      [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        {
          caseId: 'q2',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'timeout',
          reason: 'judge timeout',
        },
        {
          caseId: 'q3',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'timeout',
          reason: 'judge timeout',
        },
        {
          caseId: 'q4',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'output_format',
          reason: 'bad json',
        },
        {
          caseId: 'q5',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'auth',
          reason: '401',
        },
        { caseId: 'q6', answerVerdict: 'incorrect', reason: 'no' },
      ],
    );

    expect(summary.judgeErrorKinds).toEqual([
      { kind: 'timeout', count: 2 },
      { kind: 'auth', count: 1 },
      { kind: 'output_format', count: 1 },
    ]);
    expect(summary.judgeErrorRate).toBe(0.6667);
  });

  it('不适用与 harness 类别不进判官失败率分子分母，也不出现在分类汇总', async () => {
    const { service } = makeService();

    const summary = await (service as any).buildExternalSummary(
      {
        id: 'run-ext-1',
        baselineRunId: null,
        datasetSnapshot: { hash: 'fp1234', cases: [] },
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v2',
        metricSpecVersion: '2',
      },
      [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        {
          caseId: 'q2',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'not_applicable',
          reason: 'not_applicable: no_golden_documents',
        },
        {
          caseId: 'q3',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'harness',
          reason: 'harness_skipped: quota',
        },
        {
          caseId: 'q4',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'timeout',
          reason: 'judge timeout',
        },
      ],
    );

    // 只有 q1（判定成功）与 q4（判官真实失败）进失败率口径：1/2。
    expect(summary.judgeErrorRate).toBe(0.5);
    expect(summary.judgeErrorKinds).toEqual([{ kind: 'timeout', count: 1 }]);
    // 但条目计数仍按 verdict 如实统计，不能把这三条从总数里抹掉。
    expect(summary.total).toBe(4);
    expect(summary.judgeError).toBe(3);
    expect(summary.accuracy).toBe(1);
  });

  it('外部汇总含已判条数与覆盖率（保留四位小数）', async () => {
    const { service } = makeService();

    const summary = await (service as any).buildExternalSummary(
      {
        id: 'run-ext-1',
        baselineRunId: null,
        datasetSnapshot: { hash: 'fp1234', cases: [] },
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v2',
        metricSpecVersion: '3',
      },
      [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'incorrect', reason: 'no' },
        {
          caseId: 'q3',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'harness',
          reason: 'harness_skipped: quota',
        },
      ],
    );

    // 分母是本次入库条数（含跳过）：2 / 3 = 0.6667。
    expect(summary.judgedCases).toBe(2);
    expect(summary.coverage).toBe(0.6667);
  });

  it('空运行覆盖率为 null，而不是 0', async () => {
    const { service } = makeService();

    const summary = await (service as any).buildExternalSummary(
      {
        id: 'run-ext-1',
        baselineRunId: null,
        datasetSnapshot: { hash: 'fp1234', cases: [] },
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v2',
        metricSpecVersion: '3',
      },
      [],
    );

    expect(summary.judgedCases).toBe(0);
    expect(summary.coverage).toBeNull();
  });

  it('全部判官尝试失败时 summary 标 judgeUnavailable，准确率为 null', async () => {
    const { service } = makeService();

    const summary = await (service as any).buildExternalSummary(
      {
        id: 'run-ext-1',
        baselineRunId: null,
        datasetSnapshot: { hash: 'fp1234', cases: [] },
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v2',
        metricSpecVersion: '3',
      },
      [
        {
          caseId: 'q1',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'output_format',
          reason: 'not json',
        },
        {
          caseId: 'q2',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'network',
          reason: 'ECONNREFUSED',
        },
      ],
    );

    expect(summary.judgeUnavailable).toBe(true);
    expect(summary.accuracy).toBeNull();
    expect(summary.judgedCases).toBe(0);
    // 整体不可用仍然计入判官失败率，不能被吞掉。
    expect(summary.judgeErrorRate).toBe(1);
  });

  it('逐条失败但仍有有效判分时 judgeUnavailable=false', async () => {
    const { service } = makeService();

    const summary = await (service as any).buildExternalSummary(
      {
        id: 'run-ext-1',
        baselineRunId: null,
        datasetSnapshot: { hash: 'fp1234', cases: [] },
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v2',
        metricSpecVersion: '3',
      },
      [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        {
          caseId: 'q2',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'output_format',
          reason: 'not json',
        },
      ],
    );

    expect(summary.judgeUnavailable).toBe(false);
    expect(summary.accuracy).toBe(1);
  });

  it('全部 not_applicable / harness 不算判官不可用', async () => {
    const { service } = makeService();

    const summary = await (service as any).buildExternalSummary(
      {
        id: 'run-ext-1',
        baselineRunId: null,
        datasetSnapshot: { hash: 'fp1234', cases: [] },
        codeVersion: 'sha-abc',
        gateMode: 'shadow',
        judgeSpecVersion: 'v2',
        metricSpecVersion: '3',
      },
      [
        {
          caseId: 'q1',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'not_applicable',
          reason: 'task only',
        },
        {
          caseId: 'q2',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'harness',
          reason: 'harness_skipped',
        },
      ],
    );

    // 这两类没有调用过判官，不能误报成「判官挂了」。
    expect(summary.judgeUnavailable).toBe(false);
    expect(summary.accuracy).toBeNull();
  });

  it('全部判官尝试失败时 run 收尾为 FAILED，结果行照常落库', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        {
          caseId: 'q1',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'output_format',
          reason: 'not json',
          grounding: 'kb',
        },
        {
          caseId: 'q2',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'output_format',
          reason: 'not json',
          grounding: 'kb',
        },
        {
          caseId: 'q3',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'network',
          reason: 'ECONNREFUSED',
          grounding: 'kb',
        },
      ],
    });

    expect(prisma.aiEvalResult.createMany.mock.calls[0][0].data).toHaveLength(
      3,
    );
    const update = prisma.aiEvalRun.update.mock.calls[0][0].data;
    expect(update.status).toBe('FAILED');
    expect(update.summary.judgeUnavailable).toBe(true);
    expect(update.summary.accuracy).toBeNull();
  });

  it('判官仍有有效判分时 run 收尾仍为 COMPLETED', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        {
          caseId: 'q1',
          answerVerdict: 'correct',
          reason: 'ok',
          grounding: 'kb',
        },
        {
          caseId: 'q2',
          answerVerdict: 'incorrect',
          reason: 'no',
          grounding: 'kb',
        },
        {
          caseId: 'q3',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'timeout',
          reason: 'judge timeout',
          grounding: 'kb',
        },
      ],
    });

    const update = prisma.aiEvalRun.update.mock.calls[0][0].data;
    expect(update.status).toBe('COMPLETED');
    expect(update.summary.judgeUnavailable).toBe(false);
  });

  it('judge_error 缺少错误类型时拒绝', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await expect(
      service.ingestExternalResults('run-ext-1', {
        cases: [
          { caseId: 'q1', answerVerdict: 'judge_error', reason: 'x' },
          { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
          { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('结果数量与快照不一致时拒绝', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await expect(
      service.ingestExternalResults('run-ext-1', {
        cases: [{ caseId: 'q1', answerVerdict: 'correct', reason: 'ok' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('已收尾的 run 不接受二次写入', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      ...makeExternalRun(),
      status: 'COMPLETED',
    });

    await expect(
      service.ingestExternalResults('run-ext-1', { cases: [] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('显式传 baselineRunId=null 表示不对比，不回退到已登记基线', async () => {
    const { service, prisma } = makeService();
    const run = makeExternalRun();
    prisma.aiEvalDataset.findUnique.mockResolvedValue(run.dataset);
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-new' });
    prisma.aiEvalRun.findFirst.mockResolvedValue({ id: 'run-base' });

    await service.createExternalRun({
      datasetFingerprint: 'fp1234',
      cases: snapshotCases(),
      codeVersion: 'sha-abc',
      gateMode: 'shadow',
      judgeSpecVersion: 'v2',
      metricSpecVersion: '2',
      datasetVersionId: 'dsv-1',
      variableMappingVersionId: 'mapv-1',
      baselineRunId: null,
    });

    expect(prisma.aiEvalRun.findFirst).not.toHaveBeenCalled();
    expect(
      prisma.aiEvalRun.create.mock.calls[0][0].data.baselineRunId,
    ).toBeNull();
  });

  it('收尾时不为 baselineRunId=null 的运行补拾基线', async () => {
    const { service, prisma } = makeService();
    const run = {
      ...makeExternalRun(),
      baselineRunId: null,
      status: 'RUNNING',
    };
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(run)
      .mockResolvedValueOnce({ status: 'RUNNING' })
      .mockResolvedValueOnce({ ...run, status: 'COMPLETED' });
    prisma.aiEvalRun.findFirst.mockResolvedValue({
      id: 'run-base',
      datasetSnapshot: { hash: 'fp1234', cases: [] },
    });

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
    });

    expect(prisma.aiEvalRun.findFirst).not.toHaveBeenCalled();
    const summary = prisma.aiEvalRun.update.mock.calls[0][0].data.summary;
    expect(summary.baselineRunId).toBeNull();
  });

  it('未显式指定 baselineRunId 时回退到同数据集的当前基线', async () => {
    const { service, prisma } = makeService();
    const run = makeExternalRun();
    prisma.aiEvalDataset.findUnique.mockResolvedValue(run.dataset);
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-new' });
    prisma.aiEvalRun.findFirst.mockResolvedValue({ id: 'run-base' });

    await service.createExternalRun({
      datasetFingerprint: 'fp1234',
      cases: snapshotCases(),
      codeVersion: 'sha-abc',
      gateMode: 'shadow',
      judgeSpecVersion: 'v2',
      metricSpecVersion: '2',
      datasetVersionId: 'dsv-1',
      variableMappingVersionId: 'mapv-1',
    });

    expect(prisma.aiEvalRun.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isBaseline: true, datasetId: 'ds-e2e' },
      }),
    );
    expect(prisma.aiEvalRun.create.mock.calls[0][0].data.baselineRunId).toBe(
      'run-base',
    );
  });
});

describe('AiEvalDatasetService promote baseline', () => {
  it('跨指标族运行拒绝登记基线并给可读原因', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({
        summary: {
          ...promotableRun().summary,
          metricFamily: 'verdict3',
        },
      }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /metricFamily verdict3 differs from current answer_accuracy-v6.*cross-family/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('显式契约豁免的运行拒绝登记基线', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({
        datasetSnapshot: {
          hash: 'fp1234',
          contractVersion: 'legacy_v1',
          contractStatus: 'exempt',
          requiredFactsContractExemption: {
            reason: '历史 e2e 数据集',
            approvedBy: 'porter',
            approvedAt: '2026-12-19T00:00:00.000Z',
          },
          cases: promotableCases(),
        },
      }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /contract is exempt.*cannot be promoted as baseline/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('与基线 requiredFacts 指纹不同时拒绝登记', async () => {
    const { service, prisma } = makeService();
    const run = promotableRun({
      datasetSnapshot: {
        hash: 'fp1234',
        cases: promotableCases().map((item) => ({
          ...item,
          requiredFacts: [
            {
              factId: 'f1',
              factText: '新口径',
              sourceRefs: [{ docKey: 'refund-policy' }],
            },
          ],
        })),
      },
    });
    prisma.aiEvalRun.findUnique.mockResolvedValue(run);
    prisma.aiEvalRun.findFirst.mockResolvedValue({
      id: 'run-old',
      summary: { metricFamily: 'answer_accuracy-v5' },
      datasetSnapshot: {
        hash: 'fp1234',
        cases: promotableCases().map((item) => ({
          ...item,
          requiredFacts: [
            {
              factId: 'f1',
              factText: '旧口径',
              sourceRefs: [{ docKey: 'refund-policy' }],
            },
          ],
        })),
      },
    });

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /requiredFacts fingerprint .* differs from baseline .*required facts changed/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('同指标族且 requiredFacts 指纹同源时允许登记基线', async () => {
    const { service, prisma } = makeService();
    const cases = promotableCases().map((item, index) => ({
      ...item,
      requiredFacts: [
        {
          factId: `f${index}`,
          factText: `事实 ${index}`,
          sourceRefs: [{ docKey: 'refund-policy' }],
        },
      ],
    }));
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ datasetSnapshot: { hash: 'fp1234', cases } }),
    );
    prisma.aiEvalRun.findFirst.mockResolvedValue({
      id: 'run-old',
      summary: { metricFamily: 'answer_accuracy-v5' },
      datasetSnapshot: { hash: 'fp1234', cases },
    });

    await service.promoteRun('run-ext-1');

    expect(prisma.aiEvalRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'run-ext-1' },
        data: { isBaseline: true },
      }),
    );
  });

  it('降级数据源产出的运行拒绝登记基线，并带上降级原因', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({
        summary: {
          ...promotableRun().summary,
          datasetDegraded: true,
          datasetDegradedReason: 'db unavailable',
        },
      }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /degraded dataset source.*db unavailable.*cannot promote/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('拒绝未完成的运行', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ status: 'RUNNING' }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /only COMPLETED/,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('内部运行拒绝登记基线，并说明只有 EXTERNAL 可以', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ mode: 'STORED' }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /only EXTERNAL/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('scope 为空时拒绝（缺范围不等于全量）', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ scope: null }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /scope is missing/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('知识快照不稳定时拒绝', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({
        knowledgeSnapshot: { stable: false, stableReason: 'server_changed' },
      }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /knowledge snapshot is not stable.*server_changed/i,
    );
  });

  it('总分不足 150 时拒绝登记基线', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({
        datasetSnapshot: {
          hash: 'fp1234',
          cases: Array.from({ length: 149 }, (_, i) => ({
            caseId: `q${i}`,
            kind: 'kb',
          })),
        },
      }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /at least 150/i,
    );
  });

  it('知识类用例单类不足 12 时拒绝登记基线', async () => {
    const { service, prisma } = makeService();
    const cases = Array.from({ length: 150 }, (_, i) => ({
      caseId: `q${i}`,
      // 139 条 kb + 11 条 knowledge：总够但 knowledge 这一类只有 11 条。
      kind: i < 139 ? 'kb' : 'knowledge',
    }));
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ datasetSnapshot: { hash: 'fp1234', cases } }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /kind "knowledge" has 11 cases.*at least 12 per knowledge kind/i,
    );
  });

  it('未知类别按知识类口径从严，不当作规则类放行', async () => {
    const { service, prisma } = makeService();
    const cases = Array.from({ length: 150 }, (_, i) => ({
      caseId: `q${i}`,
      kind: i < 147 ? 'kb' : 'mystery',
    }));
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ datasetSnapshot: { hash: 'fp1234', cases } }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /kind "mystery" has 3 cases.*at least 12 per knowledge kind/i,
    );
  });

  it('规则类用例只要求覆盖（每条至少 6 条），样本量按类型而非知识类门槛', async () => {
    const { service, prisma } = makeService();
    const cases = [
      ...Array.from({ length: 125 }, (_, i) => ({
        caseId: `kb${i}`,
        kind: 'kb',
      })),
      ...Array.from({ length: 7 }, (_, i) => ({
        caseId: `a${i}`,
        kind: 'action',
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        caseId: `b${i}`,
        kind: 'boundary',
      })),
      ...Array.from({ length: 12 }, (_, i) => ({
        caseId: `r${i}`,
        kind: 'read',
      })),
    ];
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ datasetSnapshot: { hash: 'fp1234', cases } }),
    );

    await service.promoteRun('run-ext-1');

    expect(prisma.aiEvalRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'run-ext-1' },
        data: { isBaseline: true },
      }),
    );
  });

  it('规则类用例少于 6 条时拒绝，并说明是覆盖下限而非统计量', async () => {
    const { service, prisma } = makeService();
    const cases = Array.from({ length: 150 }, (_, i) => ({
      caseId: `q${i}`,
      // 149 条 kb + 1 条 action：action 这类规则用例没有覆盖到。
      kind: i === 0 ? 'action' : 'kb',
    }));
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ datasetSnapshot: { hash: 'fp1234', cases } }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /kind "action" has 1 cases.*at least 6 per rule kind/i,
    );
  });

  it('快照 hash 与数据集当前基线不同源时拒绝', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(promotableRun());
    prisma.aiEvalRun.findFirst.mockResolvedValue({
      id: 'run-base',
      summary: { metricFamily: 'answer_accuracy-v5' },
      datasetSnapshot: { hash: 'fp-other', cases: [] },
    });

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /datasetSnapshot\.hash fp1234 differs from baseline fp-other/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('子集运行拒绝登记基线，并说明只能作为诊断', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ scope: 'subset' }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /Subset runs are diagnostic only.*full-scope/,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('判官失败率未低于阈值时拒绝，并列出错误类型', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({
        summary: {
          ...promotableRun().summary,
          judgeErrorRate: 0.05,
          judgeErrorKinds: [{ kind: 'timeout', count: 3 }],
        },
      }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(/timeout×3/);
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('版本或快照缺失时拒绝，并列出缺失字段', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({
        codeVersion: null,
        judgeSpecVersion: null,
        datasetSnapshot: null,
      }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /missing codeVersion, datasetSnapshot\.hash, judgeSpecVersion/,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('缺少数据集版本时拒绝登记基线', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ datasetVersionId: null }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /missing datasetVersionId/,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('缺少映射版本时拒绝登记基线', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ variableMappingVersionId: null }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /missing variableMappingVersionId/,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('历史运行（版本列为 null）只读可见但不可登记基线', async () => {
    const { service, prisma } = makeService();
    const historical = promotableRun({
      datasetVersionId: null,
      variableMappingVersionId: null,
    });
    prisma.aiEvalRun.findUnique.mockResolvedValue(historical);

    const run = await service.getRun('run-ext-1');
    expect(run.datasetVersionId).toBeNull();
    expect(run.variableMappingVersionId).toBeNull();
    expect(run.results).toEqual([]);

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /missing datasetVersionId, variableMappingVersionId/,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('v7 外部运行通过版本校验并可登记基线', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ metricSpecVersion: '7' }),
    );

    await service.promoteRun('run-ext-1');

    expect(prisma.aiEvalRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'run-ext-1' },
        data: { isBaseline: true },
      }),
    );
  });

  it('v6 / spec 8 / v9 且契约 v2 + 同源基线满足条件时允许登记', async () => {
    const { service, prisma } = makeService();
    const cases = v2PromotableCases();
    const run = promotableV6Run({}, cases);
    mockValidProvenance(prisma);
    prisma.aiEvalRun.findUnique.mockResolvedValue(run);
    prisma.aiEvalRun.findFirst.mockResolvedValue({
      id: 'run-old',
      judgeSpecVersion: 'v9',
      summary: {
        metricFamily: 'answer_accuracy-v6',
        datasetContractVersion: 'required_facts_v2',
        judgePromptVersion: 'correctness-v5',
      },
      datasetSnapshot: run.datasetSnapshot,
    });

    await service.promoteRun('run-ext-1');

    expect(prisma.aiEvalRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'run-ext-1' },
        data: { isBaseline: true },
      }),
    );
  });

  it('v6 运行使用 legacy_v1 数据集时拒绝登记', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableV6Run({}, promotableCases()),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /datasetContractVersion legacy_v1 is not required_facts_v2.*legacy datasets cannot be promoted as answer_accuracy-v6 baseline/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('与基线 datasetContractVersion 不同时拒绝登记', async () => {
    const { service, prisma } = makeService();
    const run = promotableV6Run();
    prisma.aiEvalRun.findUnique.mockResolvedValue(run);
    prisma.aiEvalRun.findFirst.mockResolvedValue({
      id: 'run-old',
      judgeSpecVersion: 'v9',
      summary: {
        metricFamily: 'answer_accuracy-v6',
        datasetContractVersion: 'legacy_v1',
        judgePromptVersion: 'correctness-v5',
      },
      datasetSnapshot: {
        hash: 'fp1234',
        cases: promotableCases(),
      },
    });

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /datasetContractVersion required_facts_v2 differs from baseline legacy_v1.*fact contract changed/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('v6 运行 requiredFacts 指纹与基线不同时拒绝登记', async () => {
    const { service, prisma } = makeService();
    const run = promotableV6Run({}, v2PromotableCases('新口径'));
    prisma.aiEvalRun.findUnique.mockResolvedValue(run);
    prisma.aiEvalRun.findFirst.mockResolvedValue({
      id: 'run-old',
      judgeSpecVersion: 'v9',
      summary: {
        metricFamily: 'answer_accuracy-v6',
        datasetContractVersion: 'required_facts_v2',
        judgePromptVersion: 'correctness-v5',
      },
      datasetSnapshot: {
        hash: 'fp1234',
        contractVersion: 'required_facts_v2',
        judgePromptVersion: 'correctness-v5',
        cases: v2PromotableCases('旧口径'),
      },
    });

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /requiredFacts fingerprint .* differs from baseline .*required facts changed/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('v6 运行的判官输入/提示词配对不一致时拒绝登记', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableV6Run({
        judgeSpecVersion: 'v8',
        summary: {
          ...promotableV6Run().summary,
          judgePromptVersion: 'correctness-v4',
        },
      }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /answer_accuracy-v6 baseline requires v9 paired with correctness-v5/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();

    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableV6Run({
        summary: {
          ...promotableV6Run().summary,
          judgePromptVersion: 'correctness-v4',
        },
      }),
    );
    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /judgePromptVersion correctness-v4 does not match correctness-v5.*pairing is inconsistent/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('v6 快照来源已过期（文档激活新版本）时拒绝登记并列出字段原因', async () => {
    const { service, prisma } = makeService();
    const run = promotableV6Run();
    mockValidProvenance(prisma, 2);
    prisma.aiEvalRun.findUnique.mockResolvedValue(run);

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /Dataset sources are stale or invalid.*stale_document_version.*refresh the dataset sources before promoting/s,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('回滚态 v4 / spec 6 运行通过版本校验并可读取', async () => {
    const { service, prisma } = makeService();
    const run = promotableRun({
      metricSpecVersion: '6',
      summary: {
        ...promotableRun().summary,
        metricFamily: 'answer_accuracy-v4',
      },
    });
    prisma.aiEvalRun.findUnique.mockResolvedValue(run);

    const readable = await service.getRun('run-ext-1');
    expect(readable.id).toBe('run-ext-1');
    expect(readable.metricSpecVersion).toBe('6');

    await service.promoteRun('run-ext-1');

    expect(prisma.aiEvalRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'run-ext-1' },
        data: { isBaseline: true },
      }),
    );
  });

  it('指标族与版本不成对（v4 + spec 7）拒绝登记并给可读原因', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({
        metricSpecVersion: '7',
        summary: {
          ...promotableRun().summary,
          metricFamily: 'answer_accuracy-v4',
        },
      }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /metricFamily answer_accuracy-v4 differs from current answer_accuracy-v5 for metricSpecVersion 7.*cross-family/i,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('旧版本 v5 运行拒绝登记，原因可读且结果保留', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ metricSpecVersion: '5' }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /metricSpecVersion 5 != current 8; results are not comparable/,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
    expect(prisma.aiEvalRun.updateMany).not.toHaveBeenCalled();
  });

  it('缺少 judgeAgreement 时拒绝，并提示如何测量', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({
        summary: {
          ...promotableRun().summary,
          judgeAgreement: undefined,
        },
      }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /no judgeAgreement.*EVAL_JUDGE_REPEATS/,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('judgeAgreement 低于 95% 时拒绝', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({
        summary: {
          ...promotableRun().summary,
          judgeAgreement: 0.9,
          judgeAgreementMeasured: 80,
        },
      }),
    );

    await expect(service.promoteRun('run-ext-1')).rejects.toThrow(
      /judgeAgreement 90\.00% is not at least 95\.00% \(measured on 80 cases\)/,
    );
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
  });

  it('judgeAgreement 达到 97% 时通过', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({
        summary: {
          ...promotableRun().summary,
          judgeAgreement: 0.97,
          judgeAgreementMeasured: 80,
        },
      }),
    );

    await service.promoteRun('run-ext-1');

    expect(prisma.aiEvalRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'run-ext-1' },
        data: { isBaseline: true },
      }),
    );
  });

  it('通过校验后在事务内清本数据集旧基线并登记新基线', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(promotableRun());

    await service.promoteRun('run-ext-1');

    expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock($1)::text',
      PROMOTE_BASELINE_LOCK_KEY,
    );
    const clear = prisma.aiEvalRun.updateMany.mock.calls.find(
      (call: any[]) => call[0]?.data?.isBaseline === false,
    );
    // 只清同一数据集的旧基线：A 登记后 B 的基线必须还在。
    expect(clear?.[0].where).toEqual({
      isBaseline: true,
      datasetId: 'ds-e2e',
      id: { not: 'run-ext-1' },
    });
    const promote = prisma.aiEvalRun.update.mock.calls.find(
      (call: any[]) => call[0]?.data?.isBaseline === true,
    );
    expect(promote?.[0].where).toEqual({ id: 'run-ext-1' });
  });

  it('promote 成功后写一条审计，记录旧基线到新基线', async () => {
    const { service, prisma, audit } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(promotableRun());
    prisma.aiEvalRun.findFirst.mockResolvedValue({
      id: 'run-old',
      summary: { metricFamily: 'answer_accuracy-v5' },
      datasetSnapshot: { hash: 'fp1234', cases: promotableCases() },
    });

    await service.promoteRun('run-ext-1', 'admin-1');

    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        module: 'ai-eval',
        action: 'promote',
        target: 'run-ext-1',
        from: 'run-old',
        to: 'run-ext-1',
        actorId: 'admin-1',
      }),
    );
  });

  it('已是基线时 promote 幂等：不再清旧基线、不写第二条审计', async () => {
    const { service, prisma, audit } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      promotableRun({ isBaseline: true }),
    );

    await service.promoteRun('run-ext-1', 'admin-1');

    expect(prisma.aiEvalRun.updateMany).not.toHaveBeenCalled();
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('审计写失败不阻塞 promote 结果', async () => {
    const { service, prisma, audit } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(promotableRun());
    audit.record.mockRejectedValue(new Error('audit down'));

    await expect(
      service.promoteRun('run-ext-1', 'admin-1'),
    ).resolves.toBeTruthy();
    expect(prisma.aiEvalRun.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isBaseline: true } }),
    );
  });

  it('外部运行收尾后生成发布版本清单', async () => {
    const { service, prisma, releaseManifest } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());

    await service.ingestExternalResults('run-ext-1', {
      cases: [
        { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
        { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
      ],
      knowledgeFingerprintBefore: 'corpus-1',
      knowledgeFingerprintAfter: 'corpus-1',
    });

    expect(releaseManifest.ensureFromRun).toHaveBeenCalledWith('run-ext-1');
  });

  it('清单生成失败不阻塞 ingestion', async () => {
    const { service, prisma, releaseManifest } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeExternalRun());
    releaseManifest.ensureFromRun.mockRejectedValue(new Error('db down'));

    await expect(
      service.ingestExternalResults('run-ext-1', {
        cases: [
          { caseId: 'q1', answerVerdict: 'correct', reason: 'ok' },
          { caseId: 'q2', answerVerdict: 'correct', reason: 'ok' },
          { caseId: 'q3', answerVerdict: 'correct', reason: 'ok' },
        ],
        knowledgeFingerprintBefore: 'corpus-1',
        knowledgeFingerprintAfter: 'corpus-1',
      }),
    ).resolves.toBeDefined();
  });
});
