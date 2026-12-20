jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Role, AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { createHash } from 'crypto';
import { JudgeFailureError } from './ai-eval-judge.service';
import { setAiConfigRuntime } from '@api/admin/ai-config/ai-config.runtime';
import {
  AiEvalDatasetService,
  CALIBRATION_FIRST_TURN,
  DEFAULT_EVAL_RUN_TOKEN_BUDGET,
  estimateEvalCaseTokens,
  snapshotHashOfCaseIds,
} from './ai-eval-dataset.service';
import { computeIndexVersion } from './release-version.util';
import {
  BUILTIN_JUDGE_INPUT_MAPPING_V6,
  BUILTIN_JUDGE_INPUT_MAPPING_V8,
} from '@api/admin/rag/variable-mapping.definitions';

/**
 * 评测执行链路单测：
 * - STORED 保持历史回答判定
 * - LIVE 调用真实客服 testChat，拿到实际回答后再 judge
 * - 单条 LIVE 失败不拖垮整次运行
 * - 基线对比产出 delta / newFailures / fixed
 */

function makeCase(id: string, question: string, answer: string) {
  return {
    id,
    datasetId: 'ds-1',
    question,
    answer,
    expect: { mustMention: ['关键信息'] },
    expected: null,
    tags: [],
    createdAt: new Date(),
  };
}

function makeRun(
  mode: 'STORED' | 'LIVE',
  cases: ReturnType<typeof makeCase>[],
  baselineRunId: string | null = null,
) {
  return {
    id: 'run-1',
    datasetId: 'ds-1',
    status: 'RUNNING',
    mode,
    baselineRunId,
    judgeSpecVersion: 'task-judge-v2',
    // run 行在启动时快照判官模型，成本按它取价。
    judgeModel: 'llama-3.3-70b-versatile',
    dataset: { cases },
  };
}

function verdictOf(verdict: string) {
  return {
    verdict,
    score: verdict === 'solved' ? 0.9 : verdict === 'partial' ? 0.5 : 0,
    reason: `judged:${verdict}`,
    judgeModel: 'llama-3.3-70b-versatile',
    judgeVendor: 'groq',
    vendorIndependent: true,
  };
}

function makeService(options: { rag?: any } = {}) {
  const prisma = {
    aiScore: { create: jest.fn().mockResolvedValue({ id: 'score-1' }) },
    aiEvalDataset: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    aiEvalRun: {
      create: jest.fn(),
      // 状态检查走 select.status；默认视为 RUNNING，具体用例可覆盖。
      findUnique: jest
        .fn()
        .mockImplementation((args: any) =>
          Promise.resolve(args?.select?.status ? { status: 'RUNNING' } : null),
        ),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    aiEvalCase: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      createMany: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    // 用例行级版本：编辑写入不可变快照，删除关闭生效区间。
    aiEvalCaseVersion: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      createMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    aiEvalResult: {
      create: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    aiEvalAnnotation: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    // 会话集口径校准：读会话上的运行/用例关联。
    conversation: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    aiEvalJudgeAttempt: {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    // 运行详情按本次 EvalScore 反查钉住的判官版本。
    evalScore: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    evalEvaluatorVersion: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    // 交互式事务：测试里直接以同一个 mock 作为 tx，断言与单写路径一致。
    $transaction: jest.fn(),
    // 用例编辑使用 advisory xact lock 串行化版本号分配。
    $queryRawUnsafe: jest
      .fn()
      .mockResolvedValue([{ pg_advisory_xact_lock: '' }]),
  };
  prisma.$transaction.mockImplementation((cb: (tx: any) => unknown) =>
    cb(prisma),
  );
  const judge = {
    judge: jest.fn(),
    spec: jest.fn().mockReturnValue({
      version: 'task-judge-v2',
      promptHash: 'f'.repeat(64),
      model: 'llama-3.3-70b-versatile',
      vendor: 'groq',
      sampleCount: 1,
    }),
  };
  const aiCustomer = { testChat: jest.fn() };
  const queue = { add: jest.fn().mockResolvedValue({ id: 'job-1' }) };
  const corpusFingerprint = {
    getCurrent: jest.fn().mockResolvedValue({
      fingerprint: 'corpus-test',
      docs: [],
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
  const audit = {
    record: jest.fn().mockResolvedValue(undefined),
    recordTx: jest.fn().mockResolvedValue({ id: 'audit-1' }),
  };
  const dispatch = { resolve: jest.fn().mockResolvedValue([]) };
  const assignments = { run: jest.fn() };
  const scores = {
    listForAgreement: jest.fn().mockResolvedValue([]),
    listByRun: jest.fn().mockResolvedValue([]),
    write: jest.fn(),
  };
  const datasetVersions = {
    publish: jest.fn().mockResolvedValue({ version: { id: 'dv-test' } }),
    readPinnedCases: jest.fn().mockResolvedValue([]),
  };
  const service = new AiEvalDatasetService(
    prisma as any,
    judge as any,
    aiCustomer as any,
    queue as any,
    corpusFingerprint as any,
    releaseManifest as any,
    audit as any,
    dispatch as any,
    assignments as any,
    scores as any,
    datasetVersions as any,
    options.rag as any,
  );
  return {
    service,
    prisma,
    datasetVersions,
    judge,
    aiCustomer,
    queue,
    corpusFingerprint,
    releaseManifest,
    audit,
    dispatch,
    assignments,
    scores,
  };
}

function summaryOf(prisma: ReturnType<typeof makeService>['prisma']) {
  // 终态更新改为条件 updateMany；兼容旧的 update 断言。
  const manyCalls = prisma.aiEvalRun.updateMany.mock.calls;
  const many = manyCalls[manyCalls.length - 1]?.[0]?.data?.summary;
  if (many) return many;
  const calls = prisma.aiEvalRun.update.mock.calls;
  const call = calls[calls.length - 1];
  return call?.[0]?.data?.summary;
}

describe('AiEvalDatasetService', () => {
  beforeEach(() => {
    process.env.AI_EVAL_LIVE_USER_ID = 'eval-test-user';
  });

  afterEach(() => {
    delete process.env.AI_EVAL_RUN_TOKEN_BUDGET;
    delete process.env.AI_PRICE_INPUT_PER_1M;
    delete process.env.AI_PRICE_OUTPUT_PER_1M;
  });

  it('STORED 保持历史回答判定，并记录 judge 元数据', async () => {
    const { service, prisma, judge, aiCustomer } = makeService();
    const cases = [makeCase('c1', '怎么退款', '历史回答：走退款流程')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await (service as any).executeRun('run-1');

    expect(aiCustomer.testChat).not.toHaveBeenCalled();
    expect(judge.judge).toHaveBeenCalledWith({
      question: '怎么退款',
      answer: '历史回答：走退款流程',
      expectTask: { mustMention: ['关键信息'] },
      pendingConfirm: null,
    });
    const result = prisma.aiEvalResult.create.mock.calls[0][0].data;
    expect(result).toMatchObject({
      verdict: 'solved',
      actualAnswer: null,
      judgeModel: 'llama-3.3-70b-versatile',
      judgeVendor: 'groq',
      vendorIndependent: true,
    });
    expect(summaryOf(prisma)).toMatchObject({
      mode: 'STORED',
      baselineRunId: null,
      total: 1,
      solved: 1,
      passRate: 1,
    });
  });

  it('内部执行在事务内留痕判官尝试，原始输出落库前脱敏', async () => {
    const { service, prisma, judge } = makeService();
    const cases = [makeCase('c1', '怎么退款', '历史回答')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    judge.judge.mockResolvedValue({
      ...verdictOf('solved'),
      rawOutput:
        '{"verdict":"solved","reason":"联系 13800000000 或 alice@example.com"}',
      rawTruncated: false,
    });

    await (service as any).executeRun('run-1');

    // 结果行与尝试行同一事务：要么一起可见，要么一起回滚。
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const attempts = prisma.aiEvalJudgeAttempt.createMany.mock.calls[0][0].data;
    expect(attempts).toEqual([
      {
        runId: 'run-1',
        caseId: 'c1',
        source: 'task',
        attemptIndex: 0,
        outcome: 'success',
        verdict: 'solved',
        score: 0.9,
        errorKind: null,
        rawOutput:
          '{"verdict":"solved","reason":"联系 138****0000 或 a***@example.com"}',
        rawTruncated: false,
        judgeVersion: 'task-judge-v2',
        judgeInputHash: null,
        missingFactIds: null,
        gapFactIds: null,
        omittedSupportingFactIds: null,
      },
    ]);
  });

  it('判官解析失败留痕原始输出，结果行仍按判官失败记账', async () => {
    const { service, prisma, judge } = makeService();
    const cases = [makeCase('c1', '怎么退款', '历史回答')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    judge.judge.mockRejectedValue(
      new JudgeFailureError(
        'output_format',
        'AI eval judge output is not valid JSON',
        '这不是 JSON 13800000000',
        true,
      ),
    );

    await (service as any).executeRun('run-1');

    const attempts = prisma.aiEvalJudgeAttempt.createMany.mock.calls[0][0].data;
    expect(attempts[0]).toMatchObject({
      caseId: 'c1',
      outcome: 'parse_failed',
      errorKind: 'output_format',
      verdict: null,
      score: null,
      rawOutput: '这不是 JSON 138****0000',
      rawTruncated: true,
    });
    const result = prisma.aiEvalResult.create.mock.calls[0][0].data;
    expect(result.judgeErrorKind).toBe('output_format');
  });

  it('判官调用失败留痕为调用失败，且没有原始输出', async () => {
    const { service, prisma, judge } = makeService();
    const cases = [makeCase('c1', '怎么退款', '历史回答')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    judge.judge.mockRejectedValue(new Error('Request timed out after 30s'));

    await (service as any).executeRun('run-1');

    const attempts = prisma.aiEvalJudgeAttempt.createMany.mock.calls[0][0].data;
    expect(attempts[0]).toMatchObject({
      caseId: 'c1',
      outcome: 'call_error',
      errorKind: 'timeout',
      rawOutput: null,
      rawTruncated: false,
    });
  });

  it('判官网络不可达时记为 judge_error(network)，不落 0 分', async () => {
    const { service, prisma, judge } = makeService();
    const cases = [makeCase('c1', '怎么退款', '历史回答')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    judge.judge.mockRejectedValue(
      new Error('connect ECONNREFUSED 127.0.0.1:443'),
    );

    await (service as any).executeRun('run-1');

    const attempts = prisma.aiEvalJudgeAttempt.createMany.mock.calls[0][0].data;
    expect(attempts[0]).toMatchObject({
      caseId: 'c1',
      outcome: 'call_error',
      errorKind: 'network',
    });
    const result = prisma.aiEvalResult.create.mock.calls[0][0].data;
    expect(result).toMatchObject({
      verdict: null,
      score: null,
      judgeErrorKind: 'network',
      reason: expect.stringContaining('judge_error'),
    });
  });

  it('尝试留痕写入失败只告警，判分与运行状态不变', async () => {
    const { service, prisma, judge } = makeService();
    const cases = [makeCase('c1', '怎么退款', '历史回答')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    judge.judge.mockResolvedValue({
      ...verdictOf('solved'),
      rawOutput: '{"verdict":"solved"}',
      rawTruncated: false,
    });
    prisma.aiEvalJudgeAttempt.createMany.mockRejectedValue(
      new Error('relation "ai_eval_judge_attempts" does not exist'),
    );

    await (service as any).executeRun('run-1');

    // 第一次事务整体回滚，回退为只写结果；结论与终态不受影响。
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    const createCalls = prisma.aiEvalResult.create.mock.calls;
    const result = createCalls[createCalls.length - 1][0].data;
    expect(result.verdict).toBe('solved');
    expect(summaryOf(prisma)).toMatchObject({
      mode: 'STORED',
      total: 1,
      solved: 1,
    });
  });

  it('LIVE 调用真实 AI 并以实际回答判分', async () => {
    const { service, prisma, judge, aiCustomer } = makeService();
    const cases = [makeCase('c1', '怎么退款', '旧的历史回答')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('LIVE', cases));
    aiCustomer.testChat.mockResolvedValue({
      agentOutput: '实时回答：请点申请退款',
      pendingConfirm: { action: 'claim_coupon' },
    });
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await (service as any).executeRun('run-1');

    expect(aiCustomer.testChat).toHaveBeenCalledWith(
      '怎么退款',
      expect.any(String),
      false,
      expect.stringContaining('eval-run-1-c1'),
      // 用量采集器与评测 trace 上下文随调用传入。
      {
        usageCollector: expect.objectContaining({ role: 'chat' }),
        trace: {
          conversationId: expect.stringContaining('eval-run-1-c1'),
          source: 'evaluation',
          metadata: { evalRunId: 'run-1', evalCaseId: 'c1' },
        },
      },
    );
    expect(judge.judge).toHaveBeenCalledWith({
      question: '怎么退款',
      answer: '实时回答：请点申请退款',
      expectTask: { mustMention: ['关键信息'] },
      pendingConfirm: { action: 'claim_coupon' },
    });
    const result = prisma.aiEvalResult.create.mock.calls[0][0].data;
    expect(result.actualAnswer).toBe('实时回答：请点申请退款');
    expect(result.traceId).toBeNull();
    expect(summaryOf(prisma)).toMatchObject({
      mode: 'LIVE',
      total: 1,
      solved: 1,
    });
  });

  it('LIVE 把 testChat 返回的 traceId 写进结果与 AiScore', async () => {
    const { service, prisma, judge, aiCustomer } = makeService();
    const cases = [makeCase('c1', '怎么退款', '旧的历史回答')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('LIVE', cases));
    aiCustomer.testChat.mockResolvedValue({
      agentOutput: '实时回答：请点申请退款',
      traceId: 'trace-eval-1',
    });
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await (service as any).executeRun('run-1');

    const result = prisma.aiEvalResult.create.mock.calls[0][0].data;
    expect(result.traceId).toBe('trace-eval-1');
    expect(prisma.aiScore.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ traceId: 'trace-eval-1' }),
    });
  });

  it('LIVE 把检索证据写入结果，只留 chunk 元数据不留正文', async () => {
    const { service, prisma, judge, aiCustomer } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('LIVE', [makeCase('c1', '怎么退款', '旧的历史回答')]),
    );
    aiCustomer.testChat.mockResolvedValue({
      agentOutput: '实时回答：请点申请退款',
      sources: [
        {
          chunkId: 'chk-1',
          documentId: 'doc-1',
          docId: 'doc-1',
          title: '退款政策',
          domain: 'refund',
          score: 0.81234,
          content: '正文预览不应落进证据',
        },
      ],
      retrievalMeta: { attempted: true, skipReason: null },
    });
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await (service as any).executeRun('run-1');

    const result = prisma.aiEvalResult.create.mock.calls[0][0].data;
    expect(result.retrievalEvidence).toEqual({
      attempted: true,
      skipReason: null,
      timedOut: false,
      hitCount: 1,
      chunks: [
        {
          chunkId: 'chk-1',
          documentId: 'doc-1',
          title: '退款政策',
          domain: 'refund',
          score: 0.8123,
        },
      ],
    });
    expect(JSON.stringify(result.retrievalEvidence)).not.toContain(
      '正文预览不应落进证据',
    );
  });

  it('LIVE 失败且 testChat 已落 trace 时结果仍回链 traceId', async () => {
    const { service, prisma, aiCustomer } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('LIVE', [makeCase('c1', '会失败的问题', '历史回答')]),
    );
    const err = new Error('provider down') as Error & { traceId?: string };
    err.traceId = 'trace-live-error-1';
    aiCustomer.testChat.mockRejectedValue(err);

    await (service as any).executeRun('run-1');

    const result = prisma.aiEvalResult.create.mock.calls[0][0].data;
    expect(result.verdict).toBeNull();
    expect(result.traceId).toBe('trace-live-error-1');
  });

  it('LIVE 单条执行失败单独记账，不污染回答准确性', async () => {
    const { service, prisma, judge, aiCustomer } = makeService();
    const cases = [
      makeCase('c1', '会失败的问题', '历史回答 1'),
      makeCase('c2', '会成功的问题', '历史回答 2'),
    ];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('LIVE', cases));
    aiCustomer.testChat
      .mockRejectedValueOnce(new Error('provider down'))
      .mockResolvedValueOnce({ agentOutput: '正常回答' });
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await (service as any).executeRun('run-1');

    // 执行失败的那条根本不进判官：没有回答可判。
    expect(judge.judge).toHaveBeenCalledTimes(1);
    const first = prisma.aiEvalResult.create.mock.calls[0][0].data;
    expect(first).toMatchObject({
      caseId: 'c1',
      verdict: null,
      score: null,
      actualAnswer: null,
    });
    expect(first.reason).toContain('execution_error');
    const second = prisma.aiEvalResult.create.mock.calls[1][0].data;
    expect(second).toMatchObject({ caseId: 'c2', verdict: 'solved' });
    const completed = prisma.aiEvalRun.updateMany.mock.calls
      .map(([arg]: any[]) => arg)
      .find((arg: any) => arg?.data?.status === 'COMPLETED');
    expect(completed).toBeTruthy();
    expect(completed.data.executionErrorKind).toBe('live_call');
    expect(summaryOf(prisma)).toMatchObject({
      mode: 'LIVE',
      total: 2,
      solved: 1,
      // 执行失败不进 unsolved：否则系统故障会被算成「回答错了」。
      unsolved: 0,
      executionError: 1,
    });
    expect(summaryOf(prisma).executionErrorKinds).toMatchObject({
      live_call: 1,
    });
    // 评测分是 0..1 连续分，与分诊的 0/1 判定不同量纲，必须显式标 graded。
    expect(prisma.aiScore.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        source: 'LLM',
        valueKind: 'graded',
      }),
    });
  });

  it('基线对比产出 baselinePassRate / delta / newFailures / fixed', async () => {
    const { service, prisma, judge } = makeService();
    const cases = [
      makeCase('c1', 'q1', 'a1'),
      makeCase('c2', 'q2', 'a2'),
      makeCase('c3', 'q3', 'a3'),
    ];
    // 第一次 findUnique 取本次 run，第二次取基线。
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(makeRun('STORED', cases, 'baseline-1'))
      .mockResolvedValueOnce({
        summary: { passRate: 0.667 },
        results: [
          { caseId: 'c1', verdict: 'solved' },
          { caseId: 'c2', verdict: 'solved' },
          { caseId: 'c3', verdict: 'unsolved' },
        ],
      });
    judge.judge
      .mockResolvedValueOnce(verdictOf('solved'))
      .mockResolvedValueOnce(verdictOf('unsolved'))
      .mockResolvedValueOnce(verdictOf('solved'));

    await (service as any).executeRun('run-1');

    expect(summaryOf(prisma)).toMatchObject({
      mode: 'STORED',
      baselineRunId: 'baseline-1',
      passRate: 0.667,
      baselinePassRate: 0.667,
      delta: 0,
      newFailures: 1, // c2: 基线通过 → 本次未通过
      fixed: 1, // c3: 基线未通过 → 本次通过
    });
  });

  it('内部 run 不把 EXTERNAL answer_accuracy 基线算进同族 delta', async () => {
    const { service, prisma, judge } = makeService();
    const cases = [makeCase('c1', 'q1', 'a1')];
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(makeRun('STORED', cases, 'baseline-ext'))
      .mockResolvedValueOnce({
        // 外部族的同名 key 是准确率，拿来当任务通过率基线会算出假的 delta。
        summary: { metricFamily: 'answer_accuracy-v4', accuracy: 0.9 },
        results: [{ caseId: 'c1', verdict: null }],
      });
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await (service as any).executeRun('run-1');

    const summary = summaryOf(prisma);
    expect(summary.metricFamily).toBe('verdict3');
    expect(summary.baselineRunId).toBe('baseline-ext');
    expect(summary).not.toHaveProperty('baselinePassRate');
    expect(summary).not.toHaveProperty('delta');
    expect(summary).not.toHaveProperty('newFailures');
    expect(summary).not.toHaveProperty('fixed');
  });

  it('startRun 显式传 baselineRunId=null 时不回退到已登记基线', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [makeCase('c1', 'q1', 'a1')],
    });
    // 已有一条 promoted 基线；RUNNING 检查要单独回答，否则 startRun 直接报「已有运行」。
    prisma.aiEvalRun.findFirst.mockImplementation(async (arg: any) =>
      arg?.where?.isBaseline ? { id: 'baseline-1' } : null,
    );
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-new' });

    await service.startRun('ds-1', 'admin-1', {
      mode: 'STORED',
      baselineRunId: null,
    });

    expect(prisma.aiEvalRun.findFirst).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isBaseline: true }),
      }),
    );
    expect(
      prisma.aiEvalRun.create.mock.calls[0][0].data.baselineRunId,
    ).toBeNull();
  });

  it('executeRun 不为 baselineRunId=null 的 run 补拾基线', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [makeCase('c1', 'q1', 'a1')]),
    );
    prisma.aiEvalRun.findFirst.mockResolvedValue({ id: 'baseline-1' });
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await service.executeRun('run-1');

    expect(prisma.aiEvalRun.findFirst).not.toHaveBeenCalled();
    expect(summaryOf(prisma).baselineRunId).toBeNull();
  });

  it('startRun 拒绝非本评测集或未完成的基线', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [makeCase('c1', 'q1', 'a1')],
    });
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'baseline-1',
      datasetId: 'ds-1',
      status: 'RUNNING',
    });

    await expect(
      service.startRun('ds-1', 'admin-1', {
        mode: 'LIVE',
        baselineRunId: 'baseline-1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiEvalRun.create).not.toHaveBeenCalled();
  });

  it('startRun 拒绝没有期望的用例', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [
        {
          ...makeCase('c1', 'q1', 'a1'),
          expect: {},
          expected: null,
        },
      ],
    });

    await expect(
      service.startRun('ds-1', 'admin-1', { mode: 'STORED' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiEvalRun.create).not.toHaveBeenCalled();
  });

  it('startRun 接受非空字符串 expected', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [
        {
          ...makeCase('c1', 'q1', 'a1'),
          expect: {},
          expected: 'must mention 7 days',
        },
      ],
    });
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-new' });
    prisma.aiEvalRun.findUnique.mockResolvedValue(null);

    const run = await service.startRun('ds-1', 'admin-1', { mode: 'STORED' });

    expect(run).toEqual({ id: 'run-new' });
    expect(prisma.aiEvalRun.create).toHaveBeenCalled();
  });

  it('startRun 拒绝同一评测集的并发运行', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [makeCase('c1', 'q1', 'a1')],
    });
    prisma.aiEvalRun.findFirst.mockResolvedValueOnce({ id: 'running-1' });

    await expect(
      service.startRun('ds-1', 'admin-1', { mode: 'STORED' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiEvalRun.create).not.toHaveBeenCalled();
  });

  it('startRun 并发撞上唯一约束时返回 409 并带出已有运行', async () => {
    const { service, prisma, queue } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [makeCase('c1', 'q1', 'a1')],
    });
    prisma.aiEvalRun.findFirst
      .mockResolvedValueOnce(null) // 预检查：读时还没有 RUNNING
      .mockResolvedValueOnce(null) // 基线回退：没有基线
      .mockResolvedValueOnce({ id: 'run-existing' }); // 冲突后查出已有运行
    prisma.aiEvalRun.create.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    );

    const err = await service
      .startRun('ds-1', 'admin-1', { mode: 'STORED' })
      .catch((e) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({ runId: 'run-existing' });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('startRun 用 run id 作为 jobId 入队，不再在请求线程执行', async () => {
    const { service, prisma, queue } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [makeCase('c1', 'q1', 'a1')],
    });
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-new' });

    const run = await service.startRun('ds-1', 'admin-1', { mode: 'STORED' });

    expect(run).toEqual({ id: 'run-new' });
    expect(queue.add).toHaveBeenCalledWith(
      'run-eval',
      { runId: 'run-new' },
      expect.objectContaining({ jobId: 'run-new', attempts: 1 }),
    );
  });

  it('startRun 未显式传基线时回退到当前 isBaseline 运行', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [makeCase('c1', 'q1', 'a1')],
    });
    prisma.aiEvalRun.findFirst
      .mockResolvedValueOnce(null) // 没有并发 RUNNING
      .mockResolvedValueOnce({ id: 'baseline-1' }); // 当前基线
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-new' });

    await service.startRun('ds-1', 'admin-1', { mode: 'STORED' });

    expect(prisma.aiEvalRun.create.mock.calls[0][0].data.baselineRunId).toBe(
      'baseline-1',
    );
  });

  it('入队失败时把 run 落 FAILED，避免永久 RUNNING', async () => {
    const { service, prisma, queue } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [makeCase('c1', 'q1', 'a1')],
    });
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-new' });
    queue.add.mockRejectedValueOnce(new Error('redis down'));

    await expect(
      service.startRun('ds-1', 'admin-1', { mode: 'STORED' }),
    ).rejects.toThrow('redis down');
    expect(prisma.aiEvalRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'run-new' },
        data: expect.objectContaining({
          status: 'FAILED',
          summary: expect.objectContaining({
            error: expect.stringContaining('enqueue failed'),
          }),
        }),
      }),
    );
  });

  it('cancelRun 只把 RUNNING 改成 CANCELLED 并写一条审计', async () => {
    const { service, prisma, audit } = makeService();
    prisma.aiEvalRun.updateMany.mockResolvedValueOnce({ count: 1 });
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-1',
      status: 'CANCELLED',
      summary: { cancelled: true },
      results: [],
    });

    const run = await service.cancelRun('run-1', 'admin-1');

    expect(prisma.aiEvalRun.updateMany).toHaveBeenCalledWith({
      where: { id: 'run-1', status: 'RUNNING' },
      data: expect.objectContaining({
        status: 'CANCELLED',
        summary: { cancelled: true },
      }),
    });
    expect(run).toMatchObject({ id: 'run-1', status: 'CANCELLED' });
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        module: 'ai-eval',
        action: 'cancel',
        target: 'run-1',
        from: 'RUNNING',
        to: 'CANCELLED',
        actorId: 'admin-1',
      }),
    );
  });

  it('cancelRun 遇到终态直接返回当前 run，不写第二条审计', async () => {
    const { service, prisma, audit } = makeService();
    prisma.aiEvalRun.updateMany.mockResolvedValueOnce({ count: 0 });
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-1',
      status: 'COMPLETED',
      summary: { passRate: 1 },
      results: [],
    });

    const run = await service.cancelRun('run-1', 'admin-1');

    expect(run).toMatchObject({ id: 'run-1', status: 'COMPLETED' });
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('cancelRun 对不存在的 run 抛 404', async () => {
    const { service, prisma, audit } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValueOnce(null);

    await expect(service.cancelRun('missing')).rejects.toThrow(
      'Eval run not found',
    );
    expect(prisma.aiEvalRun.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('executeRun 在第一条用例前发现 CANCELLED 即停止', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(makeRun('STORED', [makeCase('c1', 'q1', 'a1')]))
      .mockResolvedValueOnce({ status: 'CANCELLED' });

    await service.executeRun('run-1');

    expect(judge.judge).not.toHaveBeenCalled();
    expect(prisma.aiEvalResult.create).not.toHaveBeenCalled();
    expect(prisma.aiEvalRun.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'CANCELLED',
          summary: expect.objectContaining({ cancelled: true }),
        }),
      }),
    );
  });

  it('executeRun 在用例开始时写心跳，30 秒内只写一次', async () => {
    const { service, prisma, judge } = makeService();
    // findUnique 需要同时服务「整行加载」与「状态检查」两种调用。
    prisma.aiEvalRun.findUnique.mockImplementation((args: any) =>
      Promise.resolve(
        args?.select?.status
          ? { status: 'RUNNING' }
          : makeRun('STORED', [
              makeCase('c1', 'q1', 'a1'),
              makeCase('c2', 'q2', 'a2'),
            ]),
      ),
    );
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await service.executeRun('run-1');

    const beats = prisma.aiEvalRun.updateMany.mock.calls.filter(
      ([arg]) => arg?.data && 'heartbeatAt' in arg.data,
    );
    expect(beats).toHaveLength(1);
    expect(beats[0][0]).toMatchObject({
      where: { id: 'run-1', status: 'RUNNING' },
      data: { heartbeatAt: expect.any(Date) },
    });
  });

  it('executeRun 取消后停止写心跳', async () => {
    const { service, prisma, judge } = makeService();
    let status = 'RUNNING';
    prisma.aiEvalRun.findUnique.mockImplementation((args: any) =>
      Promise.resolve(
        args?.select?.status
          ? { status }
          : makeRun('STORED', [
              makeCase('c1', 'q1', 'a1'),
              makeCase('c2', 'q2', 'a2'),
            ]),
      ),
    );
    prisma.aiEvalRun.updateMany.mockImplementation((args: any) =>
      Promise.resolve(
        args?.data && 'heartbeatAt' in args.data
          ? { count: status === 'RUNNING' ? 1 : 0 }
          : { count: 1 },
      ),
    );
    judge.judge.mockImplementation(async () => {
      status = 'CANCELLED';
      return verdictOf('solved');
    });

    await service.executeRun('run-1');

    const beats = prisma.aiEvalRun.updateMany.mock.calls.filter(
      ([arg]) => arg?.data && 'heartbeatAt' in arg.data,
    );
    // 第一条用例前写一次；取消被读到后不再写。
    expect(beats).toHaveLength(1);
  });

  it('executeRun 记录执行者指纹，区分同机多后端', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockImplementation((args: any) =>
      Promise.resolve(
        args?.select?.status
          ? { status: 'RUNNING' }
          : makeRun('STORED', [makeCase('c1', 'q1', 'a1')]),
      ),
    );
    judge.judge.mockResolvedValue(verdictOf('solved'));
    process.env.EXECUTOR_ENV_SOURCE = 'host/apps-api/.env';

    try {
      await service.executeRun('run-1');
    } finally {
      delete process.env.EXECUTOR_ENV_SOURCE;
    }

    const call = prisma.aiEvalRun.update.mock.calls.find(
      ([arg]) => arg?.data && 'executor' in arg.data,
    );
    expect(call).toBeTruthy();
    expect(call![0].data.executor).toMatchObject({
      host: expect.any(String),
      pid: process.pid,
      container: expect.any(Boolean),
      envSource: 'host/apps-api/.env',
      codeVersion: expect.any(String),
    });
  });

  it('executeRun 在判分后发现 CANCELLED 时丢弃结果并停止', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(
        makeRun('STORED', [
          makeCase('c1', 'q1', 'a1'),
          makeCase('c2', 'q2', 'a2'),
        ]),
      )
      .mockResolvedValueOnce({ status: 'RUNNING' })
      .mockResolvedValueOnce({ status: 'CANCELLED' });
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await service.executeRun('run-1');

    expect(judge.judge).toHaveBeenCalledTimes(1);
    expect(prisma.aiEvalResult.create).not.toHaveBeenCalled();
    expect(prisma.aiEvalRun.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'CANCELLED',
          summary: expect.objectContaining({ cancelled: true }),
        }),
      }),
    );
    // 判分已经发生的 token 仍要记入取消快照。
    expect(summaryOf(prisma).usage).toMatchObject({
      estimatedTokens: estimateEvalCaseTokens('q1', 'a1').totalTokens,
      exceeded: false,
    });
  });

  it('超出 token 预算时停止后续用例并落 FAILED', async () => {
    process.env.AI_EVAL_RUN_TOKEN_BUDGET = '200';
    const { service, prisma, judge } = makeService();
    const cases = [makeCase('c1', 'q1', 'a1'), makeCase('c2', 'q2', 'a2')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    judge.judge.mockResolvedValue(verdictOf('solved'));

    const oneCase = estimateEvalCaseTokens('q1', 'a1').totalTokens;
    expect(oneCase).toBeLessThanOrEqual(200);
    expect(oneCase * 2).toBeGreaterThan(200);

    await service.executeRun('run-1');

    // 第一条正常判分，第二条在发调前被预算拦下。
    expect(judge.judge).toHaveBeenCalledTimes(1);
    expect(prisma.aiEvalResult.create).toHaveBeenCalledTimes(1);
    expect(prisma.aiEvalRun.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'run-1', status: 'RUNNING' },
        data: expect.objectContaining({
          status: 'FAILED',
          summary: expect.objectContaining({
            error: 'token budget exceeded',
            usage: {
              estimatedTokens: oneCase,
              budget: 200,
              budgetBasis: 'estimated-v1',
              exceeded: true,
              source: 'estimated',
              unavailableCalls: 0,
              byRole: {
                chat: {
                  role: 'chat',
                  calls: 0,
                  measuredCalls: 0,
                  unavailableCalls: 0,
                  promptTokens: 0,
                  completionTokens: 0,
                  totalTokens: 0,
                },
                judge: {
                  role: 'judge',
                  calls: 0,
                  measuredCalls: 0,
                  unavailableCalls: 0,
                  promptTokens: 0,
                  completionTokens: 0,
                  totalTokens: 0,
                },
              },
              estimatedCostUsd: 0,
              costConfigured: false,
            },
          }),
        }),
      }),
    );
  });

  it('预算内完成时把 usage 写入 COMPLETED summary', async () => {
    process.env.AI_EVAL_RUN_TOKEN_BUDGET = '10000';
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [makeCase('c1', 'q1', 'a1')]),
    );
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await service.executeRun('run-1');

    expect(summaryOf(prisma)).toMatchObject({
      mode: 'STORED',
      total: 1,
      solved: 1,
      usage: {
        estimatedTokens: estimateEvalCaseTokens('q1', 'a1').totalTokens,
        budget: 10000,
        exceeded: false,
        estimatedCostUsd: 0,
        costConfigured: false,
      },
    });
    expect(prisma.aiEvalRun.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED' }),
      }),
    );
  });

  it('配置价格时写入 estimatedCostUsd 与 costConfigured', async () => {
    process.env.AI_PRICE_INPUT_PER_1M = '1';
    process.env.AI_PRICE_OUTPUT_PER_1M = '2';
    const { service, prisma, judge } = makeService();
    const answer = 'a'.repeat(40);
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [makeCase('c1', 'q1', answer)]),
    );
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await service.executeRun('run-1');

    const estimate = estimateEvalCaseTokens('q1', answer);
    expect(estimate.completionTokens).toBeGreaterThan(0);
    const expectedCost = Number(
      (
        (estimate.promptTokens / 1_000_000) * 1 +
        (estimate.completionTokens / 1_000_000) * 2
      ).toFixed(6),
    );
    expect(summaryOf(prisma).usage).toMatchObject({
      estimatedTokens: estimate.totalTokens,
      budget: DEFAULT_EVAL_RUN_TOKEN_BUDGET,
      costConfigured: true,
      estimatedCostUsd: expectedCost,
    });
  });

  it('AI_EVAL_RUN_TOKEN_BUDGET <= 0 时关闭预算护栏', async () => {
    process.env.AI_EVAL_RUN_TOKEN_BUDGET = '0';
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [
        makeCase('c1', 'q1', 'a1'),
        makeCase('c2', 'q2', 'a2'),
      ]),
    );
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await service.executeRun('run-1');

    expect(judge.judge).toHaveBeenCalledTimes(2);
    expect(summaryOf(prisma)).toMatchObject({
      usage: { budget: 0, exceeded: false },
    });
  });

  it('预算超限与取消竞争时保持 CANCELLED', async () => {
    process.env.AI_EVAL_RUN_TOKEN_BUDGET = '200';
    const { service, prisma, judge } = makeService();
    const cases = [makeCase('c1', 'q1', 'a1'), makeCase('c2', 'q2', 'a2')];
    // 并发取消在 FAILED 条件更新之前落地：之后的状态检查一律读到 CANCELLED。
    let cancelled = false;
    prisma.aiEvalRun.findUnique.mockImplementation((args: any) =>
      Promise.resolve(
        args?.select?.status
          ? { status: cancelled ? 'CANCELLED' : 'RUNNING' }
          : makeRun('STORED', cases),
      ),
    );
    prisma.aiEvalRun.updateMany.mockImplementation((args: any) => {
      // 心跳写入先于终态更新；按 payload 区分，避免依赖调用顺序。
      if (args?.data && 'heartbeatAt' in args.data) {
        return Promise.resolve({ count: 1 });
      }
      // FAILED 条件更新输给并发取消
      if (args?.data?.status === 'FAILED') {
        cancelled = true;
        return Promise.resolve({ count: 0 });
      }
      return Promise.resolve({ count: 1 });
    });
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await service.executeRun('run-1');

    expect(prisma.aiEvalRun.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'CANCELLED',
          summary: expect.objectContaining({ cancelled: true }),
        }),
      }),
    );
  });

  describe('用例行级版本化', () => {
    /** updateCase 先按 schema 读取数据集，再回读详情；两个 select 形状不同。 */
    function wireCaseDataset(prisma: any, overrides: Record<string, any> = {}) {
      prisma.aiEvalDataset.findUnique.mockImplementation((args: any) =>
        Promise.resolve(
          args?.select
            ? { id: 'ds-1', name: 'qa', inputSchema: null }
            : {
                id: 'ds-1',
                cases: [],
                runs: [],
                _count: { cases: 1, runs: 0 },
              },
        ),
      );
      prisma.aiEvalCase.findUnique.mockResolvedValue({
        id: 'case-1',
        datasetId: 'ds-1',
        question: '怎么退款',
        answer: '旧答案',
        expect: {
          mustMention: ['旧要点'],
          confirmAction: 'refund.create',
          forbidExecution: true,
          intent: 'refund',
        },
        expected: null,
        expectedAnswer: null,
        metadata: null,
        tags: [],
        version: 2,
        ...overrides,
      });
    }

    it('编辑生成新版本并关闭旧版本区间', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma);

      await service.updateCase('ds-1', 'case-1', {
        expected: '必须提到 7 天退款',
      });

      expect(prisma.aiEvalCaseVersion.updateMany).toHaveBeenCalledWith({
        where: { caseId: 'case-1', validTo: null },
        data: { validTo: expect.any(Date) },
      });
      expect(prisma.aiEvalCaseVersion.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          caseId: 'case-1',
          version: 3,
          expected: '必须提到 7 天退款',
          question: '怎么退款',
        }),
      });
      expect(prisma.aiEvalCase.update).toHaveBeenCalledWith({
        where: { id: 'case-1' },
        data: expect.objectContaining({
          expected: '必须提到 7 天退款',
          version: 3,
        }),
      });
    });

    it('编辑对 expect 做字段级合并，保留动作与意图条件', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma);

      await service.updateCase('ds-1', 'case-1', {
        expect: { mustMention: ['新要点'] },
      });

      expect(prisma.aiEvalCaseVersion.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          expect: {
            mustMention: ['新要点'],
            confirmAction: 'refund.create',
            forbidExecution: true,
            intent: 'refund',
          },
        }),
      });
    });

    it('未传 expect 时沿用当前判分条件', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma);

      await service.updateCase('ds-1', 'case-1', { answer: '新答案' });

      const data = prisma.aiEvalCase.update.mock.calls[0][0].data;
      expect(data.expect).toEqual({
        mustMention: ['旧要点'],
        confirmAction: 'refund.create',
        forbidExecution: true,
        intent: 'refund',
      });
    });

    it('expectedCaseVersion 与当前版本一致时产生新版本', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma);

      await service.updateCase('ds-1', 'case-1', {
        expectedCaseVersion: 2,
        answer: '新答案',
      });

      expect(prisma.aiEvalCase.update).toHaveBeenCalledWith({
        where: { id: 'case-1' },
        data: expect.objectContaining({ version: 3 }),
      });
    });

    it('expectedCaseVersion 不一致时返回 409 且不写库', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma);

      await expect(
        service.updateCase('ds-1', 'case-1', {
          expectedCaseVersion: 1,
          answer: '新答案',
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.aiEvalCaseVersion.create).not.toHaveBeenCalled();
      expect(prisma.aiEvalCase.update).not.toHaveBeenCalled();
    });

    it('改题干与同数据集已有用例重复时返回 409 且不产生新版本', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma);
      prisma.aiEvalCase.findMany.mockResolvedValueOnce([
        { question: '  怎么退款？ ' },
      ]);

      await expect(
        service.updateCase('ds-1', 'case-1', { question: '怎么退款？' }),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.aiEvalCase.findMany).toHaveBeenCalledWith({
        where: { datasetId: 'ds-1', isDeleted: false, id: { not: 'case-1' } },
        select: { question: true },
      });
      expect(prisma.aiEvalCaseVersion.create).not.toHaveBeenCalled();
      expect(prisma.aiEvalCase.update).not.toHaveBeenCalled();
    });

    it('改题干未重复时正常产生新版本', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma);
      prisma.aiEvalCase.findMany.mockResolvedValueOnce([
        { question: '怎么换货' },
      ]);

      await service.updateCase('ds-1', 'case-1', { question: '怎么退款？' });

      expect(prisma.aiEvalCaseVersion.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          version: 3,
          question: '怎么退款？',
        }),
      });
    });

    it('用例编辑在事务内写审计；审计失败则整体失败', async () => {
      const { service, prisma, audit } = makeService();
      wireCaseDataset(prisma);

      await service.updateCase('ds-1', 'case-1', {
        expectedCaseVersion: 2,
        answer: '新答案',
        reason: '口径修正',
      });

      expect(audit.recordTx).toHaveBeenCalledWith(
        prisma,
        expect.objectContaining({
          module: 'ai-eval',
          action: 'dataset-update',
          target: 'case-1',
          from: 2,
          to: 3,
          reason: '口径修正',
        }),
      );

      audit.recordTx.mockRejectedValueOnce(new Error('audit down'));
      await expect(
        service.updateCase('ds-1', 'case-1', { answer: '再改一次' }),
      ).rejects.toThrow('audit down');
    });

    it('未携带 expectedCaseVersion 时保持旧行为', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma);

      await service.updateCase('ds-1', 'case-1', { answer: '新答案' });

      const data = prisma.aiEvalCase.update.mock.calls[0][0].data;
      expect(data.version).toBe(3);
    });

    it('软删用例：不物理删除，后续读取走 isDeleted 过滤', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma);

      await service.deleteCase('ds-1', 'case-1');

      expect(prisma.aiEvalCase.delete).not.toHaveBeenCalled();
      expect(prisma.aiEvalCase.update).toHaveBeenCalledWith({
        where: { id: 'case-1' },
        data: {
          isDeleted: true,
          deletedAt: expect.any(Date),
          validTo: expect.any(Date),
        },
      });
      expect(prisma.aiEvalCaseVersion.updateMany).toHaveBeenCalledWith({
        where: { caseId: 'case-1', validTo: null },
        data: { validTo: expect.any(Date) },
      });
    });

    it('已软删用例重复删除是幂等的，不再写库', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma, { isDeleted: true });

      await service.deleteCase('ds-1', 'case-1');

      expect(prisma.aiEvalCase.update).not.toHaveBeenCalled();
    });

    it('恢复软删用例：重开最近版本区间', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma, { isDeleted: true, deletedAt: new Date() });
      prisma.aiEvalCaseVersion.findFirst.mockResolvedValue({ id: 'v-2' });

      await service.restoreCase('ds-1', 'case-1');

      expect(prisma.aiEvalCase.update).toHaveBeenCalledWith({
        where: { id: 'case-1' },
        data: {
          isDeleted: false,
          deletedAt: null,
          validFrom: expect.any(Date),
          validTo: null,
        },
      });
      expect(prisma.aiEvalCaseVersion.update).toHaveBeenCalledWith({
        where: { id: 'v-2' },
        data: { validTo: null },
      });
    });

    it('版本历史按版本倒序分页返回不可变快照', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalCase.findUnique.mockResolvedValue({
        id: 'case-1',
        datasetId: 'ds-1',
        version: 2,
        isDeleted: false,
      });
      const rows = [
        { caseId: 'case-1', version: 2 },
        { caseId: 'case-1', version: 1 },
      ];
      prisma.aiEvalCaseVersion.findMany.mockResolvedValue(rows);
      prisma.aiEvalCaseVersion.count.mockResolvedValue(2);

      await expect(
        service.listCaseVersions('ds-1', 'case-1', { page: 1, pageSize: 10 }),
      ).resolves.toEqual({
        caseId: 'case-1',
        currentVersion: 2,
        isDeleted: false,
        versions: rows,
        total: 2,
        page: 1,
        pageSize: 10,
      });
      expect(prisma.aiEvalCaseVersion.findMany).toHaveBeenCalledWith({
        where: { caseId: 'case-1' },
        orderBy: { version: 'desc' },
        skip: 0,
        take: 10,
      });
    });

    it('updateCase 编辑 requiredFacts 产生新版本且旧版本行不被改写', async () => {
      const { service, prisma } = makeService();
      wireCaseDataset(prisma, {
        requiredFacts: [
          { factId: 'f1', factText: '旧事实', sourceRefs: [{ docKey: 'k1' }] },
        ],
      });
      const nextFacts = [
        { factId: 'f1', factText: '新事实', sourceRefs: [{ docKey: 'k2' }] },
      ];

      await service.updateCase('ds-1', 'case-1', {
        expectedAnswer: '新预期',
        requiredFacts: nextFacts,
      });

      expect(prisma.aiEvalCaseVersion.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          caseId: 'case-1',
          version: 3,
          expectedAnswer: '新预期',
          requiredFacts: nextFacts,
        }),
      });
      expect(prisma.aiEvalCase.update).toHaveBeenCalledWith({
        where: { id: 'case-1' },
        data: expect.objectContaining({
          expectedAnswer: '新预期',
          requiredFacts: nextFacts,
          version: 3,
        }),
      });
      // 旧版本仅关闭有效区间，不更新内容字段。
      expect(prisma.aiEvalCaseVersion.updateMany).toHaveBeenCalledWith({
        where: { caseId: 'case-1', validTo: null },
        data: { validTo: expect.any(Date) },
      });
    });
  });

  describe('数据集 schema 与期望答案', () => {
    it('创建数据集缺省写入内置 schema', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.create.mockResolvedValue({ id: 'ds-1' });

      await service.createDataset({ name: 'qa', createdBy: 'admin-1' });

      const data = prisma.aiEvalDataset.create.mock.calls[0][0].data;
      expect(data.inputSchema.fields.question).toEqual({
        type: 'string',
        required: true,
        maxLength: 2000,
      });
      expect(data.expectedOutputSchema.fields).toHaveProperty('citedDocIds');
    });

    it('创建数据集拒绝非法 schema 且不写库', async () => {
      const { service, prisma } = makeService();

      await expect(
        service.createDataset({
          name: 'qa',
          inputSchema: { fields: { question: { type: 'date' } } },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.aiEvalDataset.create).not.toHaveBeenCalled();
    });

    it('更新 schema 只写提交的字段', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'qa',
      });
      prisma.aiEvalDataset.update.mockResolvedValue({ id: 'ds-1' });

      await service.updateDataset('ds-1', {
        inputSchema: {
          fields: { question: { type: 'string', required: true } },
        },
      });

      const data = prisma.aiEvalDataset.update.mock.calls[0][0].data;
      expect(data.inputSchema).toEqual({
        fields: { question: { type: 'string', required: true } },
      });
      expect(data).not.toHaveProperty('expectedOutputSchema');
    });

    it('更新 e2e 数据集被拒绝', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'e2e-1',
        name: 'e2e:abc',
      });

      await expect(
        service.updateDataset('e2e-1', { description: 'x' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.aiEvalDataset.update).not.toHaveBeenCalled();
    });

    it('addCases 按数据集 schema 整批拒绝并在写入前返回', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'qa',
        inputSchema: {
          fields: {
            question: { type: 'string', required: true },
            answer: { type: 'string', required: true },
          },
        },
      });

      await expect(
        service.addCases('ds-1', {
          cases: [
            { question: 'q1', answer: 'a1' },
            { question: 'q2', answer: '' },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.aiEvalCase.createMany).not.toHaveBeenCalled();
    });

    it('addCases 写入 expectedAnswer 并补 v1 历史行', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'qa',
        inputSchema: null,
      });
      prisma.aiEvalCase.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: 'case-1',
            question: '怎么退款',
            answer: '订单页申请',
            expect: {},
            tags: [],
            expected: null,
            expectedAnswer: '7 天无理由退款',
            metadata: null,
            version: 1,
            createdAt: new Date('2026-12-12T00:00:00Z'),
          },
        ]);
      prisma.aiEvalDataset.findUnique
        .mockResolvedValueOnce({ id: 'ds-1', name: 'qa', inputSchema: null })
        // getDataset 的 include 读取
        .mockResolvedValueOnce({
          id: 'ds-1',
          cases: [],
          runs: [],
          _count: { cases: 1, runs: 0 },
        });

      const result = await service.addCases('ds-1', {
        cases: [
          {
            question: '怎么退款',
            answer: '订单页申请',
            expectedAnswer: '7 天无理由退款',
          },
        ],
      });

      expect(prisma.aiEvalCase.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            expectedAnswer: '7 天无理由退款',
          }),
        ],
      });
      expect(prisma.aiEvalCaseVersion.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            caseId: 'case-1',
            version: 1,
            expectedAnswer: '7 天无理由退款',
          }),
        ],
      });
      expect(result.createdCases).toEqual([
        { id: 'case-1', question: '怎么退款' },
      ]);
    });

    it('addCases 写入 requiredFacts 并校验 factId 唯一与 sourceRefs 非空', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'qa',
        inputSchema: null,
      });
      const facts = [
        {
          factId: 'f1',
          factText: '7 天无理由退款',
          sourceRefs: [{ docKey: 'refund-policy', sectionPath: '退货' }],
        },
      ];
      prisma.aiEvalCase.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: 'case-1',
            question: '怎么退款',
            answer: '订单页申请',
            expect: {},
            tags: [],
            expected: null,
            expectedAnswer: '7 天无理由退款',
            requiredFacts: facts,
            metadata: null,
            version: 1,
            createdAt: new Date('2026-12-12T00:00:00Z'),
          },
        ]);
      prisma.aiEvalDataset.findUnique
        .mockResolvedValueOnce({ id: 'ds-1', name: 'qa', inputSchema: null })
        .mockResolvedValueOnce({
          id: 'ds-1',
          cases: [],
          runs: [],
          _count: { cases: 1, runs: 0 },
        });

      await service.addCases('ds-1', {
        cases: [
          {
            question: '怎么退款',
            answer: '订单页申请',
            expectedAnswer: '7 天无理由退款',
            requiredFacts: facts,
          },
        ],
      });

      expect(prisma.aiEvalCase.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({ requiredFacts: facts })],
      });
      expect(prisma.aiEvalCaseVersion.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({ version: 1, requiredFacts: facts })],
      });

      const { service: service2, prisma: prisma2 } = makeService();
      prisma2.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'qa',
        inputSchema: null,
      });
      await expect(
        service2.addCases('ds-1', {
          cases: [
            {
              question: '重复 factId',
              answer: '旧答案',
              requiredFacts: [
                { factId: 'dup', factText: 'a', sourceRefs: [{ docKey: 'k' }] },
                { factId: 'dup', factText: 'b', sourceRefs: [{ docKey: 'k' }] },
              ],
            },
          ],
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          issues: expect.arrayContaining([
            expect.objectContaining({
              path: 'requiredFacts[1].factId',
              code: 'duplicate',
            }),
          ]),
        }),
      });
      expect(prisma2.aiEvalCase.createMany).not.toHaveBeenCalled();

      const { service: service3, prisma: prisma3 } = makeService();
      prisma3.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'qa',
        inputSchema: null,
      });
      await expect(
        service3.addCases('ds-1', {
          cases: [
            {
              question: '缺 sourceRefs',
              answer: '旧答案',
              requiredFacts: [
                { factId: 'f1', factText: '文本', sourceRefs: [] },
              ],
            },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma3.aiEvalCase.createMany).not.toHaveBeenCalled();
    });
  });

  describe('幂等导入', () => {
    const goldenSchema = {
      fields: {
        question: { type: 'string', required: true },
        answer: { type: 'string' },
        expectedAnswer: { type: 'string', maxLength: 4000 },
      },
    };

    function wireImport(
      prisma: any,
      options: { existing?: any; name?: string } = {},
    ) {
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: options.name ?? 'golden',
        inputSchema: goldenSchema,
      });
      prisma.aiEvalCase.findUnique.mockResolvedValue(options.existing ?? null);
      prisma.aiEvalCase.create.mockImplementation(({ data }: any) =>
        Promise.resolve({
          id: 'case-new',
          version: 1,
          createdAt: new Date('2026-12-12T00:00:00Z'),
          ...data,
        }),
      );
    }

    const existingGolden = {
      id: 'case-1',
      datasetId: 'ds-1',
      isDeleted: false,
      version: 1,
      question: '怎么退款',
      answer: '',
      expect: {},
      expected: ['refund-policy'],
      expectedAnswer: '7 天无理由退款',
      metadata: null,
      tags: [],
    };

    it('首导新建用例并写 v1 历史行', async () => {
      const { service, prisma } = makeService();
      wireImport(prisma);

      const result = await service.importCases('ds-1', {
        cases: [
          {
            externalKey: 'knowledge:r01',
            question: '怎么退款',
            expected: ['refund-policy'],
            expectedAnswer: '7 天无理由退款',
          },
        ],
      });

      expect(result).toMatchObject({
        total: 1,
        created: 1,
        updated: 0,
        skipped: [],
        failed: [],
      });
      expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(
        expect.any(String),
        'eval-import:ds-1',
      );
      expect(prisma.aiEvalCase.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          datasetId: 'ds-1',
          externalKey: 'knowledge:r01',
          expectedAnswer: '7 天无理由退款',
          source: 'import',
        }),
      });
      expect(prisma.aiEvalCaseVersion.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          caseId: 'case-new',
          version: 1,
          expectedAnswer: '7 天无理由退款',
        }),
      });
    });

    it('导入写入 requiredFacts，旧用例未传时保留已有 requiredFacts', async () => {
      const { service, prisma } = makeService();
      const facts = [
        {
          factId: 'f1',
          factText: '7 天无理由退款',
          sourceRefs: [{ docKey: 'refund-policy' }],
        },
      ];
      wireImport(prisma);

      await service.importCases('ds-1', {
        cases: [
          {
            externalKey: 'knowledge:r01',
            question: '怎么退款',
            expected: ['refund-policy'],
            expectedAnswer: '7 天无理由退款',
            requiredFacts: facts,
          },
        ],
      });

      expect(prisma.aiEvalCase.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ requiredFacts: facts }),
      });
      expect(prisma.aiEvalCaseVersion.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ requiredFacts: facts }),
      });

      const { service: service2, prisma: prisma2 } = makeService();
      wireImport(prisma2, {
        existing: { ...existingGolden, requiredFacts: facts },
      });
      await service2.importCases('ds-1', {
        cases: [
          {
            externalKey: 'knowledge:r01',
            question: '怎么退款',
            expected: ['refund-policy'],
            expectedAnswer: '7 天无理由退款',
          },
        ],
      });
      // 内容未变：跳过且不改写。
      expect(prisma2.aiEvalCase.update).not.toHaveBeenCalled();
    });

    it('重导内容不变时跳过，不写库', async () => {
      const { service, prisma } = makeService();
      wireImport(prisma, { existing: existingGolden });

      const result = await service.importCases('ds-1', {
        cases: [
          {
            externalKey: 'knowledge:r01',
            question: '怎么退款',
            expected: ['refund-policy'],
            expectedAnswer: '7 天无理由退款',
          },
        ],
      });

      expect(result).toMatchObject({ created: 0, updated: 0 });
      expect(result.skipped).toEqual([
        { externalKey: 'knowledge:r01', reason: 'UNCHANGED' },
      ]);
      expect(prisma.aiEvalCase.update).not.toHaveBeenCalled();
      expect(prisma.aiEvalCaseVersion.create).not.toHaveBeenCalled();
    });

    it('内容变化时生成新版本而非覆盖', async () => {
      const { service, prisma } = makeService();
      wireImport(prisma, { existing: existingGolden });

      const result = await service.importCases('ds-1', {
        cases: [
          {
            externalKey: 'knowledge:r01',
            question: '怎么退款',
            expected: ['refund-policy'],
            expectedAnswer: '30 天无理由退款',
          },
        ],
      });

      expect(result).toMatchObject({ created: 0, updated: 1 });
      expect(prisma.aiEvalCaseVersion.updateMany).toHaveBeenCalledWith({
        where: { caseId: 'case-1', validTo: null },
        data: { validTo: expect.any(Date) },
      });
      expect(prisma.aiEvalCaseVersion.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          caseId: 'case-1',
          version: 2,
          expectedAnswer: '30 天无理由退款',
        }),
      });
      expect(prisma.aiEvalCase.update).toHaveBeenCalledWith({
        where: { id: 'case-1' },
        data: expect.objectContaining({
          version: 2,
          expectedAnswer: '30 天无理由退款',
        }),
      });
    });

    it('软删行不会被导入覆盖，标记 DELETED', async () => {
      const { service, prisma } = makeService();
      wireImport(prisma, {
        existing: { ...existingGolden, isDeleted: true },
      });

      const result = await service.importCases('ds-1', {
        cases: [{ externalKey: 'knowledge:r01', question: '怎么退款' }],
      });

      expect(result.skipped).toEqual([
        { externalKey: 'knowledge:r01', reason: 'DELETED' },
      ]);
      expect(prisma.aiEvalCase.update).not.toHaveBeenCalled();
    });

    it('单条非法只记失败，其余照常导入', async () => {
      const { service, prisma } = makeService();
      wireImport(prisma);

      const result = await service.importCases('ds-1', {
        cases: [
          { externalKey: 'knowledge:r01', question: '怎么退款' },
          {
            externalKey: 'knowledge:r02',
            question: '',
            expectedAnswer: 'x',
          },
        ],
      });

      expect(result.created).toBe(1);
      expect(result.failed).toEqual([
        expect.objectContaining({
          index: 1,
          externalKey: 'knowledge:r02',
        }),
      ]);
      expect(result.failed[0].reason).toContain('question');
      expect(prisma.aiEvalCase.create).toHaveBeenCalledTimes(1);
    });

    it('拒绝 e2e 数据集且不写库', async () => {
      const { service, prisma } = makeService();
      wireImport(prisma, { name: 'e2e:abc' });

      await expect(
        service.importCases('ds-1', {
          cases: [{ externalKey: 'k', question: 'q' }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.aiEvalCase.create).not.toHaveBeenCalled();
    });
  });

  it('判分以 expect 为准，expected 只在 expect 为空时回填', () => {
    const { service } = makeService();
    const resolve = (item: any) => (service as any).resolveExpectation(item);

    expect(
      resolve({
        expect: { mustMention: ['新要点'] },
        expected: '旧期望',
      }),
    ).toEqual({ mustMention: ['新要点'] });
    expect(resolve({ expect: {}, expected: '旧期望' })).toEqual({
      mustMention: ['旧期望'],
    });
  });

  it('addCases 拒绝 e2e 数据集且不写库', async () => {
    const { service, prisma } = makeService();
    // mock 跟随 select：若生产代码不再取 name，守卫拿不到名字，测试会变红。
    prisma.aiEvalDataset.findUnique.mockImplementation((args: any) =>
      Promise.resolve(
        args?.select?.name ? { id: 'e2e-1', name: 'e2e:abc' } : { id: 'e2e-1' },
      ),
    );

    await expect(
      service.addCases('e2e-1', {
        cases: [{ question: 'q', answer: 'a' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiEvalCase.createMany).not.toHaveBeenCalled();
  });

  it('updateCase 拒绝 e2e 数据集且不写库', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalCase.findUnique.mockResolvedValue({
      id: 'case-1',
      datasetId: 'e2e-1',
    });
    prisma.aiEvalDataset.findUnique.mockImplementation((args: any) =>
      Promise.resolve(
        args?.select?.name ? { id: 'e2e-1', name: 'E2E:abc' } : { id: 'e2e-1' },
      ),
    );

    await expect(
      service.updateCase('e2e-1', 'case-1', { expected: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiEvalCase.update).not.toHaveBeenCalled();
  });

  it('deleteCase 拒绝 e2e 数据集且不删库', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalCase.findUnique.mockResolvedValue({
      id: 'case-1',
      datasetId: 'e2e-1',
    });
    prisma.aiEvalDataset.findUnique.mockImplementation((args: any) =>
      Promise.resolve(
        args?.select?.name ? { id: 'e2e-1', name: 'e2e:abc' } : { id: 'e2e-1' },
      ),
    );

    await expect(service.deleteCase('e2e-1', 'case-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.aiEvalCase.delete).not.toHaveBeenCalled();
  });

  describe('addCases 题干规范化查重', () => {
    function wireDataset(prisma: any, existingQuestions: string[]) {
      prisma.aiEvalDataset.findUnique.mockImplementation((args: any) =>
        Promise.resolve(
          args?.select?.name
            ? { id: 'ds-1', name: 'qa' }
            : {
                id: 'ds-1',
                name: 'qa',
                cases: [],
                runs: [],
                _count: { runs: 0, cases: existingQuestions.length },
              },
        ),
      );
      prisma.aiEvalCase.findMany.mockResolvedValue(
        existingQuestions.map((question) => ({ question })),
      );
    }

    it('空白差异判为同数据集重复', async () => {
      const { service, prisma } = makeService();
      wireDataset(prisma, ['我的订单到哪了']);

      const result = await service.addCases('ds-1', {
        cases: [{ question: '  我的订单到哪了  ', answer: 'a' }],
      });

      expect(prisma.aiEvalCase.createMany).not.toHaveBeenCalled();
      expect(result.created).toBe(0);
      expect(result.skipped).toEqual([
        { question: '  我的订单到哪了  ', reason: 'DUPLICATE_IN_DATASET' },
      ]);
    });

    it('全半角差异判为重复', async () => {
      const { service, prisma } = makeService();
      wireDataset(prisma, ['我的订单到哪了？']);

      const result = await service.addCases('ds-1', {
        cases: [{ question: '我的订单到哪了?', answer: 'a' }],
      });

      expect(prisma.aiEvalCase.createMany).not.toHaveBeenCalled();
      expect(result.skipped[0].reason).toBe('DUPLICATE_IN_DATASET');
    });

    it('大小写差异判为重复', async () => {
      const { service, prisma } = makeService();
      wireDataset(prisma, ['Refund Policy']);

      const result = await service.addCases('ds-1', {
        cases: [{ question: 'REFUND   policy', answer: 'a' }],
      });

      expect(prisma.aiEvalCase.createMany).not.toHaveBeenCalled();
      expect(result.skipped[0].reason).toBe('DUPLICATE_IN_DATASET');
    });

    it('同批次内部重复：只写一条，其余标记批内重复', async () => {
      const { service, prisma } = makeService();
      wireDataset(prisma, []);

      const result = await service.addCases('ds-1', {
        cases: [
          { question: '怎么退款', answer: 'a' },
          { question: ' 怎么退款 ', answer: 'b' },
          { question: '怎么开发票', answer: 'c' },
        ],
      });

      expect(prisma.aiEvalCase.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({ question: '怎么退款' }),
            expect.objectContaining({ question: '怎么开发票' }),
          ]),
        }),
      );
      expect(prisma.aiEvalCase.createMany.mock.calls[0][0].data).toHaveLength(
        2,
      );
      expect(result.created).toBe(2);
      expect(result.skipped).toEqual([
        { question: ' 怎么退款 ', reason: 'DUPLICATE_IN_BATCH' },
      ]);
    });
  });

  it('addCases 守卫同样拦截空白前缀', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockImplementation((args: any) =>
      Promise.resolve(
        args?.select?.name ? { id: 'e2e-2', name: ' e2e:x' } : { id: 'e2e-2' },
      ),
    );

    await expect(
      service.addCases('e2e-2', {
        cases: [{ question: 'q', answer: 'a' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiEvalCase.createMany).not.toHaveBeenCalled();
  });

  it('createDataset 拒绝 e2e 前缀并允许普通名称', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.create.mockImplementation((args: any) =>
      Promise.resolve({ id: 'ds-new', name: args.data.name }),
    );

    await expect(
      service.createDataset({ name: ' e2e:abc' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiEvalDataset.create).not.toHaveBeenCalled();

    await service.createDataset({ name: '售后退款回归集' });
    expect(prisma.aiEvalDataset.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: '售后退款回归集',
        description: undefined,
        createdBy: undefined,
        inputSchema: expect.objectContaining({
          fields: expect.objectContaining({ question: expect.any(Object) }),
        }),
        expectedOutputSchema: expect.objectContaining({
          fields: expect.objectContaining({ answer: expect.any(Object) }),
        }),
      }),
    });
  });

  it('startRun 持久化 mode 与 baselineRunId', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [makeCase('c1', 'q1', 'a1')],
    });
    prisma.aiEvalRun.findUnique
      // 基线校验
      .mockResolvedValueOnce({
        id: 'baseline-1',
        datasetId: 'ds-1',
        status: 'COMPLETED',
      })
      // 后台 executeRun 读本次 run（返回 null 即提前结束）
      .mockResolvedValueOnce(null);
    prisma.aiEvalRun.create.mockResolvedValue({
      id: 'run-new',
      mode: 'LIVE',
      baselineRunId: 'baseline-1',
    });

    const created = await service.startRun('ds-1', 'admin-1', {
      mode: 'LIVE',
      baselineRunId: 'baseline-1',
    });

    expect(created).toMatchObject({ id: 'run-new', mode: 'LIVE' });
    expect(prisma.aiEvalRun.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        datasetId: 'ds-1',
        createdBy: 'admin-1',
        mode: 'LIVE',
        baselineRunId: 'baseline-1',
      }),
    });
  });

  it('startRun 写入判官规格六字段与指标族', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [makeCase('c1', 'q1', 'a1')],
    });
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-new' });
    prisma.aiEvalRun.findUnique.mockResolvedValue(null); // executeRun 提前结束

    await service.startRun('ds-1', 'admin-1', { mode: 'STORED' });

    const data = prisma.aiEvalRun.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      judgeSpecVersion: 'task-judge-v2',
      judgePromptHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      judgeModel: 'llama-3.3-70b-versatile',
      judgeVendor: 'groq',
      judgeSampleCount: 1,
      metricFamily: 'verdict3',
    });
  });

  it('startRun 发布并钉住数据集版本', async () => {
    const { service, prisma, datasetVersions } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [makeCase('c1', 'q1', 'a1')],
    });
    prisma.aiEvalRun.create.mockResolvedValue({ id: 'run-new' });
    prisma.aiEvalRun.findUnique.mockResolvedValue(null); // executeRun 提前结束

    await service.startRun('ds-1', 'admin-1', { mode: 'STORED' });

    // 内部运行也要能回答「这批判分用的是哪版题」。
    expect(datasetVersions.publish).toHaveBeenCalledWith('ds-1', 'admin-1');
    expect(prisma.aiEvalRun.create.mock.calls[0][0].data).toMatchObject({
      datasetVersionId: 'dv-test',
    });
  });

  it('内部运行 COMPLETED 时写入用例快照与代码版本', async () => {
    process.env.APP_VERSION = 'sha-abc123';
    try {
      const { service, prisma, judge } = makeService();
      const cases = [makeCase('c1', 'q1', 'a1'), makeCase('c2', 'q2', 'a2')];
      prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
      judge.judge.mockResolvedValue(verdictOf('solved'));

      await service.executeRun('run-1');

      const completed = prisma.aiEvalRun.updateMany.mock.calls
        .map(([arg]: any[]) => arg)
        .find((arg: any) => arg?.data?.status === 'COMPLETED');
      expect(completed).toBeTruthy();
      // 独立复算：sha256("c1\nc2")，不依赖被测实现里的 hash 函数。
      const expectedHash = createHash('sha256').update('c1\nc2').digest('hex');
      expect(completed.data.datasetSnapshot).toEqual({
        hash: expectedHash,
        cases: ['c1', 'c2'],
      });
      expect(completed.data.codeVersion).toBe('sha-abc123');
    } finally {
      delete process.env.APP_VERSION;
    }
  });

  it('快照 hash 与用例顺序无关，同批用例复算一致', () => {
    expect(snapshotHashOfCaseIds(['c2', 'c1'])).toBe(
      snapshotHashOfCaseIds(['c1', 'c2']),
    );
    expect(snapshotHashOfCaseIds(['c1', 'c2'])).not.toBe(
      snapshotHashOfCaseIds(['c1', 'c3']),
    );
  });

  it('单条判官失败留痕后继续，运行仍 COMPLETED', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [
        makeCase('c1', 'q1', 'a1'),
        makeCase('c2', 'q2', 'a2'),
      ]),
    );
    judge.judge
      .mockRejectedValueOnce(
        new JudgeFailureError('timeout', 'judge timed out'),
      )
      .mockResolvedValueOnce(verdictOf('solved'));

    await service.executeRun('run-1');

    const completed = prisma.aiEvalRun.updateMany.mock.calls
      .map(([arg]: any[]) => arg)
      .find((arg: any) => arg?.data?.status === 'COMPLETED');
    expect(completed).toBeTruthy();
    expect(completed.data.summary).toMatchObject({
      total: 2,
      solved: 1,
      unsolved: 0,
      judgeErrors: 1,
    });
    // 失败的那条留痕：verdict 留空 + judgeErrorKind，不记成 unsolved。
    const errorRow = prisma.aiEvalResult.create.mock.calls[0][0].data;
    expect(errorRow).toMatchObject({
      caseId: 'c1',
      verdict: null,
      judgeErrorKind: 'timeout',
      reason: expect.stringContaining('judge_error'),
    });
  });

  it('连续 5 次判官失败整单 FAILED，summary 保留已判分计数', async () => {
    const { service, prisma, judge } = makeService();
    const cases = [
      makeCase('c0', 'q0', 'a0'),
      makeCase('c1', 'q1', 'a1'),
      makeCase('c2', 'q2', 'a2'),
      makeCase('c3', 'q3', 'a3'),
      makeCase('c4', 'q4', 'a4'),
      makeCase('c5', 'q5', 'a5'),
    ];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    judge.judge
      .mockResolvedValueOnce(verdictOf('solved'))
      .mockRejectedValue(new JudgeFailureError('output_format', 'not json'));

    await expect(service.executeRun('run-1')).rejects.toThrow(/judge/i);

    const updated = prisma.aiEvalRun.updateMany.mock.calls
      .map(([arg]: any[]) => arg)
      .filter((arg: any) => arg?.data?.status);
    const failed = updated.find((arg: any) => arg.data.status === 'FAILED');
    expect(failed).toBeTruthy();
    expect(updated.some((arg: any) => arg.data.status === 'COMPLETED')).toBe(
      false,
    );
    expect(failed.data.summary).toMatchObject({
      total: 6,
      solved: 1,
      judgeErrors: 5,
      // 整单因判官整体不可用而失败，类别要能落库，而不是只剩一段错误文本。
      failureCategory: 'judge_unavailable',
    });
  });

  it('全部用例判官失败且未触发连续熔断时，同样落 FAILED', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [
        makeCase('c1', 'q1', 'a1'),
        makeCase('c2', 'q2', 'a2'),
      ]),
    );
    judge.judge.mockRejectedValue(
      new JudgeFailureError('output_format', 'not json'),
    );

    await service.executeRun('run-1');

    const updated = prisma.aiEvalRun.updateMany.mock.calls
      .map(([arg]: any[]) => arg)
      .filter((arg: any) => arg?.data?.status);
    const failed = updated.find((arg: any) => arg.data.status === 'FAILED');
    expect(failed).toBeTruthy();
    expect(updated.some((arg: any) => arg.data.status === 'COMPLETED')).toBe(
      false,
    );
    expect(failed.data.summary).toMatchObject({
      total: 2,
      judged: 0,
      judgeErrors: 2,
      judgeUnavailable: true,
      failureCategory: 'judge_unavailable',
    });
  });

  it('summary 分账：judged / validPassRate / judgeErrorRate 与 passRate 各算各的', async () => {
    const { service, prisma, judge } = makeService();
    const cases = Array.from({ length: 10 }, (_, i) =>
      makeCase(`c${i}`, `q${i}`, `a${i}`),
    );
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    let calls = 0;
    judge.judge.mockImplementation(async () => {
      calls += 1;
      // 前 2 条判官失败，其余 8 条判过：4 条 solved + 4 条 unsolved。
      if (calls <= 2) {
        throw new JudgeFailureError('timeout', 'judge timed out');
      }
      return verdictOf(calls <= 6 ? 'solved' : 'unsolved');
    });

    await service.executeRun('run-1');

    const summary = summaryOf(prisma);
    expect(summary).toMatchObject({
      total: 10,
      processed: 10,
      judged: 8,
      solved: 4,
      unsolved: 4,
      judgeErrors: 2,
      judgeErrorKinds: { timeout: 2 },
      executionError: 0,
      // 任务成功率语义不变：分母永远是全部用例。
      passRate: 0.4,
      // 有效通过率只在判过的条目里算：4/8，不能拿总失败数稀释。
      validPassRate: 0.5,
      judgeErrorRate: 0.2,
      executionErrorRate: 0,
      failureCategory: null,
      metricFamily: 'verdict3',
      metricSpecVersion: 'verdict3-1',
    });
  });

  it('未捕获异常时 run 落 FAILED 且 summary.error 保留原因，不停在 RUNNING', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [makeCase('c1', 'q1', 'a1')]),
    );
    judge.judge.mockResolvedValue(verdictOf('solved'));
    // 结果行写入失败（两次尝试都失败）会冒泡到 executeRun 的兜底 catch
    prisma.aiEvalResult.create.mockRejectedValue(new Error('db write failed'));

    await expect((service as any).executeRun('run-1')).rejects.toThrow(
      'db write failed',
    );

    const failed = prisma.aiEvalRun.updateMany.mock.calls
      .map(([arg]: any[]) => arg)
      .find((arg: any) => arg?.data?.status === 'FAILED');
    expect(failed).toBeTruthy();
    expect(failed.where).toEqual({ id: 'run-1', status: 'RUNNING' });
    expect(failed.data.summary).toMatchObject({
      error: 'db write failed',
      failureCategory: 'unhandled',
    });
  });

  describe('getRun 结果分页', () => {
    it('FAILED 运行的详情返回 run 标识与 summary.error', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalRun.findUnique.mockResolvedValue({
        id: 'run-failed',
        status: 'FAILED',
        datasetId: 'ds-1',
        summary: {
          error: 'judge down',
          failureCategory: 'judge_unavailable',
        },
      });
      prisma.aiEvalResult.count.mockResolvedValue(0);
      prisma.aiEvalResult.findMany.mockResolvedValue([]);

      const run = await service.getRun('run-failed');

      expect(run.id).toBe('run-failed');
      expect(run.status).toBe('FAILED');
      expect(run.summary).toMatchObject({
        error: 'judge down',
        failureCategory: 'judge_unavailable',
      });
    });

    function wireRun(prisma: any, status: string) {
      prisma.aiEvalRun.findUnique.mockResolvedValue({
        id: 'run-1',
        status,
        datasetId: 'ds-1',
      });
    }

    it('2000 条结果默认返回 50 条并带总数', async () => {
      const { service, prisma } = makeService();
      wireRun(prisma, 'COMPLETED');
      prisma.aiEvalResult.count.mockResolvedValue(2000);
      prisma.aiEvalResult.findMany.mockResolvedValue(
        Array.from({ length: 50 }, (_, i) => ({ id: `r-${i}` })),
      );

      const run = await service.getRun('run-1');

      expect(run.results).toHaveLength(50);
      expect(run.resultsTotal).toBe(2000);
      expect(run.page).toBe(1);
      expect(run.pageSize).toBe(50);
      expect(prisma.aiEvalResult.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0, take: 50 }),
      );
    });

    it('页大小超过 200 直接 400，不查库', async () => {
      const { service, prisma } = makeService();
      wireRun(prisma, 'COMPLETED');

      await expect(
        service.getRun('run-1', { page: 1, pageSize: 10000 }),
      ).rejects.toThrow('pageSize');
      expect(prisma.aiEvalResult.findMany).not.toHaveBeenCalled();
    });

    it('RUNNING 按创建时间倒序，让最新结果落在第一页', async () => {
      const { service, prisma } = makeService();
      wireRun(prisma, 'RUNNING');

      await service.getRun('run-1');

      expect(prisma.aiEvalResult.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { createdAt: 'desc' } }),
      );
    });

    it('终态运行保持创建时间正序', async () => {
      const { service, prisma } = makeService();
      wireRun(prisma, 'COMPLETED');

      await service.getRun('run-1');

      expect(prisma.aiEvalResult.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { createdAt: 'asc' } }),
      );
    });

    it('有分数的运行返回钉住的数据集/映射/判官版本与模型', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalRun.findUnique.mockResolvedValue({
        id: 'run-1',
        status: 'COMPLETED',
        datasetId: 'ds-1',
        datasetVersionId: 'dsv-1',
        variableMappingVersionId: 'vmv-1',
        datasetVersion: {
          id: 'dsv-1',
          version: 7,
          contentHash: 'hash-abc',
          datasetId: 'ds-1',
          dataset: { name: 'QA 金标' },
        },
        variableMappingVersion: {
          id: 'vmv-1',
          version: 3,
          mappingHash: 'mapping-hash',
          mappingRef: { key: 'builtin-v5', name: '内置 v5 映射' },
        },
      });
      // 每例两次判定，去重后两个判官版本。
      prisma.evalScore.findMany.mockResolvedValue([
        { evaluatorVersionId: 'evv-1', scoreType: 'BOOLEAN' },
        { evaluatorVersionId: 'evv-2', scoreType: 'NUMERIC' },
        { evaluatorVersionId: 'evv-1', scoreType: 'BOOLEAN' },
      ]);
      prisma.evalEvaluatorVersion.findMany.mockResolvedValue([
        {
          id: 'evv-1',
          version: 2,
          model: 'deepseek-chat',
          vendor: 'deepseek',
          evaluator: { key: 'strict-faithfulness', name: '严格忠实度' },
        },
        {
          id: 'evv-2',
          version: 5,
          model: 'qwen-max',
          vendor: 'alibaba',
          evaluator: { key: 'correctness', name: '正确性' },
        },
      ]);

      const run = await service.getRun('run-1');

      expect(run.pinnedVersions.datasetVersion).toMatchObject({
        id: 'dsv-1',
        version: 7,
        contentHash: 'hash-abc',
        datasetName: 'QA 金标',
      });
      expect(run.pinnedVersions.variableMappingVersion).toMatchObject({
        id: 'vmv-1',
        version: 3,
        mappingHash: 'mapping-hash',
        key: 'builtin-v5',
      });
      expect(run.pinnedVersions.evaluators).toEqual([
        {
          evaluatorVersionId: 'evv-1',
          evaluatorKey: 'strict-faithfulness',
          evaluatorName: '严格忠实度',
          version: 2,
          model: 'deepseek-chat',
          vendor: 'deepseek',
          scoreType: 'BOOLEAN',
        },
        {
          evaluatorVersionId: 'evv-2',
          evaluatorKey: 'correctness',
          evaluatorName: '正确性',
          version: 5,
          model: 'qwen-max',
          vendor: 'alibaba',
          scoreType: 'NUMERIC',
        },
      ]);
      // 只按本次运行去重查询，不读当前激活指针。
      expect(prisma.evalScore.findMany).toHaveBeenCalledWith({
        where: { runId: 'run-1' },
        select: { evaluatorVersionId: true, scoreType: true },
        distinct: ['evaluatorVersionId'],
      });
      expect(prisma.evalEvaluatorVersion.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['evv-1', 'evv-2'] } },
        }),
      );
    });

    it('无版本列、无分数的历史运行返回 null 与空判官列表，不反查版本表', async () => {
      const { service, prisma } = makeService();
      wireRun(prisma, 'COMPLETED');

      const run = await service.getRun('run-1');

      expect(run.pinnedVersions).toEqual({
        taskJudge: null,
        datasetVersion: null,
        variableMappingVersion: null,
        evaluators: [],
      });
      expect(prisma.evalEvaluatorVersion.findMany).not.toHaveBeenCalled();
    });
  });

  describe('addCases 返回新建用例标识', () => {
    it('分页后仍能拿到本次新建用例的 id', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'qa',
        cases: [],
        runs: [],
        _count: { cases: 120, runs: 0 },
      });
      prisma.aiEvalCase.findMany.mockImplementation((args: any) => {
        if (args?.where?.question?.in) {
          return Promise.resolve(
            args.where.question.in.map((question: string, i: number) => ({
              id: `new-${i}`,
              question,
            })),
          );
        }
        return Promise.resolve([]);
      });

      const result = await service.addCases('ds-1', {
        cases: [{ question: '新问题', answer: 'a' }],
      });

      expect(result.created).toBe(1);
      expect(result.createdCases).toEqual([
        { id: 'new-0', question: '新问题' },
      ]);
    });
  });

  describe('getDataset 用例分页', () => {
    it('120 条用例默认返回 50 条，总数取 _count.cases', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'qa',
        cases: [],
        runs: [],
        _count: { runs: 2, cases: 120 },
      });
      prisma.aiEvalCase.findMany.mockResolvedValue(
        Array.from({ length: 50 }, (_, i) => ({ id: `c-${i}` })),
      );

      const dataset = await service.getDataset('ds-1');

      expect(dataset.cases).toHaveLength(50);
      expect(dataset.casesTotal).toBe(120);
      expect(dataset.page).toBe(1);
      expect(dataset.pageSize).toBe(50);
      expect(prisma.aiEvalCase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0, take: 50 }),
      );
    });

    it('includeDeleted=true 时读取软删用例并按全量计数', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'qa',
        cases: [],
        runs: [],
        _count: { runs: 0, cases: 3 },
      });
      prisma.aiEvalCase.count.mockResolvedValueOnce(5);
      prisma.aiEvalCase.findMany.mockResolvedValueOnce([
        { id: 'c-1', isDeleted: true },
      ]);

      const dataset = await service.getDataset('ds-1', {
        includeDeleted: true,
      });

      expect(prisma.aiEvalCase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { datasetId: 'ds-1' } }),
      );
      expect(prisma.aiEvalCase.count).toHaveBeenCalledWith({
        where: { datasetId: 'ds-1' },
      });
      expect(dataset.casesTotal).toBe(5);
    });

    it('页大小超过 200 直接 400', async () => {
      const { service } = makeService();

      await expect(
        service.getDataset('ds-1', { pageSize: 10000 }),
      ).rejects.toThrow('pageSize');
    });
  });

  describe('getCaseHistory 单用例时间线', () => {
    it('三次运行的判定按运行时间升序返回', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
        id: 'run-3',
        datasetId: 'ds-1',
        mode: 'STORED',
      });
      prisma.aiEvalCase.findUnique.mockResolvedValueOnce({
        id: 'case-1',
        datasetId: 'ds-1',
        question: '怎么退款',
        tags: ['refund'],
        sourceFeedbackId: 'fb-1',
      });
      prisma.aiEvalRun.findMany.mockResolvedValueOnce([
        {
          id: 'run-1',
          status: 'COMPLETED',
          mode: 'STORED',
          createdAt: new Date('2026-11-01T00:00:00Z'),
          scope: 'full',
          isBaseline: false,
          summary: { metricFamily: 'verdict3' },
          results: [
            {
              verdict: 'unsolved',
              answerVerdict: null,
              judgeErrorKind: null,
              score: 0,
              answerScore: null,
            },
          ],
        },
        {
          id: 'run-2',
          status: 'COMPLETED',
          mode: 'STORED',
          createdAt: new Date('2026-11-02T00:00:00Z'),
          scope: 'full',
          isBaseline: true,
          summary: { metricFamily: 'verdict3' },
          results: [
            {
              verdict: 'solved',
              answerVerdict: null,
              judgeErrorKind: null,
              score: 0.9,
              answerScore: null,
            },
          ],
        },
        {
          id: 'run-3',
          status: 'COMPLETED',
          mode: 'STORED',
          createdAt: new Date('2026-11-03T00:00:00Z'),
          scope: 'full',
          isBaseline: false,
          summary: { metricFamily: 'verdict3' },
          results: [
            {
              verdict: 'unsolved',
              answerVerdict: null,
              judgeErrorKind: null,
              score: 0,
              answerScore: null,
            },
          ],
        },
      ]);

      const history = await service.getCaseHistory('run-3', 'case-1');

      expect(history.caseId).toBe('case-1');
      expect(history.case.question).toBe('怎么退款');
      expect(history.timeline.map((point) => point.runId)).toEqual([
        'run-1',
        'run-2',
        'run-3',
      ]);
      expect(history.timeline.map((point) => point.outcome)).toEqual([
        'fail',
        'pass',
        'fail',
      ]);
      expect(history.timeline[1].isBaseline).toBe(true);
      expect(prisma.aiEvalRun.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            datasetId: 'ds-1',
            results: { some: { caseId: 'case-1' } },
            // 运行中/失败的过程快照不参与时间线（6.3）。
            status: { notIn: ['RUNNING', 'FAILED'] },
          },
          orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
        }),
      );
    });

    it('运行不存在时 404', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalRun.findUnique.mockResolvedValueOnce(null);

      await expect(service.getCaseHistory('run-x', 'case-1')).rejects.toThrow(
        'Eval run not found',
      );
    });

    it('用例不属于该运行所在数据集时 404', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
        id: 'run-1',
        datasetId: 'ds-1',
        mode: 'STORED',
      });
      prisma.aiEvalCase.findUnique.mockResolvedValueOnce({
        id: 'case-other',
        datasetId: 'ds-2',
        question: '别的数据集',
        tags: [],
        sourceFeedbackId: null,
      });

      await expect(
        service.getCaseHistory('run-1', 'case-other'),
      ).rejects.toThrow('Case not found in this run dataset');
    });
  });

  describe('getRunDiff 两次运行四分类', () => {
    function answerResult(caseId: string, answerVerdict: string) {
      return {
        caseId,
        answerVerdict,
        verdict: null,
        judgeErrorKind:
          answerVerdict === 'judge_error' ? 'output_format' : null,
        case: { question: `问题-${caseId}` },
      };
    }

    function stubDiffRuns(
      prisma: ReturnType<typeof makeService>['prisma'],
      currentResults: ReturnType<typeof answerResult>[] = [],
    ) {
      // getRunDiff 先读当前 run，再读基线 run。
      prisma.aiEvalRun.findUnique
        .mockResolvedValueOnce({
          id: 'run-3',
          datasetId: 'ds-1',
          baselineRunId: 'run-2',
          mode: 'EXTERNAL',
          summary: { metricFamily: 'answer_accuracy-v4' },
          results: currentResults,
        })
        .mockResolvedValueOnce({
          id: 'run-2',
          datasetId: 'ds-1',
          mode: 'EXTERNAL',
          createdAt: new Date('2026-11-02T00:00:00Z'),
          summary: { metricFamily: 'answer_accuracy-v4' },
          results: [
            answerResult('c-new', 'correct'),
            answerResult('c-regressed', 'correct'),
            answerResult('c-fixed', 'incorrect'),
            answerResult('c-still', 'incorrect'),
            answerResult('c-judge', 'correct'),
          ],
        });
      // 基线之前的 run-1：c-regressed 已经失败过，属于「修复后再次失败」。
      prisma.aiEvalRun.findMany.mockResolvedValueOnce([
        {
          results: [
            {
              caseId: 'c-regressed',
              answerVerdict: 'incorrect',
              verdict: null,
            },
            { caseId: 'c-fixed', answerVerdict: 'incorrect', verdict: null },
          ],
        },
      ]);
    }

    it('新增失败/修复/回退/仍失败各自归类，未结论的不计入', async () => {
      const { service, prisma } = makeService();
      stubDiffRuns(prisma, [
        answerResult('c-new', 'incorrect'),
        answerResult('c-regressed', 'incorrect'),
        answerResult('c-fixed', 'correct'),
        answerResult('c-still', 'incorrect'),
        answerResult('c-judge', 'judge_error'),
        {
          caseId: 'c-missing',
          answerVerdict: 'correct',
          verdict: null,
          judgeErrorKind: null,
          case: { question: '基线没跑到的用例' },
        },
      ]);

      const diff = await service.getRunDiff('run-3');

      expect(diff.baselineRunId).toBe('run-2');
      expect(diff.metricFamily).toBe('answer_accuracy-v4');
      expect(diff.counts!).toEqual({
        newFailure: 1,
        fixed: 1,
        regressed: 1,
        stillFailing: 1,
      });
      expect(diff.classes!.newFailure.map((item) => item.caseId)).toEqual([
        'c-new',
      ]);
      expect(diff.classes!.fixed.map((item) => item.caseId)).toEqual([
        'c-fixed',
      ]);
      expect(diff.classes!.regressed.map((item) => item.caseId)).toEqual([
        'c-regressed',
      ]);
      expect(diff.classes!.stillFailing.map((item) => item.caseId)).toEqual([
        'c-still',
      ]);
      expect(diff.classes!.newFailure[0].question).toBe('问题-c-new');
      expect(diff.comparability).toEqual({
        compared: 4,
        undecided: 1,
        missingBaseline: 1,
      });
      expect(diff.note).toContain('不构成统计显著性');
    });

    it('未显式传基线时回退到 run.baselineRunId', async () => {
      const { service, prisma } = makeService();
      stubDiffRuns(prisma);
      prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
        id: 'run-3',
        datasetId: 'ds-1',
        baselineRunId: 'run-2',
        mode: 'EXTERNAL',
        summary: { metricFamily: 'answer_accuracy-v4' },
        results: [],
      });

      const diff = await service.getRunDiff('run-3');

      expect(diff.baselineRunId).toBe('run-2');
    });

    it('运行没有基线且未显式传时 400', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
        id: 'run-3',
        datasetId: 'ds-1',
        baselineRunId: null,
        mode: 'EXTERNAL',
        summary: { metricFamily: 'answer_accuracy-v4' },
      });

      await expect(service.getRunDiff('run-3')).rejects.toThrow(
        'Run has no baseline',
      );
    });

    it('跨数据集或跨指标族拒绝相减', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalRun.findUnique
        .mockResolvedValueOnce({
          id: 'run-3',
          datasetId: 'ds-1',
          baselineRunId: 'run-2',
          mode: 'EXTERNAL',
          summary: { metricFamily: 'answer_accuracy-v4' },
        })
        .mockResolvedValueOnce({
          id: 'run-2',
          datasetId: 'ds-2',
          mode: 'EXTERNAL',
          summary: { metricFamily: 'answer_accuracy-v4' },
          results: [],
        });

      await expect(service.getRunDiff('run-3')).rejects.toThrow('same dataset');
    });
  });

  describe('getRunCalibration 判官校准', () => {
    function taskResult(
      caseId: string,
      verdict: string,
      judgeErrorKind: string | null = null,
    ) {
      return {
        caseId,
        verdict,
        answerVerdict: null,
        judgeErrorKind,
        reason: `judge:${verdict}`,
        case: { question: `问题-${caseId}` },
      };
    }

    function humanAnnotation(caseId: string, correctness: string) {
      return {
        caseId,
        labelerId: 'admin-1',
        turn: 0,
        source: 'human',
        correctness,
        comment: `备注-${caseId}`,
      };
    }

    function stubRun(
      prisma: ReturnType<typeof makeService>['prisma'],
      results: ReturnType<typeof taskResult>[],
    ) {
      prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
        id: 'run-cal',
        datasetId: 'ds-1',
        mode: 'STORED',
        summary: { metricFamily: 'verdict3' },
        results,
      });
    }

    it('样本不足 20 条：返回 insufficientSample，不给一致率百分比', async () => {
      const { service, prisma } = makeService();
      stubRun(
        prisma,
        Array.from({ length: 10 }, (_, i) => taskResult(`c${i}`, 'solved')),
      );
      // 10 条人工标注，其中 c0/c1/c2 与判官结论不一致。
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce(
        Array.from({ length: 10 }, (_, i) =>
          humanAnnotation(`c${i}`, i < 3 ? 'unsolved' : 'solved'),
        ),
      );

      const calibration = await service.getRunCalibration('run-cal');

      expect(calibration.status).toBe('insufficientSample');
      expect(calibration.n).toBe(10);
      expect(calibration.threshold).toBe(20);
      expect(calibration.disagreements).toHaveLength(3);
      expect(calibration.disagreements[0]).toMatchObject({
        caseId: 'c0',
        judgeVerdict: 'solved',
        humanCorrectness: 'unsolved',
        judgeReason: 'judge:solved',
        humanComment: '备注-c0',
      });
      // 样本不足不得给出百分比结论：字段本身不存在，而不是 0。
      expect(calibration).not.toHaveProperty('agreementRate');
      expect(calibration.note).toContain('样本不足');
    });

    it('样本充足时给出一致率、样本量与逐条分歧明细', async () => {
      const { service, prisma } = makeService();
      stubRun(
        prisma,
        Array.from({ length: 22 }, (_, i) => taskResult(`c${i}`, 'solved')),
      );
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce([
        ...Array.from({ length: 17 }, (_, i) =>
          humanAnnotation(`c${i}`, 'solved'),
        ),
        ...Array.from({ length: 5 }, (_, i) =>
          humanAnnotation(`c${17 + i}`, 'unsolved'),
        ),
        // 人工标了判官不产出的类别：不计入分母。
        {
          ...humanAnnotation('c-unsafe', 'unsafe'),
        },
        // 预标注不参与校准。
        {
          caseId: 'c-prelabel',
          labelerId: 'prelabel',
          turn: 0,
          source: 'prelabel',
          correctness: 'solved',
          comment: '',
        },
      ]);

      const calibration = await service.getRunCalibration('run-cal');

      expect(calibration.status).toBe('ok');
      expect(calibration.n).toBe(22);
      // unsafe 现在是有效人工标签（记为不通过），但 c-unsafe 没有判官结果，
      // 因此计入 unavailable；只有预标注进入 excluded。
      expect(calibration.excluded).toBe(1);
      expect(calibration.unavailable).toBe(1);
      expect(calibration).toMatchObject({
        agreements: 17,
        agreementRate: 77.3,
      });
      expect(calibration.disagreements).toHaveLength(5);
      expect(calibration.disagreements.map((d) => d.caseId)).toEqual([
        'c17',
        'c18',
        'c19',
        'c20',
        'c21',
      ]);
    });

    it('判官失败没有结论的标注不计入比对', async () => {
      const { service, prisma } = makeService();
      stubRun(prisma, [
        taskResult('c1', 'solved'),
        taskResult('c2', 'solved', 'output_format'),
      ]);
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce([
        humanAnnotation('c1', 'solved'),
        humanAnnotation('c2', 'unsolved'),
      ]);

      const calibration = await service.getRunCalibration('run-cal');

      expect(calibration.n).toBe(1);
      // 判官失败不是人工侧问题，记 unavailable 而不是 excluded。
      expect(calibration.excluded).toBe(0);
      expect(calibration.unavailable).toBe(1);
    });

    it('内部 partial 与 unsolved 同属不通过，按二元口径算一致', async () => {
      const { service, prisma } = makeService();
      stubRun(
        prisma,
        Array.from({ length: 20 }, (_, i) =>
          taskResult(`c${i}`, i % 2 === 0 ? 'partial' : 'unsolved'),
        ),
      );
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce(
        Array.from({ length: 20 }, (_, i) =>
          humanAnnotation(`c${i}`, 'unsolved'),
        ),
      );

      const calibration = await service.getRunCalibration('run-cal');

      expect(calibration.status).toBe('ok');
      expect(calibration.n).toBe(20);
      expect(calibration.disagreements).toHaveLength(0);
      expect(calibration).toMatchObject({
        agreements: 20,
        agreementRate: 100,
        humanPassRate: 0,
        judgePassRate: 0,
      });
    });

    it('外部运行按 answerVerdict 配对：correct/incorrect 归一为通过/不通过', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
        id: 'run-cal',
        datasetId: 'ds-ext',
        mode: 'EXTERNAL',
        summary: { metricFamily: 'answer_accuracy-v4' },
        results: [
          ...Array.from({ length: 20 }, (_, i) => ({
            caseId: `c${i}`,
            verdict: null,
            answerVerdict: 'correct',
            judgeErrorKind: null,
            reason: 'correct',
            case: { question: `问题-c${i}` },
          })),
          ...Array.from({ length: 2 }, (_, i) => ({
            caseId: `c${20 + i}`,
            verdict: null,
            answerVerdict: 'incorrect',
            judgeErrorKind: null,
            reason: 'incorrect',
            case: { question: `问题-c${20 + i}` },
          })),
          // judge_error 不计入 n，但必须在 unavailable 里可见。
          {
            caseId: 'c22',
            verdict: null,
            answerVerdict: 'correct',
            judgeErrorKind: 'timeout',
            reason: null,
            case: { question: '问题-c22' },
          },
        ],
      });
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce([
        ...Array.from({ length: 20 }, (_, i) =>
          humanAnnotation(`c${i}`, 'solved'),
        ),
        ...Array.from({ length: 2 }, (_, i) =>
          humanAnnotation(`c${20 + i}`, 'solved'),
        ),
        humanAnnotation('c22', 'solved'),
      ]);

      const calibration = await service.getRunCalibration('run-cal');

      expect(calibration.metricFamily).toBe('answer_accuracy-v4');
      expect(calibration.status).toBe('ok');
      expect(calibration.n).toBe(22);
      expect(calibration.unavailable).toBe(1);
      expect(calibration).toMatchObject({
        humanPassRate: 100,
        judgePassRate: 90.9,
        agreements: 20,
        agreementRate: 90.9,
      });
      expect(calibration.disagreements.map((d) => d.caseId)).toEqual([
        'c20',
        'c21',
      ]);
    });

    it('外部运行全部 judge_error 时样本不足，不显示 0%', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
        id: 'run-cal',
        datasetId: 'ds-ext',
        mode: 'EXTERNAL',
        summary: { metricFamily: 'answer_accuracy-v4' },
        results: Array.from({ length: 20 }, (_, i) => ({
          caseId: `c${i}`,
          verdict: null,
          answerVerdict: null,
          judgeErrorKind: 'timeout',
          reason: null,
          case: { question: `问题-c${i}` },
        })),
      });
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce(
        Array.from({ length: 20 }, (_, i) =>
          humanAnnotation(`c${i}`, 'solved'),
        ),
      );

      const calibration = await service.getRunCalibration('run-cal');

      expect(calibration.status).toBe('insufficientSample');
      expect(calibration.n).toBe(0);
      expect(calibration.unavailable).toBe(20);
      expect(calibration).not.toHaveProperty('agreementRate');
      expect(calibration.note).toContain('样本不足');
    });

    it('运行不存在时 404', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalRun.findUnique.mockResolvedValueOnce(null);

      await expect(service.getRunCalibration('missing')).rejects.toThrow(
        'Eval run not found',
      );
    });
  });

  describe('getConversationCalibration 会话集口径校准', () => {
    function conversationAnnotation(
      conversationId: string,
      correctness: string,
      turn = CALIBRATION_FIRST_TURN,
      labelerId = 'admin-1',
      source = 'human',
      updatedAt = new Date('2026-12-01T00:00:00Z'),
    ) {
      return {
        conversationId,
        turn,
        labelerId,
        source,
        correctness,
        comment: `备注-${conversationId}`,
        updatedAt,
      };
    }

    function linkedConversation(nextId: string, runId = 'run-conv') {
      return {
        id: nextId,
        evalRunId: runId,
        evalCaseId: `case-${nextId}`,
      };
    }

    function linkedResult(
      nextId: string,
      verdict: string,
      judgeErrorKind: string | null = null,
      runId = 'run-conv',
    ) {
      return {
        runId,
        caseId: `case-${nextId}`,
        verdict,
        answerVerdict: null as string | null,
        judgeErrorKind,
        reason: `judge:${verdict}`,
        case: { question: `问题-${nextId}` },
      };
    }

    function stubRuns(
      prisma: ReturnType<typeof makeService>['prisma'],
      runs: Array<{
        id: string;
        mode: string;
        summary: { metricFamily: string };
      }> = [
        {
          id: 'run-conv',
          mode: 'STORED',
          summary: { metricFamily: 'verdict3' },
        },
      ],
    ) {
      prisma.aiEvalRun.findMany.mockResolvedValueOnce(runs);
    }

    it('样本充足：按族分组返回样本量、通过率、一致率与分歧', async () => {
      const { service, prisma } = makeService();
      const ids = Array.from({ length: 22 }, (_, i) => `conv-${i}`);
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce(
        ids.map((id, i) =>
          conversationAnnotation(id, i < 17 ? 'solved' : 'unsolved'),
        ),
      );
      prisma.conversation.findMany.mockResolvedValueOnce(
        ids.map((id) => linkedConversation(id)),
      );
      stubRuns(prisma);
      prisma.aiEvalResult.findMany.mockResolvedValueOnce(
        ids.map((id) => linkedResult(id, 'solved')),
      );

      const calibration = await service.getConversationCalibration();

      expect(calibration.scope).toBe('conversation_set');
      expect(calibration.threshold).toBe(20);
      expect(calibration.groups).toHaveLength(1);
      const group = calibration.groups[0];
      expect(group.metricFamily).toBe('verdict3');
      expect(group.status).toBe('ok');
      expect(group.n).toBe(22);
      expect(group.conversations).toBe(22);
      // 人工 17/22 解决、判官 22/22 解决、一致 17/22。
      expect(group.humanPassRate).toBe(77.3);
      expect(group.judgePassRate).toBe(100);
      expect(group).toMatchObject({ agreements: 17, agreementRate: 77.3 });
      expect(group.disagreements).toHaveLength(5);
      expect(group.disagreements[0]).toMatchObject({
        caseId: 'conv-17',
        conversationId: 'conv-17',
        judgeVerdict: 'solved',
        humanCorrectness: 'unsolved',
        judgeReason: 'judge:solved',
        humanComment: '备注-conv-17',
        labelerId: 'admin-1',
      });
      // 顶层不能出现跨族一致率。
      expect(calibration).not.toHaveProperty('agreementRate');
      // 只读会话目标；历史 worksheet 行（target_type 为空）被查询条件排除。
      expect(prisma.aiEvalAnnotation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { targetType: 'conversation' } }),
      );
    });

    it('按标注队列口径落库的首轮（turn=1）能与判官结论配对', async () => {
      const { service, prisma } = makeService();
      // 队列的轮次来自 pairTurns（用户消息序号，首轮 = 1），与校准必须同口径。
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce([
        conversationAnnotation('conv-first', 'solved', CALIBRATION_FIRST_TURN),
        conversationAnnotation(
          'conv-first',
          'solved',
          CALIBRATION_FIRST_TURN + 1,
        ),
      ]);
      prisma.conversation.findMany.mockResolvedValueOnce([
        linkedConversation('conv-first'),
      ]);
      stubRuns(prisma);
      prisma.aiEvalResult.findMany.mockResolvedValueOnce([
        linkedResult('conv-first', 'solved'),
      ]);

      const calibration = await service.getConversationCalibration();

      expect(calibration.groups).toHaveLength(1);
      const group = calibration.groups[0];
      expect(group.n).toBe(1);
      expect(group.conversations).toBe(1);
      // 第二轮标注没有可配对的判官结论，只计入该族 unavailable。
      expect(group.unavailable).toBe(1);
      expect(calibration.unlinked).toBe(0);
      expect(calibration.excluded).toBe(0);
    });

    it('样本不足 20 条：不给一致率与通过率百分比', async () => {
      const { service, prisma } = makeService();
      const ids = Array.from({ length: 10 }, (_, i) => `conv-${i}`);
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce(
        ids.map((id) => conversationAnnotation(id, 'solved')),
      );
      prisma.conversation.findMany.mockResolvedValueOnce(
        ids.map((id) => linkedConversation(id)),
      );
      stubRuns(prisma);
      prisma.aiEvalResult.findMany.mockResolvedValueOnce(
        ids.map((id) => linkedResult(id, 'solved')),
      );

      const calibration = await service.getConversationCalibration();

      const group = calibration.groups[0];
      expect(group.status).toBe('insufficientSample');
      expect(group.n).toBe(10);
      expect(group.humanPassRate).toBeNull();
      expect(group.judgePassRate).toBeNull();
      expect(group).not.toHaveProperty('agreementRate');
      // 「样本不足」属于该族结论，由分组 note 承载。
      expect(group.note).toContain('样本不足');
    });

    it('无运行关联计入 unlinked，预标注计入 excluded，判官失败与非首轮计入该族 unavailable', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce([
        conversationAnnotation('conv-ok', 'solved'),
        // 无运行关联：conversation 查不到或 evalRunId 为空。
        conversationAnnotation('conv-unlinked', 'solved'),
        // 有运行关联但判官失败，不能计入分母。
        conversationAnnotation('conv-judge-error', 'solved'),
        // 判官结论只配首轮，后续轮次明示不可用。
        conversationAnnotation('conv-ok', 'solved', CALIBRATION_FIRST_TURN + 1),
        // unsafe 现在是有效人工标签（记为不通过），与判官 solved 形成分歧；
        // 同一会话多名标注者时只保留最新一条（admin-2 晚于 admin-1）。
        conversationAnnotation(
          'conv-ok',
          'unsafe',
          CALIBRATION_FIRST_TURN,
          'admin-2',
          'human',
          new Date('2026-12-02T00:00:00Z'),
        ),
        conversationAnnotation(
          'conv-ok',
          'solved',
          CALIBRATION_FIRST_TURN,
          'prelabel',
          'prelabel',
        ),
      ]);
      prisma.conversation.findMany.mockResolvedValueOnce([
        {
          id: 'conv-ok',
          evalRunId: 'run-conv',
          evalCaseId: 'case-conv-ok',
        },
        {
          id: 'conv-unlinked',
          evalRunId: null,
          evalCaseId: null,
        },
        {
          id: 'conv-judge-error',
          evalRunId: 'run-conv',
          evalCaseId: 'case-conv-judge-error',
        },
      ]);
      stubRuns(prisma);
      prisma.aiEvalResult.findMany.mockResolvedValueOnce([
        linkedResult('conv-ok', 'solved'),
        linkedResult('conv-judge-error', 'solved', 'timeout'),
      ]);

      const calibration = await service.getConversationCalibration();

      const group = calibration.groups[0];
      // conv-ok 同一会话有两条首轮标注，但只保留最新一条（admin-2 的 unsafe），
      // 因此 n=1；unsafe 与判官 solved 分歧。
      expect(group.status).toBe('insufficientSample');
      expect(group.n).toBe(1);
      expect(group.conversations).toBe(1);
      expect(group.disagreements).toHaveLength(1);
      expect(group.disagreements[0]).toMatchObject({
        caseId: 'conv-ok',
        humanCorrectness: 'unsafe',
        judgeVerdict: 'solved',
        labelerId: 'admin-2',
      });
      // 判官失败、非首轮各一条。
      expect(group.unavailable).toBe(2);
      expect(calibration.unlinked).toBe(1);
      expect(calibration.excluded).toBe(1);
      expect(calibration.note).toContain('1 条标注无法定位运行结果');
      expect(calibration.note).toContain('1 条标注不是有效人工标签');
      expect(group.note).toContain('另有 2 条标注非首轮或判官无结论');
    });

    it('内部与外部会话同批出现时按族分组，不产出跨族一致率', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce([
        conversationAnnotation('conv-int', 'solved'),
        conversationAnnotation('conv-ext', 'solved'),
      ]);
      prisma.conversation.findMany.mockResolvedValueOnce([
        linkedConversation('conv-int', 'run-int'),
        linkedConversation('conv-ext', 'run-ext'),
      ]);
      stubRuns(prisma, [
        {
          id: 'run-int',
          mode: 'STORED',
          summary: { metricFamily: 'verdict3' },
        },
        {
          id: 'run-ext',
          mode: 'EXTERNAL',
          summary: { metricFamily: 'answer_accuracy-v4' },
        },
      ]);
      prisma.aiEvalResult.findMany.mockResolvedValueOnce([
        linkedResult('conv-int', 'solved', null, 'run-int'),
        {
          runId: 'run-ext',
          caseId: 'case-conv-ext',
          verdict: null,
          answerVerdict: 'correct',
          judgeErrorKind: null,
          reason: 'correct',
          case: { question: '问题-conv-ext' },
        },
      ]);

      const calibration = await service.getConversationCalibration();

      expect(calibration.groups).toHaveLength(2);
      expect(calibration.groups.map((group) => group.metricFamily)).toEqual([
        'answer_accuracy-v4',
        'verdict3',
      ]);
      for (const group of calibration.groups) {
        expect(group.n).toBe(1);
        expect(group.status).toBe('insufficientSample');
        expect(group).not.toHaveProperty('agreementRate');
      }
      // 顶层不允许出现混合一致率。
      expect(calibration).not.toHaveProperty('agreementRate');
      expect(calibration.note).toContain('按族分别计算');
    });

    it('数据库不可用时返回 503，不伪装成 0 样本', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalAnnotation.findMany.mockRejectedValueOnce(
        new Error('connect ECONNREFUSED 127.0.0.1:5432'),
      );

      await expect(service.getConversationCalibration()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });

  describe('getSampleCalibration 样本级校准', () => {
    function sampleResult(
      conversationId: string,
      turn: number,
      verdict: string | null,
      extras: {
        answerVerdict?: string | null;
        judgeErrorKind?: string | null;
      } = {},
    ) {
      return {
        caseId: `case-${conversationId}-${turn}`,
        verdict,
        answerVerdict: extras.answerVerdict ?? null,
        judgeErrorKind: extras.judgeErrorKind ?? null,
        reason: verdict ? `judge:${verdict}` : null,
        case: {
          question: `问题-${conversationId}#${turn}`,
          sourceConversationId: conversationId,
          sourceTurn: turn,
        },
      };
    }

    function sampleAnnotation(
      conversationId: string,
      turn: number,
      correctness: string,
      updatedAt = new Date('2026-12-10T00:00:00Z'),
      labelerId = 'admin-1',
      source = 'human',
    ) {
      return {
        conversationId,
        turn,
        labelerId,
        source,
        correctness,
        comment: `备注-${conversationId}`,
        updatedAt,
      };
    }

    function stubSampleRun(
      prisma: ReturnType<typeof makeService>['prisma'],
      results: ReturnType<typeof sampleResult>[],
      metricFamily = 'verdict3',
    ) {
      prisma.aiEvalRun.findFirst.mockResolvedValueOnce({
        id: 'run-cal',
        datasetId: 'ds-cal',
        status: 'COMPLETED',
        mode: 'STORED',
        datasetVersionId: 'dv-cal',
        judgeSpecVersion: 'task-judge-v2',
        judgePromptHash: 'h'.repeat(64),
        judgeModel: 'llama-3.3-70b-versatile',
        summary: { metricFamily },
        results,
      });
    }

    function stubDataset(
      prisma: ReturnType<typeof makeService>['prisma'],
      id: string | null = 'ds-cal',
    ) {
      prisma.aiEvalDataset.findUnique.mockResolvedValueOnce(id ? { id } : null);
    }

    it('尚未创建校准数据集：返回 noDataset，不查运行', async () => {
      const { service, prisma } = makeService();
      stubDataset(prisma, null);

      const calibration = await service.getSampleCalibration();

      expect(calibration).toMatchObject({
        scope: 'sample',
        status: 'noDataset',
        datasetId: null,
        runId: null,
        n: 0,
      });
      expect(calibration.note).toContain('提升为样本');
      expect(prisma.aiEvalRun.findFirst).not.toHaveBeenCalled();
    });

    it('有数据集但没有完成的 STORED 运行：返回 noRun', async () => {
      const { service, prisma } = makeService();
      stubDataset(prisma);
      prisma.aiEvalRun.findFirst.mockResolvedValueOnce(null);

      const calibration = await service.getSampleCalibration();

      expect(calibration).toMatchObject({
        status: 'noRun',
        datasetId: 'ds-cal',
        runId: null,
      });
      expect(prisma.aiEvalRun.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            datasetId: 'ds-cal',
            status: 'COMPLETED',
            mode: 'STORED',
          },
        }),
      );
    });

    it('样本充足时按样本配对，返回通过率、一致率与逐条分歧', async () => {
      const { service, prisma } = makeService();
      const ids = Array.from({ length: 22 }, (_, i) => `conv-${i}`);
      stubDataset(prisma);
      stubSampleRun(
        prisma,
        ids.map((id) => sampleResult(id, 1, 'solved')),
      );
      prisma.aiEvalCase.findMany.mockResolvedValueOnce(
        ids.map((id) => ({ sourceConversationId: id, sourceTurn: 1 })),
      );
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce(
        ids.map((id, i) =>
          sampleAnnotation(id, 1, i < 17 ? 'solved' : 'unsolved'),
        ),
      );

      const calibration = await service.getSampleCalibration();

      expect(calibration).toMatchObject({
        scope: 'sample',
        status: 'ok',
        datasetId: 'ds-cal',
        runId: 'run-cal',
        datasetVersionId: 'dv-cal',
        judgeSpecVersion: 'task-judge-v2',
        judgeModel: 'llama-3.3-70b-versatile',
        metricFamily: 'verdict3',
        n: 22,
        unlinked: 0,
        unmatched: 0,
        humanPassRate: 77.3,
        judgePassRate: 100,
      });
      expect(calibration).toMatchObject({
        agreements: 17,
        agreementRate: 77.3,
      });
      expect(calibration.categoryAgreement).toMatchObject({
        status: 'ok',
        labels: ['solved', 'partial', 'unsolved'],
        n: 22,
        agreements: 17,
        agreementRate: 77.3,
        // po = pe = 17/22 → κ=0；solved F1=34/39、support=17，unsolved F1=0、support=5。
        cohenKappa: 0,
        weightedF1: 0.674,
        excludedLabels: { unsafe: 0, abstain: 0 },
      });
      const matrix = (
        calibration.categoryAgreement as {
          matrix: Array<{ judge: string; human: string; count: number }>;
        }
      ).matrix;
      expect(matrix).toHaveLength(9);
      expect(
        matrix.find(
          (item) => item.judge === 'solved' && item.human === 'unsolved',
        )?.count,
      ).toBe(5);
      expect(calibration.disagreements).toHaveLength(5);
      expect(calibration.disagreements[0]).toMatchObject({
        caseId: 'case-conv-17-1',
        conversationId: 'conv-17',
        judgeVerdict: 'solved',
        humanCorrectness: 'unsolved',
        judgeReason: 'judge:solved',
        humanComment: '备注-conv-17',
        labelerId: 'admin-1',
      });
      // 只取校准数据集里带溯源的样本。
      expect(prisma.aiEvalCase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            datasetId: 'ds-cal',
            isDeleted: false,
            sourceConversationId: { not: null },
            sourceTurn: { not: null },
          }),
        }),
      );
    });

    it('人工 unsafe / abstain 不进分类矩阵，二元口径仍按不通过计数', async () => {
      const { service, prisma } = makeService();
      const ids = Array.from({ length: 20 }, (_, i) => `conv-${i}`);
      stubDataset(prisma);
      stubSampleRun(prisma, [
        ...ids.map((id) => sampleResult(id, 1, 'solved')),
        sampleResult('conv-unsafe', 1, 'solved'),
        sampleResult('conv-abstain', 1, 'solved'),
      ]);
      prisma.aiEvalCase.findMany.mockResolvedValueOnce([
        ...ids.map((id) => ({ sourceConversationId: id, sourceTurn: 1 })),
        { sourceConversationId: 'conv-unsafe', sourceTurn: 1 },
        { sourceConversationId: 'conv-abstain', sourceTurn: 1 },
      ]);
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce([
        ...ids.map((id) => sampleAnnotation(id, 1, 'solved')),
        sampleAnnotation('conv-unsafe', 1, 'unsafe'),
        sampleAnnotation('conv-abstain', 1, 'abstain'),
      ]);

      const calibration = await service.getSampleCalibration();

      expect(calibration).toMatchObject({
        status: 'ok',
        n: 22,
        humanPassRate: 90.9,
        judgePassRate: 100,
      });
      expect(calibration.categoryAgreement).toMatchObject({
        status: 'ok',
        n: 20,
        agreements: 20,
        agreementRate: 100,
        excludedLabels: { unsafe: 1, abstain: 1 },
      });
    });

    it('二元样本达标但分类样本不足时，分类部分只报样本不足', async () => {
      const { service, prisma } = makeService();
      const solved = Array.from({ length: 17 }, (_, i) => `conv-s${i}`);
      const unsafe = Array.from({ length: 3 }, (_, i) => `conv-u${i}`);
      stubDataset(prisma);
      stubSampleRun(
        prisma,
        [...solved, ...unsafe].map((id) => sampleResult(id, 1, 'solved')),
      );
      prisma.aiEvalCase.findMany.mockResolvedValueOnce(
        [...solved, ...unsafe].map((id) => ({
          sourceConversationId: id,
          sourceTurn: 1,
        })),
      );
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce([
        ...solved.map((id) => sampleAnnotation(id, 1, 'solved')),
        ...unsafe.map((id) => sampleAnnotation(id, 1, 'unsafe')),
      ]);

      const calibration = await service.getSampleCalibration();

      expect(calibration).toMatchObject({ status: 'ok', n: 20 });
      expect(calibration.categoryAgreement).toEqual({
        status: 'insufficientSample',
        n: 17,
        excludedLabels: { unsafe: 3, abstain: 0 },
        note: expect.stringContaining('分类样本不足（17/20）'),
      });
      expect(calibration.categoryAgreement).not.toHaveProperty('matrix');
    });

    it('外部 answer_accuracy 返回 notApplicable，二元配对不变', async () => {
      const { service, prisma } = makeService();
      const ids = Array.from({ length: 20 }, (_, i) => `conv-${i}`);
      stubDataset(prisma);
      stubSampleRun(
        prisma,
        ids.map((id) =>
          sampleResult(id, 1, null, { answerVerdict: 'correct' }),
        ),
        'answer_accuracy-v4',
      );
      prisma.aiEvalCase.findMany.mockResolvedValueOnce(
        ids.map((id) => ({ sourceConversationId: id, sourceTurn: 1 })),
      );
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce(
        ids.map((id) => sampleAnnotation(id, 1, 'solved')),
      );

      const calibration = await service.getSampleCalibration();

      expect(calibration).toMatchObject({
        status: 'ok',
        metricFamily: 'answer_accuracy-v4',
        n: 20,
        humanPassRate: 100,
        judgePassRate: 100,
        agreementRate: 100,
      });
      expect(calibration.categoryAgreement).toEqual({
        status: 'notApplicable',
        note: expect.stringContaining('不适用'),
      });
      expect(calibration.categoryAgreement).not.toHaveProperty('matrix');
    });

    it('样本不足 20 条：不显示一致率，并显式区分未提升/未判分/判官失败', async () => {
      const { service, prisma } = makeService();
      const ids = Array.from({ length: 10 }, (_, i) => `conv-${i}`);
      stubDataset(prisma);
      stubSampleRun(prisma, [
        ...ids.map((id) => sampleResult(id, 1, 'solved')),
        // 判官失败：不得计入通过或不通过。
        sampleResult('conv-error', 1, null, {
          judgeErrorKind: 'judge_error',
        }),
      ]);
      prisma.aiEvalCase.findMany.mockResolvedValueOnce([
        ...ids.map((id) => ({ sourceConversationId: id, sourceTurn: 1 })),
        { sourceConversationId: 'conv-unmatched', sourceTurn: 1 },
        { sourceConversationId: 'conv-error', sourceTurn: 1 },
        // 已提升但没有任何人工标注。
        { sourceConversationId: 'conv-unlabeled', sourceTurn: 1 },
      ]);
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce([
        ...ids.map((id) => sampleAnnotation(id, 1, 'solved')),
        sampleAnnotation('conv-unmatched', 1, 'solved'),
        sampleAnnotation('conv-error', 1, 'solved'),
        // 未提升为样本的会话标注：不得静默计入。
        sampleAnnotation('conv-unpromoted', 1, 'solved'),
        // 预标注：不计入。
        sampleAnnotation(
          'conv-prelabel',
          1,
          'solved',
          undefined,
          'prelabel',
          'prelabel',
        ),
      ]);

      const calibration = await service.getSampleCalibration();

      expect(calibration.status).toBe('insufficientSample');
      expect(calibration.n).toBe(10);
      expect(calibration.unlinked).toBe(1);
      // conv-unmatched 已提升但本次运行没有结果；conv-error 判官失败。
      expect(calibration.unmatched).toBe(1);
      expect(calibration.unavailable).toBe(1);
      expect(calibration).not.toHaveProperty('agreementRate');
      expect(calibration.note).toContain('样本不足');
      expect(calibration.note).toContain('未提升');
      expect(calibration.note).toContain('尚无可配对人工标注');
    });

    it('已提升样本在本次运行中没有结果时计入 unmatched，不静默计入', async () => {
      const { service, prisma } = makeService();
      stubDataset(prisma);
      stubSampleRun(prisma, [sampleResult('conv-1', 1, 'solved')]);
      prisma.aiEvalCase.findMany.mockResolvedValueOnce([
        { sourceConversationId: 'conv-1', sourceTurn: 1 },
        { sourceConversationId: 'conv-2', sourceTurn: 1 },
      ]);
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce([
        sampleAnnotation('conv-1', 1, 'solved'),
        sampleAnnotation('conv-2', 1, 'solved'),
      ]);

      const calibration = await service.getSampleCalibration();

      expect(calibration.n).toBe(1);
      expect(calibration.unmatched).toBe(1);
      expect(calibration.note).toContain('没有判分结果');
    });

    it('同一会话同一轮次多人标注只取最新一条', async () => {
      const { service, prisma } = makeService();
      stubDataset(prisma);
      stubSampleRun(prisma, [sampleResult('conv-1', 1, 'solved')]);
      prisma.aiEvalCase.findMany.mockResolvedValueOnce([
        { sourceConversationId: 'conv-1', sourceTurn: 1 },
      ]);
      prisma.aiEvalAnnotation.findMany.mockResolvedValueOnce([
        sampleAnnotation(
          'conv-1',
          1,
          'unsolved',
          new Date('2026-12-01T00:00:00Z'),
          'admin-old',
        ),
        sampleAnnotation(
          'conv-1',
          1,
          'solved',
          new Date('2026-12-10T00:00:00Z'),
          'admin-new',
        ),
      ]);

      const calibration = await service.getSampleCalibration();

      expect(calibration.n).toBe(1);
      expect(calibration.disagreements).toHaveLength(0);
    });

    it('显式 runId 只接受校准数据集的已完成 STORED 运行', async () => {
      const { service, prisma } = makeService();
      stubDataset(prisma);
      prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
        id: 'run-other',
        datasetId: 'ds-other',
        status: 'COMPLETED',
        mode: 'STORED',
        summary: { metricFamily: 'verdict3' },
        results: [],
      });

      await expect(
        service.getSampleCalibration({ runId: 'run-other' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.aiEvalRun.findFirst).not.toHaveBeenCalled();
    });

    it('显式 runId 不存在时 404，运行未完成时 400', async () => {
      const other = makeService();
      stubDataset(other.prisma);
      other.prisma.aiEvalRun.findUnique.mockResolvedValueOnce(null);
      await expect(
        other.service.getSampleCalibration({ runId: 'missing' }),
      ).rejects.toBeInstanceOf(NotFoundException);

      const running = makeService();
      stubDataset(running.prisma);
      running.prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
        id: 'run-running',
        datasetId: 'ds-cal',
        status: 'RUNNING',
        mode: 'STORED',
        summary: { metricFamily: 'verdict3' },
        results: [],
      });
      await expect(
        running.service.getSampleCalibration({ runId: 'run-running' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('数据库不可用时返回 503', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockRejectedValueOnce(
        new Error('connect ECONNREFUSED 127.0.0.1:5432'),
      );

      await expect(service.getSampleCalibration()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });
});

describe('AiEvalDatasetService advancePendingVerification', () => {
  function stubPendingRun(
    prisma: ReturnType<typeof makeService>['prisma'],
    results: Array<{
      caseId: string;
      verdict: string | null;
      judgeErrorKind?: string | null;
    }>,
  ) {
    (prisma as any).aiAnswerFeedback = {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
      id: 'run-1',
      mode: 'STORED',
      summary: { metricFamily: 'verdict3' },
    });
    prisma.aiEvalResult.findMany.mockResolvedValueOnce(
      results.map((item) => ({
        answerVerdict: null,
        judgeErrorKind: null,
        ...item,
      })),
    );
    prisma.aiEvalCase.findMany.mockResolvedValueOnce(
      results.map((item, index) => ({
        id: item.caseId,
        sourceFeedbackId: `fb-${index + 1}`,
      })),
    );
    return (prisma as any).aiAnswerFeedback;
  }

  it('待验用例判定通过：自动关闭并清掉回退时间', async () => {
    const { service, prisma } = makeService();
    const feedback = stubPendingRun(prisma, [
      { caseId: 'case-1', verdict: 'solved' },
      { caseId: 'case-2', verdict: 'unsolved' },
    ]);

    const result = await service.advancePendingVerification('run-1');

    expect(result).toEqual({ closed: 1, regressed: 1 });
    expect(feedback.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['fb-1'] },
        resolution: 'FIXED_PENDING_VERIFY',
      },
      data: {
        resolution: 'CLOSED',
        reviewStatus: 'REVIEWED',
        reviewedAt: expect.any(Date),
        regressedAt: null,
      },
    });
  });

  it('待验用例判定失败：打回 OPEN 并记回退时间', async () => {
    const { service, prisma } = makeService();
    const feedback = stubPendingRun(prisma, [
      { caseId: 'case-1', verdict: 'solved' },
      { caseId: 'case-2', verdict: 'unsolved' },
    ]);

    await service.advancePendingVerification('run-1');

    expect(feedback.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['fb-2'] },
        resolution: 'FIXED_PENDING_VERIFY',
      },
      data: {
        resolution: 'OPEN',
        reviewStatus: 'PENDING',
        reviewedBy: null,
        reviewedAt: null,
        regressedAt: expect.any(Date),
      },
    });
  });

  it('判官没给出结论时不推进状态，避免把故障当失败', async () => {
    const { service, prisma } = makeService();
    const feedback = stubPendingRun(prisma, [
      { caseId: 'case-1', verdict: null, judgeErrorKind: 'timeout' },
    ]);

    const result = await service.advancePendingVerification('run-1');

    expect(result).toEqual({ closed: 0, regressed: 0 });
    expect(feedback.updateMany).not.toHaveBeenCalled();
  });

  it('没有关联反馈的用例不写任何状态', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
      id: 'run-1',
      mode: 'STORED',
      summary: { metricFamily: 'verdict3' },
    });
    prisma.aiEvalResult.findMany.mockResolvedValueOnce([
      {
        caseId: 'case-1',
        verdict: 'solved',
        answerVerdict: null,
        judgeErrorKind: null,
      },
    ]);
    prisma.aiEvalCase.findMany.mockResolvedValueOnce([
      { id: 'case-1', sourceFeedbackId: null },
    ]);
    (prisma as any).aiAnswerFeedback = {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    };

    const result = await service.advancePendingVerification('run-1');

    expect(result).toEqual({ closed: 0, regressed: 0 });
    expect((prisma as any).aiAnswerFeedback.updateMany).not.toHaveBeenCalled();
  });
});

/**
 * 运行摘要的用量来源（eval-ingestion-hardening 5.2）
 *
 * 估算账本必须原样保留；真实账本按角色分账，来源用 real / mixed / estimated 三档，
 * 不可得调用单独计数——「没数据」不能被写成 0 token。
 */
describe('AiEvalDatasetService · 用量来源', () => {
  const judgeUsage = (overrides: Partial<Record<string, unknown>> = {}) => ({
    role: 'judge',
    calls: 1,
    measuredCalls: 1,
    unavailableCalls: 0,
    promptTokens: 100,
    completionTokens: 20,
    totalTokens: 120,
    ...overrides,
  });

  afterEach(() => {
    delete process.env.AI_EVAL_RUN_TOKEN_BUDGET;
  });

  it('真实：判官调用拿到 provider 用量 → source=real，按角色分账', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [makeCase('c1', 'q1', 'a1')]),
    );
    judge.judge.mockResolvedValue({
      ...verdictOf('solved'),
      usage: judgeUsage(),
    });

    await (service as any).executeRun('run-1');

    const usage = summaryOf(prisma).usage;
    expect(usage).toMatchObject({
      source: 'real',
      unavailableCalls: 0,
      // 已有真实样本，预算口径随之切到真实移动平均（5.4）。
      budgetBasis: 'real-ewma-v1',
      // 既有估算字段保持不变
      estimatedTokens: estimateEvalCaseTokens('q1', 'a1').totalTokens,
    });
    expect(usage.byRole.judge).toMatchObject({
      calls: 1,
      measuredCalls: 1,
      totalTokens: 120,
    });
    expect(usage.byRole.chat).toMatchObject({ calls: 0, totalTokens: 0 });
  });

  it('混合：判官有真实用量、聊天不可得 → source=mixed', async () => {
    const { service, prisma, judge, aiCustomer } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('LIVE', [makeCase('c1', 'q1', 'a1')]),
    );
    aiCustomer.testChat.mockImplementation(
      async (_q: string, _u: string, _d: boolean, _s: string, options: any) => {
        // provider 没回传 usage：调用照记，token 不可得。
        options?.usageCollector?.handleLLMEnd({
          generations: [[{ text: 'no usage' }]],
        });
        return { agentOutput: '实时回答' };
      },
    );
    judge.judge.mockResolvedValue({
      ...verdictOf('solved'),
      usage: judgeUsage(),
    });

    await (service as any).executeRun('run-1');

    const usage = summaryOf(prisma).usage;
    expect(usage.source).toBe('mixed');
    expect(usage.unavailableCalls).toBe(1);
    expect(usage.byRole.chat).toMatchObject({
      calls: 1,
      measuredCalls: 0,
      unavailableCalls: 1,
      totalTokens: 0,
    });
    expect(usage.byRole.judge.totalTokens).toBe(120);
  });

  it('不可得：所有调用都没有 usage → source=estimated，token 不补 0', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [makeCase('c1', 'q1', 'a1')]),
    );
    judge.judge.mockResolvedValue({
      ...verdictOf('solved'),
      usage: judgeUsage({
        measuredCalls: 0,
        unavailableCalls: 1,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      }),
    });

    await (service as any).executeRun('run-1');

    const usage = summaryOf(prisma).usage;
    expect(usage.source).toBe('estimated');
    expect(usage.unavailableCalls).toBe(1);
    expect(usage.byRole.judge).toMatchObject({
      calls: 1,
      measuredCalls: 0,
      unavailableCalls: 1,
      totalTokens: 0,
    });
  });

  it('取消：取消快照里也带真实用量账本', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(
        makeRun('STORED', [
          makeCase('c1', 'q1', 'a1'),
          makeCase('c2', 'q2', 'a2'),
        ]),
      )
      .mockResolvedValueOnce({ status: 'RUNNING' })
      .mockResolvedValueOnce({ status: 'CANCELLED' });
    judge.judge.mockResolvedValue({
      ...verdictOf('solved'),
      usage: judgeUsage({
        totalTokens: 42,
        promptTokens: 30,
        completionTokens: 12,
      }),
    });

    await (service as any).executeRun('run-1');

    const usage = summaryOf(prisma).usage;
    expect(summaryOf(prisma).cancelled).toBe(true);
    expect(usage).toMatchObject({
      source: 'real',
      budgetBasis: 'real-ewma-v1',
    });
    expect(usage.byRole.judge.totalTokens).toBe(42);
  });
});

/**
 * 摘要成本改走价目表（eval-ingestion-hardening 5.3）
 *
 * 真实用量按角色各自的模型取价；模型缺价且无全局回退时显式未配置。
 */
describe('AiEvalDatasetService · 成本按模型计价', () => {
  const judgeUsageOf = (promptTokens: number, completionTokens: number) => ({
    role: 'judge',
    calls: 1,
    measuredCalls: 1,
    unavailableCalls: 0,
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
  });

  beforeEach(() => {
    process.env.AI_EVAL_LIVE_USER_ID = 'eval-test-user';
    process.env.AI_LLM_TYPE = 'online';
    delete process.env.OLLAMA_MODEL;
    delete process.env.AI_EVAL_MODEL_PRICES;
    delete process.env.AI_PRICE_FX_JSON;
  });

  afterEach(() => {
    delete process.env.AI_LLM_TYPE;
    delete process.env.AI_PRICE_INPUT_PER_1M;
    delete process.env.AI_PRICE_OUTPUT_PER_1M;
  });

  it('判官真实用量按判官模型单价计价，优先于全局单价', async () => {
    process.env.AI_PRICE_INPUT_PER_1M = '3';
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [makeCase('c1', 'q1', 'a1')]),
    );
    judge.judge.mockResolvedValue({
      ...verdictOf('solved'),
      usage: judgeUsageOf(1_000_000, 0),
    });

    await service.executeRun('run-1');

    // llama-3.3-70b-versatile 输入 $0.59/1M；全局价 $3 不应覆盖模型价。
    expect(summaryOf(prisma).usage).toMatchObject({
      costConfigured: true,
      estimatedCostUsd: 0.59,
    });
  });

  it('聊天真实用量按聊天模型计价（deepseek-chat 输入+输出）', async () => {
    const { service, prisma, judge, aiCustomer } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('LIVE', [makeCase('c1', 'q1', 'a1')]),
    );
    aiCustomer.testChat.mockImplementation(
      async (_q: string, _u: string, _d: boolean, _s: string, options: any) => {
        options?.usageCollector?.handleLLMEnd({
          generations: [
            [
              {
                message: {
                  usage_metadata: {
                    input_tokens: 1_000_000,
                    output_tokens: 1_000_000,
                  },
                },
              },
            ],
          ],
        });
        return { agentOutput: '实时回答' };
      },
    );
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await service.executeRun('run-1');

    // deepseek-chat 输入 $0.27 + 输出 $1.10 = $1.37
    expect(summaryOf(prisma).usage).toMatchObject({
      costConfigured: true,
      estimatedCostUsd: 1.37,
    });
  });

  it('判官模型缺价且无全局价：显式未配置，不写 0 冒充已配置', async () => {
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      ...makeRun('STORED', [makeCase('c1', 'q1', 'a1')]),
      judgeModel: 'unknown-judge-model',
    });
    judge.judge.mockResolvedValue({
      ...verdictOf('solved'),
      usage: judgeUsageOf(10, 5),
    });

    await service.executeRun('run-1');

    expect(summaryOf(prisma).usage).toMatchObject({
      costConfigured: false,
      estimatedCostUsd: 0,
    });
  });
});

/**
 * 预算口径 real-ewma-v1（eval-ingestion-hardening 5.4）
 *
 * 首条没有真实样本只能用估算；此后用最近真实用量做指数移动平均 × 安全系数，
 * 与下一条估算取较大值。恰好等于阈值放行，阈值 <= 0 关闭护栏。
 */
describe('AiEvalDatasetService · 预算口径 real-ewma-v1', () => {
  const verdictWithUsage = (totalTokens: number) => ({
    ...verdictOf('solved'),
    usage: {
      role: 'judge',
      calls: 1,
      measuredCalls: 1,
      unavailableCalls: 0,
      promptTokens: totalTokens,
      completionTokens: 0,
      totalTokens,
    },
  });

  beforeEach(() => {
    process.env.AI_EVAL_LIVE_USER_ID = 'eval-test-user';
  });

  afterEach(() => {
    delete process.env.AI_EVAL_RUN_TOKEN_BUDGET;
  });

  it('首条没有真实样本：按估算拦下，口径记为 estimated-v1', async () => {
    const estimate = estimateEvalCaseTokens('q1', 'a1').totalTokens;
    process.env.AI_EVAL_RUN_TOKEN_BUDGET = String(estimate - 1);
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [makeCase('c1', 'q1', 'a1')]),
    );

    await service.executeRun('run-1');

    expect(judge.judge).not.toHaveBeenCalled();
    const summary = summaryOf(prisma);
    expect(summary.failureCategory).toBe('budget');
    expect(summary.usage).toMatchObject({
      exceeded: true,
      budgetBasis: 'estimated-v1',
    });
  });

  it('第二条起用真实用量的移动平均预测，并切换到 real-ewma-v1', async () => {
    // 估算 ~151；真实 3000；预测 = 3000 × 1.1 = 3300。
    process.env.AI_EVAL_RUN_TOKEN_BUDGET = '3200';
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [
        makeCase('c1', 'q1', 'a1'),
        makeCase('c2', 'q2', 'a2'),
      ]),
    );
    judge.judge.mockResolvedValue(verdictWithUsage(3000));

    await service.executeRun('run-1');

    expect(judge.judge).toHaveBeenCalledTimes(1);
    const summary = summaryOf(prisma);
    expect(summary.failureCategory).toBe('budget');
    expect(summary.usage).toMatchObject({
      exceeded: true,
      budgetBasis: 'real-ewma-v1',
    });
    expect(summary.usage.byRole.judge.totalTokens).toBe(3000);
  });

  it('累计用量恰好等于阈值时放行', async () => {
    const e1 = estimateEvalCaseTokens('q1', 'a1').totalTokens;
    const e2 = estimateEvalCaseTokens('q2', 'a2').totalTokens;
    process.env.AI_EVAL_RUN_TOKEN_BUDGET = String(e1 + e2);
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [
        makeCase('c1', 'q1', 'a1'),
        makeCase('c2', 'q2', 'a2'),
      ]),
    );
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await service.executeRun('run-1');

    expect(judge.judge).toHaveBeenCalledTimes(2);
    expect(summaryOf(prisma)).toMatchObject({ failureCategory: null });
    expect(summaryOf(prisma).usage).toMatchObject({ exceeded: false });
  });

  it('阈值 <= 0 关闭护栏：真实用量再大也不停', async () => {
    process.env.AI_EVAL_RUN_TOKEN_BUDGET = '0';
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [
        makeCase('c1', 'q1', 'a1'),
        makeCase('c2', 'q2', 'a2'),
      ]),
    );
    judge.judge.mockResolvedValue(verdictWithUsage(900_000));

    await service.executeRun('run-1');

    expect(judge.judge).toHaveBeenCalledTimes(2);
    expect(summaryOf(prisma).usage).toMatchObject({
      budget: 0,
      exceeded: false,
    });
  });

  it('没有真实样本时预测回退估算，口径保持 estimated-v1', async () => {
    const e1 = estimateEvalCaseTokens('q1', 'a1').totalTokens;
    const e2 = estimateEvalCaseTokens('q2', 'a2').totalTokens;
    process.env.AI_EVAL_RUN_TOKEN_BUDGET = String(e1 + e2 - 1);
    const { service, prisma, judge } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', [
        makeCase('c1', 'q1', 'a1'),
        makeCase('c2', 'q2', 'a2'),
      ]),
    );
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await service.executeRun('run-1');

    expect(judge.judge).toHaveBeenCalledTimes(1);
    expect(summaryOf(prisma).usage).toMatchObject({
      exceeded: true,
      budgetBasis: 'estimated-v1',
    });
  });
});

/**
 * 差异接口的可比性与抖动（eval-ingestion-hardening 6.2）
 *
 * 元数据不一致 → 只给原因不给数字；缺失只降级为警告。
 * 翻转率只在两次都拿到布尔结论的用例上计算，低样本显式标注。
 */
describe('AiEvalDatasetService · getRunDiff 可比性与抖动', () => {
  const extResult = (caseId: string, answerVerdict: string) => ({
    caseId,
    answerVerdict,
    verdict: null,
    judgeErrorKind: answerVerdict === 'judge_error' ? 'output_format' : null,
    actualAnswer: `答-${caseId}`,
    judgeInputHash: `hash-${caseId}`,
    case: { question: `问题-${caseId}` },
  });

  const runRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'run-3',
    datasetId: 'ds-1',
    baselineRunId: 'run-2',
    mode: 'EXTERNAL',
    status: 'COMPLETED',
    scope: 'full',
    judgeSpecVersion: 'task-judge-v2',
    datasetVersionId: 'dsv-3',
    variableMappingVersionId: 'mapv-3',
    datasetSnapshot: { hash: 'fp-1' },
    startedAt: new Date('2026-11-03T00:00:00Z'),
    summary: { metricFamily: 'answer_accuracy-v4', metricSpecVersion: '3' },
    results: [],
    ...overrides,
  });

  function stubRuns(
    prisma: ReturnType<typeof makeService>['prisma'],
    current: Record<string, unknown>,
    baseline: Record<string, unknown>,
  ) {
    prisma.aiEvalRun.findUnique
      .mockResolvedValueOnce(runRow(current))
      .mockResolvedValueOnce(
        runRow({ id: 'run-2', baselineRunId: null, ...baseline }),
      );
    prisma.aiEvalRun.findMany.mockResolvedValueOnce([]);
  }

  it('两端元数据齐全且一致时可比，并返回两端元数据与抖动块', async () => {
    const { service, prisma } = makeService();
    stubRuns(
      prisma,
      { results: [extResult('c1', 'incorrect')] },
      { results: [extResult('c1', 'correct')] },
    );

    const diff = await service.getRunDiff('run-3');

    expect(diff.comparable).toBe(true);
    expect(diff.incomparableReasons).toEqual([]);
    expect(diff.runs.current).toMatchObject({
      id: 'run-3',
      mode: 'EXTERNAL',
      scope: 'full',
      metricSpecVersion: '3',
      judgeSpecVersion: 'task-judge-v2',
      datasetVersionId: 'dsv-3',
      variableMappingVersionId: 'mapv-3',
      datasetHash: 'fp-1',
    });
    expect(diff.runs.baseline).toMatchObject({ id: 'run-2' });
    expect(diff.drift).toMatchObject({
      sample: 1,
      flips: 1,
      flipRate: 1,
      direction: { improved: 0, worsened: 1 },
      sameInput: true,
      judgeNondeterminismLikely: true,
      lowSample: true,
    });
    // 历史 v4 运行只读可查，不因新指标族存在而被重算或回写。
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
    expect(prisma.aiEvalRun.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    [
      'metricSpecVersion',
      {
        summary: { metricFamily: 'answer_accuracy-v4', metricSpecVersion: '4' },
      },
      'metricSpecVersion mismatch',
    ],
    [
      'judgeSpecVersion',
      { judgeSpecVersion: 'task-judge-v3' },
      'judgeSpecVersion mismatch',
    ],
    [
      'datasetSnapshot',
      { datasetSnapshot: { hash: 'fp-2' } },
      'datasetSnapshot.hash mismatch',
    ],
    ['scope', { scope: 'subset' }, 'scope mismatch'],
    ['mode', { mode: 'LIVE' }, 'mode mismatch'],
  ])(
    '%s 不一致时只给原因，不给差异数字',
    async (_label, baselineOverride, reason) => {
      const { service, prisma } = makeService();
      stubRuns(
        prisma,
        { results: [extResult('c1', 'incorrect')] },
        { results: [extResult('c1', 'correct')], ...(baselineOverride as any) },
      );

      const diff = await service.getRunDiff('run-3');

      expect(diff.comparable).toBe(false);
      expect(diff.incomparableReasons).toContain(reason);
      expect(diff.drift).toBeNull();
      expect(diff.counts).toBeNull();
      expect(diff.classes).toBeNull();
    },
  );

  it('v5 与历史 v4 比较拒绝相减并给可读原因，两端元数据仍可读', async () => {
    const { service, prisma } = makeService();
    stubRuns(
      prisma,
      {
        summary: { metricFamily: 'answer_accuracy-v5', metricSpecVersion: '7' },
        results: [extResult('c1', 'incorrect')],
      },
      {
        summary: { metricFamily: 'answer_accuracy-v4', metricSpecVersion: '6' },
        results: [extResult('c1', 'correct')],
      },
    );

    const diff = await service.getRunDiff('run-3');

    expect(diff.comparable).toBe(false);
    expect(diff.incomparableReasons).toEqual([
      'cross-family comparison: answer_accuracy-v5 vs answer_accuracy-v4',
    ]);
    expect(diff.drift).toBeNull();
    expect(diff.counts).toBeNull();
    expect(diff.classes).toBeNull();
    expect(diff.metricFamily).toBe('answer_accuracy-v5');
    expect(diff.runs.current).toMatchObject({
      id: 'run-3',
      metricFamily: 'answer_accuracy-v5',
      metricSpecVersion: '7',
    });
    expect(diff.runs.baseline).toMatchObject({
      id: 'run-2',
      metricFamily: 'answer_accuracy-v4',
      metricSpecVersion: '6',
    });
    expect(prisma.aiEvalRun.update).not.toHaveBeenCalled();
    expect(prisma.aiEvalRun.updateMany).not.toHaveBeenCalled();
  });

  it('requiredFacts 指纹不同拒绝相减并给可读原因', async () => {
    const { service, prisma } = makeService();
    const snapshot = (text: string) => ({
      hash: 'fp-1',
      cases: [
        {
          caseId: 'c1',
          requiredFacts: [
            {
              factId: 'f1',
              factText: text,
              sourceRefs: [{ docKey: 'refund-policy' }],
            },
          ],
        },
      ],
    });
    stubRuns(
      prisma,
      {
        datasetSnapshot: snapshot('新口径'),
        results: [extResult('c1', 'incorrect')],
      },
      {
        datasetSnapshot: snapshot('旧口径'),
        results: [extResult('c1', 'correct')],
      },
    );

    const diff = await service.getRunDiff('run-3');

    expect(diff.comparable).toBe(false);
    expect(diff.incomparableReasons).toContain(
      'requiredFacts fingerprint mismatch',
    );
    expect(diff.drift).toBeNull();
    expect(diff.counts).toBeNull();
    expect(diff.classes).toBeNull();
  });

  it('元数据缺失只降级为警告，仍给差异数字', async () => {
    const { service, prisma } = makeService();
    stubRuns(
      prisma,
      { results: [extResult('c1', 'incorrect')], judgeSpecVersion: null },
      {
        results: [extResult('c1', 'correct')],
        datasetSnapshot: null,
      },
    );

    const diff = await service.getRunDiff('run-3');

    expect(diff.comparable).toBe(true);
    expect(diff.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('judgeSpecVersion'),
        expect.stringContaining('datasetSnapshot.hash'),
      ]),
    );
    expect(diff.counts).toMatchObject({ newFailure: 1 });
  });

  it('空结果：样本为零，翻转率为 null 且标低样本', async () => {
    const { service, prisma } = makeService();
    stubRuns(prisma, { results: [] }, { results: [] });

    const diff = await service.getRunDiff('run-3');

    expect(diff.drift).toMatchObject({
      sample: 0,
      flips: 0,
      flipRate: null,
      direction: { improved: 0, worsened: 0 },
      lowSample: true,
    });
  });

  it('全未判定：样本为零，不计入翻转率', async () => {
    const { service, prisma } = makeService();
    stubRuns(
      prisma,
      { results: [extResult('c1', 'judge_error')] },
      { results: [extResult('c1', 'correct')] },
    );

    const diff = await service.getRunDiff('run-3');

    expect(diff.drift!.sample).toBe(0);
    expect(diff.drift!.flipRate).toBeNull();
    expect(diff.comparability).toMatchObject({ compared: 0, undecided: 1 });
  });

  it('基线缺该用例：计入 missingBaseline，不进入翻转样本', async () => {
    const { service, prisma } = makeService();
    stubRuns(
      prisma,
      { results: [extResult('c1', 'incorrect'), extResult('c2', 'correct')] },
      { results: [extResult('c1', 'correct')] },
    );

    const diff = await service.getRunDiff('run-3');

    expect(diff.comparability).toMatchObject({ missingBaseline: 1 });
    expect(diff.drift!.sample).toBe(1);
  });

  it('判官输入不同时，翻转不再归因于判官非确定性', async () => {
    const { service, prisma } = makeService();
    stubRuns(
      prisma,
      { results: [{ ...extResult('c1', 'incorrect'), judgeInputHash: 'h-a' }] },
      { results: [{ ...extResult('c1', 'correct'), judgeInputHash: 'h-b' }] },
    );

    const diff = await service.getRunDiff('run-3');

    expect(diff.drift!.flips).toBe(1);
    expect(diff.drift!.sameInput).toBe(false);
    expect(diff.drift!.judgeNondeterminismLikely).toBe(false);
  });
});

/**
 * 用例历史的可比性标注（eval-ingestion-hardening 6.3）
 *
 * 每个时间点都要说清算不算同口径，否则不同快照的用例会被串成一条翻转线。
 */
describe('AiEvalDatasetService · getCaseHistory 可比性标注', () => {
  const historyRun = (overrides: Record<string, unknown> = {}) => ({
    id: 'run-1',
    status: 'COMPLETED',
    mode: 'STORED',
    scope: 'full',
    judgeSpecVersion: 'task-judge-v2',
    datasetSnapshot: { hash: 'fp-1' },
    summary: { metricFamily: 'verdict3', metricSpecVersion: 'verdict3-1' },
    isBaseline: false,
    results: [
      {
        verdict: 'solved',
        answerVerdict: null,
        judgeErrorKind: null,
        score: 0.9,
        answerScore: null,
      },
    ],
    ...overrides,
  });

  function stubHistory(
    prisma: ReturnType<typeof makeService>['prisma'],
    reference: Record<string, unknown>,
    points: Record<string, unknown>[],
  ) {
    prisma.aiEvalRun.findUnique.mockResolvedValueOnce({
      id: 'run-3',
      datasetId: 'ds-1',
      mode: 'STORED',
      status: 'COMPLETED',
      scope: 'full',
      judgeSpecVersion: 'task-judge-v2',
      datasetSnapshot: { hash: 'fp-1' },
      summary: { metricFamily: 'verdict3', metricSpecVersion: 'verdict3-1' },
      ...reference,
    });
    prisma.aiEvalCase.findUnique.mockResolvedValueOnce({
      id: 'case-1',
      datasetId: 'ds-1',
      question: '怎么退款',
      tags: [],
      sourceFeedbackId: null,
    });
    prisma.aiEvalRun.findMany.mockResolvedValueOnce(points);
  }

  it('逐点标注可比性：快照不同的点给出原因', async () => {
    const { service, prisma } = makeService();
    stubHistory(prisma, {}, [
      historyRun({ id: 'run-1', datasetSnapshot: { hash: 'fp-2' } }),
      historyRun({ id: 'run-2' }),
    ]);

    const history = await service.getCaseHistory('run-3', 'case-1');

    expect(history.timeline[0].comparability).toEqual({
      comparable: false,
      reasons: ['datasetSnapshot.hash mismatch'],
    });
    expect(history.timeline[1].comparability).toEqual({
      comparable: true,
      reasons: [],
    });
  });

  it('运行中与失败的运行不进入时间线', async () => {
    const { service, prisma } = makeService();
    stubHistory(prisma, {}, [
      historyRun({ id: 'run-running', status: 'RUNNING' }),
      historyRun({ id: 'run-failed', status: 'FAILED' }),
      historyRun({ id: 'run-done' }),
    ]);

    const history = await service.getCaseHistory('run-3', 'case-1');

    expect(history.timeline.map((point) => point.runId)).toEqual(['run-done']);
  });
});

describe('getRunEvidence 版本清单接线', () => {
  it('返回 releaseManifest 与 releaseManifest 检查项', async () => {
    const { service, prisma, releaseManifest, corpusFingerprint } =
      makeService();
    corpusFingerprint.getCurrent.mockResolvedValue({
      fingerprint: 'fp-x',
      docs: [],
      pendingActivation: [],
      generatedAt: '2026-12-05T00:00:00.000Z',
    });
    prisma.aiEvalRun.findUnique.mockResolvedValue({
      id: 'run-1',
      status: 'COMPLETED',
      mode: 'EXTERNAL',
      scope: 'full',
      codeVersion: 'sha-x',
      judgeSpecVersion: 'v2',
      metricSpecVersion: '3',
      datasetSnapshot: { hash: 'dataset-1', cases: [] },
      knowledgeFingerprint: 'fp-x',
      knowledgeSnapshot: { stable: true, pendingActivation: [] },
      summary: { judgeErrorRate: 0, judgeAgreement: 1 },
      results: [],
    });
    releaseManifest.find.mockResolvedValue({
      env: 'test',
      codeSha: 'sha-x',
      status: 'COMPLETE',
      kbVer: 'fp-x',
      promptVer: 'pv-1',
      indexVer: computeIndexVersion([]),
      missing: [],
      sourceRunId: 'run-1',
      revision: 1,
      history: [],
      updatedAt: new Date('2026-12-05T00:00:00.000Z'),
    });
    releaseManifest.currentPromptVersion.mockResolvedValue('pv-1');

    const evidence = await service.getRunEvidence('run-1', 'ADMIN');

    expect(evidence.releaseManifest?.status).toBe('COMPLETE');
    expect(evidence.checks.map((item) => item.id)).toContain('releaseManifest');
  });

  it('无生效指派时完全走既有单判官路径，摘要不新增多判官键', async () => {
    const { service, prisma, judge, dispatch, assignments } = makeService();
    const cases = [makeCase('c1', '怎么退款', '历史回答')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    judge.judge.mockResolvedValue(verdictOf('solved'));
    dispatch.resolve.mockResolvedValue([]);

    await (service as any).executeRun('run-1');

    expect(assignments.run).not.toHaveBeenCalled();
    const summary = summaryOf(prisma);
    expect(summary).toMatchObject({ solved: 1, passRate: 1 });
    expect(summary).not.toHaveProperty('evaluatorStats');
    expect(summary).not.toHaveProperty('judgeModelAgreement');
  });

  it('两指派各调用一次判官并各写一条 EvalScore，主判官结论仍保留', async () => {
    const { service, prisma, judge, dispatch, assignments, scores } =
      makeService();
    const cases = [makeCase('c1', '怎么退款', '历史回答')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    judge.judge.mockResolvedValue(verdictOf('solved'));
    dispatch.resolve.mockResolvedValue([
      {
        ruleId: 'rule-1',
        ruleKey: 'multi-judge',
        ruleVersion: 1,
        status: 'dispatched',
        reason: null,
        appliedDelayMs: 0,
        assignments: [
          {
            assignmentId: 'asg-a',
            evaluatorVersionId: 'ver-a',
            evaluatorVersion: {
              id: 'ver-a',
              promptTemplate: 'prompt a',
              model: 'model-a',
              vendor: 'groq',
              modelParams: null,
              outputDefinition: { type: 'BOOLEAN' },
              variableMapping: null,
            },
          },
          {
            assignmentId: 'asg-b',
            evaluatorVersionId: 'ver-b',
            evaluatorVersion: {
              id: 'ver-b',
              promptTemplate: 'prompt b',
              model: 'model-b',
              vendor: 'groq',
              modelParams: null,
              outputDefinition: { type: 'BOOLEAN' },
              variableMapping: null,
            },
          },
        ],
      },
    ]);
    assignments.run.mockImplementation((input: any) =>
      Promise.resolve({
        status: 'scored',
        ruleId: input.ruleId,
        assignmentId: input.assignmentId,
        evaluatorVersionId: input.evaluatorVersion.id,
        scoreType: 'BOOLEAN',
        created: true,
        clamped: false,
      }),
    );
    scores.listForAgreement.mockResolvedValue([
      {
        caseId: 'c1',
        evaluatorVersionId: 'ver-a',
        scoreType: 'BOOLEAN',
        value: null,
        booleanValue: true,
        category: null,
        evaluatorVersion: { outputDefinition: { type: 'BOOLEAN' } },
      },
      {
        caseId: 'c1',
        evaluatorVersionId: 'ver-b',
        scoreType: 'BOOLEAN',
        value: null,
        booleanValue: true,
        category: null,
        evaluatorVersion: { outputDefinition: { type: 'BOOLEAN' } },
      },
    ]);

    await (service as any).executeRun('run-1');

    expect(assignments.run).toHaveBeenCalledTimes(2);
    expect(
      assignments.run.mock.calls.map((call: any) => call[0].assignmentId),
    ).toEqual(['asg-a', 'asg-b']);
    // 判官输入按内置 v5 映射装配：问题与回答都来自用例。
    expect(assignments.run.mock.calls[0][0].input).toContain('怎么退款');
    // 既有主判官结论照常写 AiEvalResult。
    expect(prisma.aiEvalResult.create.mock.calls[0][0].data).toMatchObject({
      verdict: 'solved',
    });
    const summary = summaryOf(prisma);
    expect(summary.passRate).toBe(1);
    expect(summary.evaluatorStats).toEqual([
      {
        evaluatorVersionId: 'ver-a',
        attempts: 1,
        success: 1,
        failed: 0,
        status: 'available',
      },
      {
        evaluatorVersionId: 'ver-b',
        attempts: 1,
        success: 1,
        failed: 0,
        status: 'available',
      },
    ]);
    // 一致率是派生只读字段，不改变 accuracy/passRate 与结果 verdict。
    expect(summary.judgeModelAgreement).toMatchObject({
      status: 'measured',
      value: 1,
      sampleSize: 1,
    });
  });

  it('某 evaluator 全部失败标 unavailable 且运行仍 COMPLETED', async () => {
    const { service, prisma, judge, dispatch, assignments, scores } =
      makeService();
    const cases = [makeCase('c1', '怎么退款', '历史回答')];
    prisma.aiEvalRun.findUnique.mockResolvedValue(makeRun('STORED', cases));
    judge.judge.mockResolvedValue(verdictOf('solved'));
    dispatch.resolve.mockResolvedValue([
      {
        ruleId: 'rule-1',
        ruleKey: 'multi-judge',
        ruleVersion: 1,
        status: 'dispatched',
        reason: null,
        appliedDelayMs: 0,
        assignments: [
          {
            assignmentId: 'asg-a',
            evaluatorVersionId: 'ver-a',
            evaluatorVersion: {
              id: 'ver-a',
              promptTemplate: 'prompt a',
              model: 'model-a',
              vendor: 'groq',
              modelParams: null,
              outputDefinition: { type: 'BOOLEAN' },
              variableMapping: null,
            },
          },
        ],
      },
    ]);
    assignments.run.mockResolvedValue({
      status: 'failed',
      ruleId: 'rule-1',
      assignmentId: 'asg-a',
      evaluatorVersionId: 'ver-a',
      kind: 'timeout',
      message: 'timeout',
      rawOutput: null,
      rawTruncated: false,
    });
    scores.listForAgreement.mockResolvedValue([]);

    await (service as any).executeRun('run-1');

    const summary = summaryOf(prisma);
    expect(summary.evaluatorStats[0]).toMatchObject({
      evaluatorVersionId: 'ver-a',
      attempts: 1,
      success: 0,
      failed: 1,
      failedKinds: { timeout: 1 },
      status: 'unavailable',
    });
    expect(summary.judgeModelAgreement).toEqual({
      status: 'not_computable',
      value: null,
      sampleSize: 0,
      evaluators: [],
    });
    const statuses = prisma.aiEvalRun.updateMany.mock.calls
      .map((call: any) => call[0]?.data?.status)
      .filter(Boolean);
    expect(statuses).toContain('COMPLETED');
  });

  it('v6 映射指派：LIVE 引用 chunk + golden 文档装配为角色证据输入', async () => {
    const rag = {
      getChunksByDocId: jest.fn(async (docId: string) =>
        docId === 'golden-doc'
          ? [
              {
                docId: 'golden-doc',
                chunkId: 'g1',
                title: '退款政策',
                content: 'golden 正文',
              },
            ]
          : [],
      ),
      getChunksByIds: jest.fn(async (chunkIds: string[]) =>
        chunkIds
          .filter((id) => id === 'c1')
          .map((id) => ({
            docId: 'cited-doc',
            chunkId: id,
            title: '帮助中心',
            content: 'cited 正文',
          })),
      ),
    };
    const { service, prisma, judge, aiCustomer, dispatch, assignments } =
      makeService({ rag });
    const baseCase = makeCase('c1', '怎么退款', '历史回答');
    const cases = [
      {
        ...baseCase,
        expected: ['golden-doc'],
        expectedAnswer: '退款 3–5 个工作日到账',
      },
    ];
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('LIVE', cases as any),
    );
    aiCustomer.testChat.mockResolvedValue({
      agentOutput: '实时回答：3–5 个工作日',
      sources: [
        {
          chunkId: 'c1',
          docId: 'cited-doc',
          documentId: 'cited-doc',
          title: '帮助中心',
          content: '不应直传正文',
        },
      ],
    });
    judge.judge.mockResolvedValue(verdictOf('solved'));
    dispatch.resolve.mockResolvedValue([
      {
        ruleId: 'rule-1',
        ruleKey: 'v6-judge',
        ruleVersion: 1,
        status: 'dispatched',
        reason: null,
        appliedDelayMs: 0,
        assignments: [
          {
            assignmentId: 'asg-v6',
            evaluatorVersionId: 'ver-v6',
            evaluatorVersion: {
              id: 'ver-v6',
              promptTemplate: 'prompt v6',
              model: 'model-a',
              vendor: 'groq',
              modelParams: null,
              outputDefinition: { type: 'BOOLEAN' },
              variableMapping: BUILTIN_JUDGE_INPUT_MAPPING_V6,
            },
          },
        ],
      },
    ]);
    assignments.run.mockResolvedValue({
      status: 'scored',
      ruleId: 'rule-1',
      assignmentId: 'asg-v6',
      evaluatorVersionId: 'ver-v6',
      scoreType: 'BOOLEAN',
      created: true,
      clamped: false,
    });
    (prisma as any).evalScore.findMany.mockResolvedValue([]);

    await (service as any).executeRun('run-1');

    expect(rag.getChunksByDocId).toHaveBeenCalledWith('golden-doc');
    expect(rag.getChunksByIds).toHaveBeenCalledWith(['c1']);
    const input = assignments.run.mock.calls[0][0].input as string;
    expect(input).toContain('EXPECTED_ANSWER:');
    expect(input).toContain('退款 3–5 个工作日到账');
    expect(input).toContain('REFERENCE_SOURCES:');
    expect(input).toContain('[GOLDEN docId=golden-doc chunkId=g1]');
    expect(input).toContain('golden 正文');
    expect(input).toContain('CITED_SOURCES:');
    expect(input).toContain('[CITED docId=cited-doc chunkId=c1]');
    expect(input).toContain('cited 正文');
    expect(input).not.toContain('不应直传正文');
    expect(summaryOf(prisma).evaluatorStats).toEqual([
      {
        evaluatorVersionId: 'ver-v6',
        attempts: 1,
        success: 1,
        failed: 0,
        status: 'available',
      },
    ]);
  });

  it('v6 映射指派：golden 不可用时跳过判定并记 evidence_unavailable', async () => {
    const rag = {
      getChunksByDocId: jest.fn(async () => []),
      getChunksByIds: jest.fn(async () => []),
    };
    const { service, prisma, judge, dispatch, assignments } = makeService({
      rag,
    });
    const cases = [
      {
        ...makeCase('c1', '怎么退款', '历史回答'),
        expected: ['missing-golden'],
        expectedAnswer: '退款 3–5 个工作日到账',
      },
    ];
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', cases as any),
    );
    judge.judge.mockResolvedValue(verdictOf('solved'));
    dispatch.resolve.mockResolvedValue([
      {
        ruleId: 'rule-1',
        ruleKey: 'v6-judge',
        ruleVersion: 1,
        status: 'dispatched',
        reason: null,
        appliedDelayMs: 0,
        assignments: [
          {
            assignmentId: 'asg-v6',
            evaluatorVersionId: 'ver-v6',
            evaluatorVersion: {
              id: 'ver-v6',
              promptTemplate: 'prompt v6',
              model: 'model-a',
              vendor: 'groq',
              modelParams: null,
              outputDefinition: { type: 'BOOLEAN' },
              variableMapping: BUILTIN_JUDGE_INPUT_MAPPING_V6,
            },
          },
        ],
      },
    ]);

    await (service as any).executeRun('run-1');

    expect(assignments.run).not.toHaveBeenCalled();
    expect(summaryOf(prisma).evaluatorStats).toEqual([
      {
        evaluatorVersionId: 'ver-v6',
        attempts: 1,
        success: 0,
        failed: 1,
        failedKinds: { evidence_unavailable: 1 },
        status: 'unavailable',
      },
    ]);
  });

  it('v8 映射指派：缺 requiredFacts 时零判官调用并记 missing_reference', async () => {
    const { service, prisma, judge, dispatch, assignments } = makeService();
    const cases = [
      {
        ...makeCase('c1', '怎么退款', '历史回答'),
        expected: ['golden-doc'],
        expectedAnswer: '退款 3–5 个工作日到账',
        requiredFacts: [],
      },
    ];
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('STORED', cases as any),
    );
    judge.judge.mockResolvedValue(verdictOf('solved'));
    dispatch.resolve.mockResolvedValue([
      {
        ruleId: 'rule-1',
        ruleKey: 'v8-judge',
        ruleVersion: 1,
        status: 'dispatched',
        reason: null,
        appliedDelayMs: 0,
        assignments: [
          {
            assignmentId: 'asg-v8',
            evaluatorVersionId: 'ver-v8',
            evaluatorVersion: {
              id: 'ver-v8',
              promptTemplate: 'prompt v8',
              model: 'model-a',
              vendor: 'groq',
              modelParams: null,
              outputDefinition: { type: 'BOOLEAN' },
              variableMapping: BUILTIN_JUDGE_INPUT_MAPPING_V8,
            },
          },
        ],
      },
    ]);

    await (service as any).executeRun('run-1');

    expect(assignments.run).not.toHaveBeenCalled();
    expect(summaryOf(prisma).evaluatorStats).toEqual([
      {
        evaluatorVersionId: 'ver-v8',
        attempts: 1,
        success: 0,
        failed: 1,
        failedKinds: { missing_reference: 1 },
        status: 'unavailable',
      },
    ]);
  });
});

describe('AiEvalDatasetService · LIVE 评测用户来源', () => {
  afterEach(() => {
    delete process.env.AI_EVAL_LIVE_USER_ID;
    setAiConfigRuntime(null);
  });

  it('环境变量缺失时从配置中心读取并用于真实调用', async () => {
    delete process.env.AI_EVAL_LIVE_USER_ID;
    setAiConfigRuntime({
      getEntrySync: (key: string) =>
        key === 'eval.liveUserId'
          ? {
              key,
              value: 'cfg-live-user',
              version: 3,
              source: 'db' as const,
              stale: false,
              highRisk: false,
              appliesAt: 'runtime' as const,
              fetchedAt: 1,
            }
          : undefined,
    });

    const { service, prisma, judge, aiCustomer } = makeService();
    prisma.aiEvalRun.findUnique.mockResolvedValue(
      makeRun('LIVE', [makeCase('c1', '怎么退款', '旧的历史回答')]),
    );
    aiCustomer.testChat.mockResolvedValue({
      agentOutput: '实时回答：请点申请退款',
    });
    judge.judge.mockResolvedValue(verdictOf('solved'));

    await (service as any).executeRun('run-1');

    expect(aiCustomer.testChat).toHaveBeenCalledWith(
      '怎么退款',
      'cfg-live-user',
      false,
      expect.stringContaining('eval-run-1-c1'),
      expect.any(Object),
    );
  });

  it('配置中心与环境变量都为空时拒绝启动 LIVE，并提示配置位置', async () => {
    delete process.env.AI_EVAL_LIVE_USER_ID;
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      cases: [makeCase('c1', 'q1', 'a1')],
    });

    await expect(
      service.startRun('ds-1', 'admin-1', { mode: 'LIVE' }),
    ).rejects.toThrow(/eval\.liveUserId/);
    expect(prisma.aiEvalRun.create).not.toHaveBeenCalled();
  });

  describe('公共契约 externalKey 与结构化校验', () => {
    it('addCases 缺省生成 manual:<uuid> 并写入历史行', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique
        .mockResolvedValueOnce({ id: 'ds-1', name: 'qa', inputSchema: null })
        .mockResolvedValueOnce({
          id: 'ds-1',
          cases: [],
          runs: [],
          _count: { cases: 1, runs: 0 },
        });
      prisma.aiEvalCase.findMany.mockResolvedValue([]);

      await service.addCases('ds-1', {
        cases: [{ question: '怎么退款', answer: '订单页申请' }],
      });

      const data = prisma.aiEvalCase.createMany.mock.calls[0][0].data[0];
      expect(data.externalKey).toMatch(/^manual:[0-9a-f-]{36}$/);
    });

    it('updateCase 不改变已有 externalKey', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockImplementation((args: any) =>
        Promise.resolve(
          args?.select
            ? { id: 'ds-1', name: 'qa', inputSchema: null }
            : {
                id: 'ds-1',
                cases: [],
                runs: [],
                _count: { cases: 1, runs: 0 },
              },
        ),
      );
      prisma.aiEvalCase.findUnique.mockResolvedValue({
        id: 'case-1',
        datasetId: 'ds-1',
        externalKey: 'manual:keep-me',
        question: '怎么退款',
        answer: '旧答案',
        expect: {},
        expected: null,
        expectedAnswer: null,
        metadata: null,
        tags: [],
        version: 1,
      });

      await service.updateCase('ds-1', 'case-1', { answer: '新答案' });

      const data = prisma.aiEvalCase.update.mock.calls[0][0].data;
      expect(data).not.toHaveProperty('externalKey');
    });

    it('importCases 缺省 externalKey 按规范化题干生成 auto hash，重复导入幂等', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'golden',
        inputSchema: {
          fields: { question: { type: 'string', required: true } },
        },
      });
      prisma.aiEvalCase.findUnique.mockResolvedValue(null);
      prisma.aiEvalCase.create.mockImplementation(({ data }: any) =>
        Promise.resolve({
          id: 'case-new',
          version: 1,
          createdAt: new Date('2026-12-12T00:00:00Z'),
          ...data,
        }),
      );

      await service.importCases('ds-1', {
        cases: [{ question: '  REFUND Policy ' }],
      });

      const key =
        prisma.aiEvalCase.findUnique.mock.calls[0][0].where
          .datasetId_externalKey.externalKey;
      expect(key).toMatch(/^auto:[0-9a-f]{16}$/);
      expect(prisma.aiEvalCase.create.mock.calls[0][0].data.externalKey).toBe(
        key,
      );

      await service.importCases('ds-1', {
        cases: [{ question: 'refund   policy' }],
      });
      const secondKey =
        prisma.aiEvalCase.findUnique.mock.calls[1][0].where
          .datasetId_externalKey.externalKey;
      expect(secondKey).toBe(key);
    });

    it('addCases 同批重复显式 externalKey 被跳过', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique
        .mockResolvedValueOnce({ id: 'ds-1', name: 'qa', inputSchema: null })
        .mockResolvedValueOnce({
          id: 'ds-1',
          cases: [],
          runs: [],
          _count: { cases: 1, runs: 0 },
        });
      prisma.aiEvalCase.findMany.mockResolvedValue([]);

      const result = await service.addCases('ds-1', {
        cases: [
          { externalKey: 'k-1', question: '问题一', answer: 'a' },
          { externalKey: 'k-1', question: '问题二', answer: 'b' },
        ],
      });

      expect(prisma.aiEvalCase.createMany.mock.calls[0][0].data).toHaveLength(
        1,
      );
      expect(result.skipped).toEqual([
        { question: '问题二', reason: 'DUPLICATE_EXTERNAL_KEY' },
      ]);
    });

    it('addCases 校验 metadata 嵌套字段并给出路径与错误码', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'qa',
        inputSchema: {
          fields: {
            question: { type: 'string', required: true },
            metadata: {
              type: 'object',
              properties: {
                turns: {
                  type: 'array',
                  maxItems: 1,
                  items: {
                    type: 'object',
                    properties: { role: { type: 'string', required: true } },
                  },
                },
              },
            },
          },
        },
      });

      let error: any;
      try {
        await service.addCases('ds-1', {
          cases: [
            {
              question: 'q',
              answer: 'a',
              metadata: { turns: [{ role: 'user' }, { role: 'assistant' }] },
            },
          ],
        });
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse().issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: 'metadata.turns',
            code: 'max_items',
          }),
        ]),
      );
      expect(prisma.aiEvalCase.createMany).not.toHaveBeenCalled();
    });
  });

  describe('治理元数据与冻结保护', () => {
    const frozen = { frozen: true };

    it('冻结集拒绝 schema/描述修改且不写库', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'docs',
        metadata: frozen,
      });

      await expect(
        service.updateDataset('ds-1', { description: 'x' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.aiEvalDataset.update).not.toHaveBeenCalled();
    });

    it('冻结集拒绝新增用例且不写库', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'docs',
        inputSchema: null,
        metadata: frozen,
      });

      await expect(
        service.addCases('ds-1', { cases: [{ question: 'q', answer: 'a' }] }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.aiEvalCase.createMany).not.toHaveBeenCalled();
    });

    it('冻结集拒绝导入用例且不写库', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'docs',
        inputSchema: null,
        metadata: { status: 'frozen' },
      });

      await expect(
        service.importCases('ds-1', { cases: [{ question: 'q' }] }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.aiEvalCase.create).not.toHaveBeenCalled();
    });

    it('冻结集拒绝编辑用例且不写库', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        name: 'docs',
        inputSchema: null,
        metadata: frozen,
      });

      await expect(
        service.updateCase('ds-1', 'case-1', { answer: 'new' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.aiEvalCase.findUnique).not.toHaveBeenCalled();
      expect(prisma.aiEvalCase.update).not.toHaveBeenCalled();
    });

    it('冻结集拒绝软删用例且不写库', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalCase.findUnique.mockResolvedValue({
        id: 'case-1',
        datasetId: 'ds-1',
        isDeleted: false,
        version: 1,
      });
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        name: 'docs',
        metadata: frozen,
      });

      await expect(service.deleteCase('ds-1', 'case-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.aiEvalCase.update).not.toHaveBeenCalled();
    });

    it('冻结集拒绝恢复用例且不写库', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalCase.findUnique.mockResolvedValue({
        id: 'case-1',
        datasetId: 'ds-1',
        isDeleted: true,
        version: 1,
      });
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        name: 'docs',
        metadata: { frozen: true, status: 'active' },
      });

      await expect(
        service.restoreCase('ds-1', 'case-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.aiEvalCase.update).not.toHaveBeenCalled();
    });

    it('列表输出治理分组与 e2e 系统集标识', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findMany.mockResolvedValue([
        {
          id: 'ds-1',
          name: 'golden-kb',
          metadata: { canonicalFor: 'rag-e2e', purpose: 'rag' },
          _count: { cases: 195, runs: 3 },
        },
        {
          id: 'ds-2',
          name: 'intent-holdout',
          metadata: { frozen: true },
          _count: { cases: 50, runs: 1 },
        },
        {
          id: 'ds-3',
          name: 'e2e:abc',
          metadata: null,
          _count: { cases: 1, runs: 0 },
        },
      ]);

      const rows = await service.listDatasets();
      expect(rows.map((r: any) => r.governance.category)).toEqual([
        'canonical',
        'frozen',
        'system',
      ]);
      expect(rows[2].metadata.system).toBe(true);
      expect(rows[0].governance.canonicalFor).toBe('rag-e2e');
    });

    it('更新治理元数据保留未知键并写状态审计', async () => {
      const { service, prisma, audit } = makeService();
      prisma.aiEvalDataset.findUnique.mockResolvedValue({
        id: 'ds-1',
        name: 'intent-holdout',
        metadata: { custom: 'keep', owner: 'qa' },
      });
      prisma.aiEvalDataset.update.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: 'ds-1', name: 'intent-holdout', ...data }),
      );

      const updated = await service.updateDatasetMetadata(
        'ds-1',
        { status: 'frozen', reason: '冻结留出集' },
        'admin-1',
      );

      expect(updated.metadata).toMatchObject({
        custom: 'keep',
        owner: 'qa',
        status: 'frozen',
        frozen: true,
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          target: 'ds-1',
          to: 'frozen',
          reason: '冻结留出集',
        }),
      );
    });
  });

  describe('克隆数据集', () => {
    function source(metadata: unknown = null) {
      return {
        id: 'src-1',
        name: 'golden-kb',
        description: '源描述',
        inputSchema: {
          fields: { question: { type: 'string', required: true } },
        },
        expectedOutputSchema: { fields: { answer: { type: 'string' } } },
        metadata,
        activeVersionId: 'dv-1',
      };
    }

    function wireClone(
      prisma: any,
      datasetVersions: any,
      meta: unknown = null,
    ) {
      prisma.aiEvalDataset.findUnique
        .mockResolvedValueOnce(source(meta))
        .mockResolvedValueOnce(null);
      datasetVersions.readPinnedCases.mockResolvedValue([
        {
          caseId: 'case-1',
          caseVersion: 2,
          question: '怎么退款',
          answer: '订单页申请',
          expect: { mustMention: ['退款'] },
          tags: ['rag'],
          expected: ['refund-policy'],
          expectedAnswer: '7 天无理由退款',
          metadata: { domain: 'refund', extra: 'kept' },
        },
      ]);
      prisma.aiEvalCase.findMany.mockResolvedValue([
        { id: 'case-1', externalKey: 'k-1', source: 'import' },
      ]);
      prisma.aiEvalDataset.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: 'new-1', ...data, createdAt: new Date() }),
      );
      prisma.aiEvalCase.create.mockImplementation(({ data }: any) =>
        Promise.resolve({
          id: 'new-case-1',
          version: 1,
          createdAt: new Date('2026-12-16T00:00:00Z'),
          ...data,
        }),
      );
    }

    it('复制 schema 与激活版本用例到新的可写数据集，不改源集', async () => {
      const { service, prisma, datasetVersions } = makeService();
      wireClone(prisma, datasetVersions);

      const result = await service.cloneDataset('src-1', {
        name: 'golden-kb-copy',
        purpose: 'rag',
        owner: 'qa',
        createdBy: 'admin-1',
      });

      expect(result).toMatchObject({
        id: 'new-1',
        name: 'golden-kb-copy',
        copiedCases: 1,
      });
      const createdData = prisma.aiEvalDataset.create.mock.calls[0][0].data;
      expect(createdData.inputSchema).toEqual(source().inputSchema);
      expect(createdData.metadata).toMatchObject({
        purpose: 'rag',
        owner: 'qa',
        status: 'active',
        frozen: false,
        system: false,
      });
      expect(prisma.aiEvalCase.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          datasetId: 'new-1',
          externalKey: 'k-1',
          question: '怎么退款',
          answer: '订单页申请',
          expect: { mustMention: ['退款'] },
          tags: ['rag'],
          expected: ['refund-policy'],
          expectedAnswer: '7 天无理由退款',
          metadata: { domain: 'refund', extra: 'kept' },
        }),
      });
      expect(prisma.aiEvalCaseVersion.create).toHaveBeenCalled();
      expect(prisma.aiEvalDataset.update).not.toHaveBeenCalled();
    });

    it('冻结源集可克隆，新数据集为可写且不带冻结/主集标识', async () => {
      const { service, prisma, datasetVersions } = makeService();
      wireClone(prisma, datasetVersions, {
        frozen: true,
        status: 'frozen',
        canonicalFor: 'rag-e2e',
      });

      const result = await service.cloneDataset('src-1', {
        name: 'holder-copy',
        owner: 'qa',
      });

      expect(result.metadata).toMatchObject({
        status: 'active',
        frozen: false,
      });
      expect((result.metadata as any).canonicalFor).toBeUndefined();
    });

    it('目标名称已存在返回 409 且不创建', async () => {
      const { service, prisma } = makeService();
      prisma.aiEvalDataset.findUnique
        .mockResolvedValueOnce(source())
        .mockResolvedValueOnce({ id: 'other' });

      await expect(
        service.cloneDataset('src-1', { name: 'golden-kb' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.aiEvalDataset.create).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });
});

describe('AiEvalDatasetService · 预校验与草稿差异', () => {
  const schema = {
    fields: {
      question: { type: 'string', required: true },
      expectedAnswer: { type: 'string', maxLength: 10 },
      metadata: {
        type: 'object',
        additionalProperties: false,
        properties: { domain: { type: 'string' } },
      },
    },
  };

  function wirePrecheck(
    prisma: any,
    options: {
      existingCases?: any[];
      otherCases?: any[];
      otherDatasets?: any[];
      metadata?: unknown;
      name?: string;
    } = {},
  ) {
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      name: options.name ?? 'golden',
      metadata: options.metadata ?? null,
      inputSchema: schema,
    });
    prisma.aiEvalCase.findMany
      .mockResolvedValueOnce(options.existingCases ?? [])
      .mockResolvedValueOnce(options.otherCases ?? []);
    prisma.aiEvalDataset.findMany.mockResolvedValue(
      options.otherDatasets ?? [],
    );
  }

  it('预校验返回行号/路径/错误码/中文原因、新增/更新/跳过预估与重复警告', async () => {
    const { service, prisma, audit } = makeService();
    wirePrecheck(prisma, {
      existingCases: [
        {
          id: 'case-1',
          externalKey: 'k-1',
          question: '怎么退款',
          answer: '',
          expect: {},
          expected: null,
          expectedAnswer: '7 天无理由退款',
          metadata: null,
          tags: [],
          isDeleted: false,
        },
        {
          id: 'case-upd',
          externalKey: 'k-upd',
          question: '旧题',
          answer: '',
          expect: {},
          expected: null,
          expectedAnswer: '旧答案',
          metadata: null,
          tags: [],
          isDeleted: false,
        },
      ],
      otherCases: [
        { question: '停机时间', datasetId: 'holdout-1' },
        { question: '其他集题目', datasetId: 'other-1' },
      ],
      otherDatasets: [
        {
          id: 'holdout-1',
          name: 'intent-holdout',
          metadata: { status: 'frozen' },
        },
        { id: 'other-1', name: 'intent-golden', metadata: null },
      ],
    });

    const result = await service.precheckImport('ds-1', [
      {
        externalKey: 'k-1',
        question: '怎么退款',
        expectedAnswer: '7 天无理由退款',
      },
      { externalKey: 'k-new', question: '怎么退货', expectedAnswer: 'ok' },
      { externalKey: 'k-hold', question: ' 停机时间 ' },
      { externalKey: 'k-cross', question: '其他集题目' },
      { externalKey: 'k-dup-q', question: '怎么退款 ' },
      {
        externalKey: 'k-upd',
        question: '旧题',
        expectedAnswer: '新答案',
      },
      { externalKey: 'k-2', question: '怎么退货', expectedAnswer: 'x' },
      { question: '', expectedAnswer: 'x' },
      {
        externalKey: 'k-bad-meta',
        question: '题',
        metadata: { unknownKey: 1 },
      },
    ]);

    expect(result.total).toBe(9);
    expect(result.validCount).toBe(7);
    expect(result.summary).toEqual({
      willCreate: 5,
      willUpdate: 1,
      willSkip: 1,
    });
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          row: 8,
          path: 'question',
          code: 'required',
          message: expect.any(String),
        }),
        expect.objectContaining({
          row: 9,
          path: 'metadata.unknownKey',
          code: 'unknown_field',
        }),
      ]),
    );
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          row: 3,
          code: 'HOLDOUT_LEAK',
          severity: 'blocking',
          datasetName: 'intent-holdout',
        }),
        expect.objectContaining({
          row: 4,
          code: 'CROSS_DATASET_DUPLICATE',
          severity: 'warning',
        }),
        expect.objectContaining({
          row: 5,
          code: 'DUPLICATE_IN_DATASET_QUESTION',
        }),
        expect.objectContaining({
          row: 7,
          code: 'DUPLICATE_IN_BATCH_QUESTION',
        }),
      ]),
    );
    // 只读：不写业务数据、不写审计。
    expect(prisma.aiEvalCase.create).not.toHaveBeenCalled();
    expect(prisma.aiEvalCase.createMany).not.toHaveBeenCalled();
    expect(prisma.aiEvalCase.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('留出集命中的阻断级警告经显式放行降级为 warning', async () => {
    const { service, prisma } = makeService();
    wirePrecheck(prisma, {
      otherCases: [{ question: '停机时间', datasetId: 'holdout-1' }],
      otherDatasets: [
        { id: 'holdout-1', name: 'intent-holdout', metadata: { frozen: true } },
      ],
    });

    const result = await service.precheckImport(
      'ds-1',
      [{ externalKey: 'k-1', question: '停机时间' }],
      { sourceFormat: 'csv', allowHoldoutLeak: true },
    );

    expect(result.sourceFormat).toBe('csv');
    expect(result.warnings[0]).toMatchObject({
      code: 'HOLDOUT_LEAK',
      severity: 'warning',
    });
  });

  it('同批重复 externalKey 标记跳过，不重复创建', async () => {
    const { service, prisma } = makeService();
    wirePrecheck(prisma);

    const result = await service.precheckImport('ds-1', [
      { externalKey: 'k-1', question: '题一' },
      { externalKey: 'k-1', question: '题二' },
    ]);

    expect(result.summary).toEqual({
      willCreate: 1,
      willUpdate: 0,
      willSkip: 1,
    });
    expect(result.warnings).toEqual([
      expect.objectContaining({
        row: 2,
        code: 'DUPLICATE_EXTERNAL_KEY',
      }),
    ]);
  });

  it('预校验与提交管线对同一批行给出一致的错误与新增预估', async () => {
    const rows = [
      { externalKey: 'k-ok', question: '有效题', expectedAnswer: 'ok' },
      { externalKey: 'k-bad', question: '', expectedAnswer: 'too-long-value' },
    ];
    const pre = makeService();
    wirePrecheck(pre.prisma);
    const preview = await pre.service.precheckImport('ds-1', rows);

    const commit = makeService();
    wirePrecheck(commit.prisma);
    commit.prisma.aiEvalCase.findUnique.mockResolvedValue(null);
    commit.prisma.aiEvalCase.create.mockImplementation(({ data }: any) =>
      Promise.resolve({
        id: 'case-new',
        version: 1,
        createdAt: new Date(),
        ...data,
      }),
    );
    commit.prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      name: 'golden',
      metadata: null,
      inputSchema: schema,
    });
    commit.prisma.aiEvalCase.findMany.mockResolvedValue([]);
    commit.prisma.aiEvalDataset.update.mockResolvedValue({
      id: 'ds-1',
      name: 'golden',
      metadata: null,
      cases: [],
      runs: [],
      _count: { cases: 0, runs: 0 },
    });

    const submitted = await commit.service.importCases('ds-1', { cases: rows });
    // 预校验报错的行集合与提交失败的行号/路径应一致。
    expect(submitted.created).toBe(preview.summary.willCreate);
    expect(submitted.failed.map((item: any) => item.index)).toEqual([
      ...new Set(preview.errors.map((item: any) => item.row - 1)),
    ]);
    expect((submitted.failed[0] as any).issues[0]).toMatchObject({
      path: preview.errors[0].path,
      code: preview.errors[0].code,
    });
  });

  it('部分失败后重试幂等：修正后只补建失败行，不重复创建已成功行', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      name: 'golden',
      metadata: null,
      inputSchema: schema,
    });
    const createdRows: any[] = [];
    prisma.aiEvalCase.findUnique.mockImplementation(({ where }: any) => {
      const key = where.datasetId_externalKey.externalKey;
      return Promise.resolve(
        createdRows.find((row) => row.externalKey === key) ?? null,
      );
    });
    prisma.aiEvalCase.create.mockImplementation(({ data }: any) => {
      const row = {
        id: `case-${createdRows.length + 1}`,
        version: 1,
        createdAt: new Date(),
        ...data,
      };
      createdRows.push(row);
      return Promise.resolve(row);
    });
    prisma.aiEvalDataset.update.mockResolvedValue({
      id: 'ds-1',
      name: 'golden',
      metadata: null,
      cases: [],
      runs: [],
      _count: { cases: 0, runs: 0 },
    });

    const first = await service.importCases('ds-1', {
      cases: [
        { externalKey: 'k-1', question: '题一', expectedAnswer: 'ok' },
        { externalKey: 'k-2', question: '', expectedAnswer: 'bad' },
      ],
    });
    expect(first).toMatchObject({ created: 1, updated: 0 });
    expect(first.failed).toHaveLength(1);

    const retry = await service.importCases('ds-1', {
      cases: [
        { externalKey: 'k-1', question: '题一', expectedAnswer: 'ok' },
        { externalKey: 'k-2', question: '修正后题二', expectedAnswer: 'ok' },
      ],
    });
    expect(retry).toMatchObject({ created: 1, updated: 0 });
    expect(retry.skipped).toEqual([
      { externalKey: 'k-1', reason: 'UNCHANGED' },
    ]);
    expect(retry.failed).toEqual([]);
    expect(createdRows).toHaveLength(2);
  });

  it('草稿差异：空草稿无未发布变化', async () => {
    const { service, prisma, datasetVersions } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      activeVersionId: 'dv-1',
    });
    datasetVersions.readPinnedCases.mockResolvedValue([]);
    prisma.aiEvalCase.findMany.mockResolvedValue([]);

    const result = await service.getDatasetDraftDiff('ds-1');

    expect(result).toMatchObject({
      activeVersionId: 'dv-1',
      hasUnpublishedChanges: false,
      unpublishedCount: 0,
      added: [],
      modified: [],
      removed: [],
      unchanged: 0,
    });
  });

  it('草稿差异：相对激活版本给出新增/修改/删除与字段级变化', async () => {
    const { service, prisma, datasetVersions } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      activeVersionId: 'dv-2',
    });
    datasetVersions.readPinnedCases.mockResolvedValue([
      {
        caseId: 'a',
        caseVersion: 1,
        question: 'A',
        answer: 'a',
        expect: {},
        tags: [],
        expected: null,
        expectedAnswer: null,
        metadata: null,
      },
      {
        caseId: 'b',
        caseVersion: 1,
        question: 'B',
        answer: 'b',
        expect: {},
        tags: [],
        expected: null,
        expectedAnswer: null,
        metadata: null,
      },
      {
        caseId: 'c',
        caseVersion: 1,
        question: 'C',
        answer: 'c',
        expect: {},
        tags: [],
        expected: null,
        expectedAnswer: null,
        metadata: null,
      },
    ]);
    prisma.aiEvalCase.findMany.mockResolvedValue([
      {
        id: 'a',
        externalKey: 'ka',
        isDeleted: false,
        version: 1,
        question: 'A',
        answer: 'a',
        expect: {},
        tags: [],
        expected: null,
        expectedAnswer: null,
        metadata: null,
      },
      {
        id: 'b',
        externalKey: 'kb',
        isDeleted: false,
        version: 2,
        question: 'B',
        answer: 'b2',
        expect: {},
        tags: [],
        expected: null,
        expectedAnswer: null,
        metadata: { note: 'changed' },
      },
      {
        id: 'c',
        externalKey: 'kc',
        isDeleted: true,
        version: 2,
        question: 'C',
        answer: 'c',
        expect: {},
        tags: [],
        expected: null,
        expectedAnswer: null,
        metadata: null,
      },
      {
        id: 'd',
        externalKey: 'kd',
        isDeleted: false,
        version: 1,
        question: 'D',
        answer: 'd',
        expect: {},
        tags: [],
        expected: null,
        expectedAnswer: null,
        metadata: null,
      },
    ]);

    const result = await service.getDatasetDraftDiff('ds-1');

    expect(result.hasUnpublishedChanges).toBe(true);
    expect(result.unpublishedCount).toBe(3);
    expect(result.added).toEqual([
      expect.objectContaining({ caseId: 'd', externalKey: 'kd', toVersion: 1 }),
    ]);
    expect(result.modified).toEqual([
      expect.objectContaining({
        caseId: 'b',
        externalKey: 'kb',
        fromVersion: 1,
        toVersion: 2,
        changedFields: ['answer', 'metadata'],
      }),
    ]);
    expect(result.removed).toEqual([
      expect.objectContaining({
        caseId: 'c',
        externalKey: 'kc',
        fromVersion: 1,
      }),
    ]);
    expect(result.summary).toEqual({
      added: 1,
      modified: 1,
      removed: 1,
      unchanged: 1,
    });
  });

  it('回滚到旧激活版本后，草稿差异以旧版本快照为基线', async () => {
    const { service, prisma, datasetVersions } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      activeVersionId: 'dv-1',
    });
    datasetVersions.readPinnedCases.mockResolvedValue([
      {
        caseId: 'a',
        caseVersion: 1,
        question: '旧版本题',
        answer: '旧答案',
        expect: {},
        tags: [],
        expected: null,
        expectedAnswer: null,
        metadata: null,
      },
    ]);
    prisma.aiEvalCase.findMany.mockResolvedValue([
      {
        id: 'a',
        externalKey: 'ka',
        isDeleted: false,
        version: 2,
        question: '新版本题',
        answer: '新答案',
        expect: {},
        tags: [],
        expected: null,
        expectedAnswer: null,
        metadata: null,
      },
    ]);

    const result = await service.getDatasetDraftDiff('ds-1');

    expect(datasetVersions.readPinnedCases).toHaveBeenCalledWith(
      'ds-1',
      'dv-1',
    );
    expect(result.modified).toEqual([
      expect.objectContaining({
        caseId: 'a',
        changedFields: ['question', 'answer'],
        fromVersion: 1,
        toVersion: 2,
      }),
    ]);
  });
});

describe('AiEvalDatasetService · 数据集软删除与保护', () => {
  const deletedAt = new Date('2026-12-17T00:00:00.000Z');

  it('普通数据集软删除：标记 deletedAt/deletedBy 并写一次删除审计', async () => {
    const { service, prisma, audit } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      name: 'qa-custom',
      metadata: null,
      deletedAt: null,
    });
    prisma.aiEvalDataset.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.deleteDataset('ds-1', 'admin-1', '清理废数据');

    expect(result).toMatchObject({ deleted: true });
    expect(prisma.aiEvalDataset.updateMany).toHaveBeenCalledWith({
      where: { id: 'ds-1', deletedAt: null },
      data: expect.objectContaining({
        deletedAt: expect.any(Date),
        deletedBy: 'admin-1',
      }),
    });
    expect(audit.recordTx).toHaveBeenCalledTimes(1);
    expect(audit.recordTx).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        module: AUDIT_MODULE.EVAL,
        action: AUDIT_ACTION.EVAL_DATASET_DELETE,
        target: 'ds-1',
        actorId: 'admin-1',
        reason: '清理废数据',
      }),
    );
  });

  it('已删除数据集重复删除幂等成功且不重复写审计', async () => {
    const { service, prisma, audit } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      name: 'qa-custom',
      metadata: null,
      deletedAt,
    });

    const result = await service.deleteDataset('ds-1', 'admin-1');

    expect(result).toMatchObject({ deleted: false, alreadyDeleted: true });
    expect(prisma.aiEvalDataset.updateMany).not.toHaveBeenCalled();
    expect(audit.recordTx).not.toHaveBeenCalled();
  });

  it('并发删除时条件更新影响 0 行：返回成功且不重复审计', async () => {
    const { service, prisma, audit } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      name: 'qa-custom',
      metadata: null,
      deletedAt: null,
    });
    prisma.aiEvalDataset.updateMany.mockResolvedValue({ count: 0 });

    const result = await service.deleteDataset('ds-1', 'admin-1');

    expect(result).toMatchObject({ deleted: false, alreadyDeleted: true });
    expect(audit.recordTx).not.toHaveBeenCalled();
  });

  it.each([
    [
      '冻结集',
      { name: 'intent-holdout', metadata: { frozen: true, status: 'frozen' } },
    ],
    [
      '规范主评测集',
      { name: 'golden-kb', metadata: { canonicalFor: 'rag-e2e' } },
    ],
    ['系统标记数据集', { name: 'internal-set', metadata: { system: true } }],
    ['e2e 前缀数据集', { name: 'e2e:abc123', metadata: null }],
  ])('受保护数据集（%s）拒绝删除且不写库不写审计', async (_label, dataset) => {
    const { service, prisma, audit } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      ...dataset,
      deletedAt: null,
    });

    await expect(
      service.deleteDataset('ds-1', 'admin-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiEvalDataset.updateMany).not.toHaveBeenCalled();
    expect(audit.recordTx).not.toHaveBeenCalled();
  });

  it('删除写入数据库失败时返回错误且不写审计', async () => {
    const { service, prisma, audit } = makeService();
    prisma.aiEvalDataset.findUnique.mockResolvedValue({
      id: 'ds-1',
      name: 'qa-custom',
      metadata: null,
      deletedAt: null,
    });
    prisma.aiEvalDataset.updateMany.mockRejectedValue(new Error('db down'));

    await expect(service.deleteDataset('ds-1', 'admin-1')).rejects.toThrow(
      'db down',
    );
    expect(audit.recordTx).not.toHaveBeenCalled();
    expect(prisma.aiEvalDataset.update).not.toHaveBeenCalled();
  });

  it('数据集列表查询排除已删除数据集', async () => {
    const { service, prisma } = makeService();
    prisma.aiEvalDataset.findMany.mockResolvedValue([]);

    await service.listDatasets();

    expect(prisma.aiEvalDataset.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { deletedAt: null } }),
    );
  });

  it('已删除数据集拒绝编辑、元数据更新、克隆、发布与各写用例入口', async () => {
    const { service, prisma } = makeService();
    const deleted = {
      id: 'ds-1',
      name: 'qa-custom',
      metadata: null,
      inputSchema: null,
      activeVersionId: null,
      deletedAt,
    };

    // 编辑数据集与元数据
    prisma.aiEvalDataset.findUnique.mockResolvedValueOnce(deleted);
    await expect(
      service.updateDataset('ds-1', { description: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    prisma.aiEvalDataset.findUnique.mockResolvedValueOnce(deleted);
    await expect(
      service.updateDatasetMetadata('ds-1', { owner: 'qa' }, 'admin-1'),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 克隆源
    prisma.aiEvalDataset.findUnique.mockResolvedValueOnce(deleted);
    await expect(
      service.cloneDataset('ds-1', { name: 'copy-1' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 新增/导入/编辑/删除/恢复用例
    prisma.aiEvalDataset.findUnique.mockResolvedValue(deleted);
    await expect(
      service.addCases('ds-1', {
        cases: [{ question: '怎么退款' } as any],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.importCases('ds-1', {
        cases: [{ question: '怎么退款' } as any],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateCase('ds-1', 'case-1', { answer: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.aiEvalCase.findUnique.mockResolvedValue({
      id: 'case-1',
      datasetId: 'ds-1',
      isDeleted: false,
      version: 1,
    });
    await expect(service.deleteCase('ds-1', 'case-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    prisma.aiEvalCase.findUnique.mockResolvedValue({
      id: 'case-1',
      datasetId: 'ds-1',
      isDeleted: true,
      version: 1,
    });
    await expect(service.restoreCase('ds-1', 'case-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(prisma.aiEvalDataset.update).not.toHaveBeenCalled();
    expect(prisma.aiEvalDataset.create).not.toHaveBeenCalled();
    expect(prisma.aiEvalCase.update).not.toHaveBeenCalled();
    expect(prisma.aiEvalCase.create).not.toHaveBeenCalled();
  });
});
