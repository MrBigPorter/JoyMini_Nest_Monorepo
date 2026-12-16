/* eslint-disable @typescript-eslint/unbound-method -- 测试里把原型方法当值传给 Reflect.getMetadata，不存在 this 绑定风险 */
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role, AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { RolesGuard } from '../auth/roles.guard';
import { ROLES_KEY } from '../auth/roles.decorator';
import { AUDIT_METADATA_KEY } from '@api/common/audit/audit.decorator';
import { AiEvalController } from './ai-eval.controller';

function createController() {
  const dataset = () => ({
    id: 'dataset-1',
    name: 'qa_dataset',
    cases: [
      {
        id: 'case-1',
        datasetId: 'dataset-1',
        question: 'qa_eval_question_secret',
        answer: 'qa_eval_answer_secret',
        expect: { mustMention: ['退款'] },
        expected: '应说明退款时效',
        tags: ['refund'],
        metadata: { source: 'manual' },
        sourceFeedbackId: 'fb-1',
        source: 'feedback',
        createdAt: new Date('2026-11-21T00:00:00Z'),
      },
    ],
    runs: [],
  });

  const run = () => ({
    id: 'run-1',
    datasetId: 'dataset-1',
    status: 'COMPLETED',
    summary: { total: 1, solved: 1, partial: 0, unsolved: 0, passRate: 1 },
    results: [
      {
        id: 'result-1',
        runId: 'run-1',
        caseId: 'case-1',
        verdict: 'solved',
        score: 0.92,
        reason: 'qa_eval_reason_secret',
        actualAnswer: 'qa_eval_actual_answer_secret',
        judgeModel: 'deepseek-chat',
        judgeVendor: 'deepseek',
        vendorIndependent: true,
        traceId: 'trace-1',
        latencyMs: 1234,
        createdAt: new Date('2026-11-21T00:00:00Z'),
        case: {
          id: 'case-1',
          datasetId: 'dataset-1',
          question: 'qa_eval_question_secret',
          answer: 'qa_eval_answer_secret',
          expect: { mustMention: ['退款'] },
          expected: '应说明退款时效',
          tags: ['refund'],
          metadata: { source: 'manual' },
          sourceFeedbackId: 'fb-1',
          source: 'feedback',
          createdAt: new Date('2026-11-21T00:00:00Z'),
        },
      },
    ],
  });

  const history = () => ({
    caseId: 'case-1',
    datasetId: 'dataset-1',
    case: {
      id: 'case-1',
      question: 'qa_eval_question_secret',
      tags: ['refund'],
      sourceFeedbackId: 'fb-1',
    },
    timeline: [
      {
        runId: 'run-1',
        status: 'COMPLETED',
        mode: 'STORED',
        scope: 'full',
        isBaseline: false,
        startedAt: new Date('2026-11-21T00:00:00Z'),
        verdict: 'unsolved',
        answerVerdict: null,
        judgeErrorKind: null,
        score: 0,
        answerScore: null,
        outcome: 'fail',
      },
    ],
  });

  const diff = () => ({
    runId: 'run-2',
    baselineRunId: 'run-1',
    metricFamily: 'verdict3',
    comparability: { compared: 1, undecided: 0, missingBaseline: 0 },
    counts: { newFailure: 0, fixed: 1, regressed: 0, stillFailing: 0 },
    classes: {
      newFailure: [],
      fixed: [
        {
          caseId: 'case-1',
          question: 'qa_eval_question_secret',
          baselineVerdict: 'unsolved',
          currentVerdict: 'solved',
        },
      ],
      regressed: [],
      stillFailing: [],
    },
    note: '描述性分类，不构成统计显著性结论；显著性由 compare.py 配对检验给出。',
  });

  const datasetService = {
    // Return a fresh object on every call: redaction mutates in place.
    getDataset: jest.fn().mockImplementation(() => Promise.resolve(dataset())),
    getRun: jest.fn().mockImplementation(() => Promise.resolve(run())),
    getCaseHistory: jest
      .fn()
      .mockImplementation(() => Promise.resolve(history())),
    getRunDiff: jest.fn().mockImplementation(() => Promise.resolve(diff())),
    getRunCalibration: jest.fn(),
    getSampleCalibration: jest.fn(),
    getRunEvidence: jest.fn(),
    updateDataset: jest
      .fn()
      .mockResolvedValue({ id: 'dataset-1', name: 'qa_dataset' }),
    importCases: jest.fn().mockResolvedValue({
      datasetId: 'dataset-1',
      total: 1,
      created: 1,
      updated: 0,
      skipped: [],
      failed: [],
    }),
    addCases: jest.fn().mockResolvedValue({ id: 'dataset-1', created: 0 }),
    restoreCase: jest.fn().mockResolvedValue({ id: 'dataset-1', cases: [] }),
    updateDatasetMetadata: jest.fn().mockResolvedValue({
      id: 'dataset-1',
      metadata: { status: 'active', frozen: false },
    }),
    cloneDataset: jest.fn().mockResolvedValue({
      id: 'dataset-copy',
      name: 'qa_dataset_copy',
      copiedCases: 1,
    }),
    deleteDataset: jest.fn().mockResolvedValue({
      id: 'dataset-1',
      deleted: true,
    }),
    precheckImport: jest.fn().mockResolvedValue({
      total: 1,
      validCount: 1,
      errors: [],
      warnings: [],
      summary: { willCreate: 1, willUpdate: 0, willSkip: 0 },
    }),
    getDatasetDraftDiff: jest.fn().mockResolvedValue({
      datasetId: 'dataset-1',
      unpublishedCount: 0,
      added: [],
      modified: [],
      removed: [],
    }),
    listCaseVersions: jest.fn().mockResolvedValue({
      caseId: 'case-1',
      versions: [
        {
          caseId: 'case-1',
          version: 2,
          question: 'qa_eval_question_secret',
          answer: 'qa_eval_answer_secret',
          expected: '应说明退款时效',
          expectedAnswer: null,
          expect: { mustMention: ['退款'] },
        },
        {
          caseId: 'case-1',
          version: 1,
          question: 'qa_eval_question_secret',
          answer: 'qa_eval_answer_secret',
          expected: null,
          expectedAnswer: null,
          expect: {},
        },
      ],
      total: 2,
      page: 1,
      pageSize: 10,
    }),
    cancelRun: jest
      .fn()
      .mockResolvedValue({ id: 'run-1', status: 'CANCELLED' }),
    createExternalRun: jest.fn().mockResolvedValue({
      runId: 'run-ext-1',
      status: 'RUNNING',
      caseCount: 2,
    }),
    ingestExternalResults: jest.fn().mockResolvedValue({
      id: 'run-ext-1',
      status: 'COMPLETED',
    }),
    promoteRun: jest
      .fn()
      .mockResolvedValue({ id: 'run-ext-1', isBaseline: true }),
    getReleaseGateMode: jest
      .fn()
      .mockResolvedValue({ mode: 'advisory', source: 'default', raw: null }),
    setReleaseGateMode: jest
      .fn()
      .mockImplementation((mode: string) =>
        Promise.resolve({ mode, previousMode: 'advisory' }),
      ),
  };
  const judgeService = { judge: jest.fn() };
  const attemptService = {
    list: jest.fn().mockResolvedValue({
      runId: 'run-1',
      page: 1,
      pageSize: 50,
      total: 0,
      items: [],
    }),
  };
  const triggerService = {
    trigger: jest.fn().mockResolvedValue({
      id: 'trigger-1',
      status: 'DISPATCHED',
      targetApiBaseUrl: 'https://api.example.com/api',
      githubRunId: '42',
      githubRunUrl: 'https://github.com/org/repo/actions/runs/42',
      createdAt: new Date('2026-12-04T10:00:00Z'),
    }),
    summary: jest.fn().mockResolvedValue({
      enabled: true,
      targetApiBaseUrl: 'https://api.example.com/api',
      active: null,
      recent: [],
    }),
  };
  const userSimulatorService = {
    next: jest.fn().mockResolvedValue({
      reply: 'Cebu City',
      stop: false,
      vendor: 'groq',
      model: 'llama-3.3-70b-versatile',
      promptVersion: 'user-sim-v1',
    }),
  };

  return {
    datasetService,
    attemptService,
    triggerService,
    userSimulatorService,
    controller: new AiEvalController(
      judgeService as any,
      datasetService as any,
      attemptService as any,
      triggerService as any,
      userSimulatorService as any,
    ),
  };
}

describe('AiEvalController 角色边界', () => {
  it('judge 不允许 VIEWER / EDITOR 调用', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.judge,
    ) as Role[];

    expect(roles).toEqual(
      expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
    );
    expect(roles).not.toContain(Role.VIEWER);
    expect(roles).not.toContain(Role.EDITOR);
  });

  it('user simulator 不允许 VIEWER / EDITOR 调用', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.userSimulatorNext,
    ) as Role[];

    expect(roles).toEqual(
      expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
    );
    expect(roles).not.toContain(Role.VIEWER);
    expect(roles).not.toContain(Role.EDITOR);
  });

  it('user simulator 透传输入并返回服务结果', async () => {
    const { controller, userSimulatorService } = createController();
    const input = {
      action: 'update_address' as const,
      goal: '改成宿务地址',
      facts: { city: 'Cebu City' },
      history: [{ role: 'assistant' as const, content: '请确认城市' }],
    };

    await expect(controller.userSimulatorNext(input)).resolves.toMatchObject({
      reply: 'Cebu City',
      stop: false,
      promptVersion: 'user-sim-v1',
    });
    expect(userSimulatorService.next).toHaveBeenCalledWith(input);
  });

  it('user simulator 在评测开关关闭时拒绝且不调用服务', async () => {
    const { controller, userSimulatorService } = createController();
    process.env.AI_EVAL_ENABLED = 'false';
    try {
      await expect(
        controller.userSimulatorNext({
          action: 'update_address',
          goal: '改成宿务地址',
          facts: {},
          history: [],
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(userSimulatorService.next).not.toHaveBeenCalled();
    } finally {
      process.env.AI_EVAL_ENABLED = 'true';
    }
  });

  it('评测读取仍允许 VIEWER', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.getRun,
    ) as Role[];

    expect(roles).toContain(Role.VIEWER);
  });

  it('取消运行仅允许 SUPER_ADMIN / ADMIN', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.cancelRun,
    ) as Role[];

    expect(roles).toEqual(
      expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
    );
    expect(roles).not.toContain(Role.VIEWER);
    expect(roles).not.toContain(Role.EDITOR);
  });

  it('发布门禁读写仅允许 SUPER_ADMIN / ADMIN', () => {
    for (const handler of [
      'getReleaseGateMode',
      'setReleaseGateMode',
    ] as const) {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        AiEvalController.prototype[handler],
      ) as Role[];
      expect(roles).toEqual(
        expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
      );
      expect(roles).not.toContain(Role.VIEWER);
      expect(roles).not.toContain(Role.EDITOR);
    }
  });

  it('样本校准读取允许 VIEWER 并脱敏分歧明细', async () => {
    const { controller, datasetService } = createController();
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.getSampleCalibration,
    ) as Role[];
    expect(roles).toContain(Role.VIEWER);

    datasetService.getSampleCalibration.mockResolvedValue({
      scope: 'sample',
      status: 'insufficientSample',
      datasetId: 'ds-cal',
      runId: 'run-cal',
      n: 1,
      disagreements: [
        {
          caseId: 'case-1',
          conversationId: 'conv-1',
          question: 'qa_eval_question_secret',
          judgeVerdict: 'solved',
          humanCorrectness: 'unsolved',
          judgeReason: 'qa_eval_reason_secret',
          humanComment: 'qa_eval_comment_secret',
        },
      ],
    });

    const result = await controller.getSampleCalibration(
      Role.VIEWER,
      ' run-cal ',
    );

    expect(datasetService.getSampleCalibration).toHaveBeenCalledWith({
      runId: 'run-cal',
    });
    expect(result.disagreements[0]).toMatchObject({
      caseId: 'case-1',
      judgeVerdict: 'solved',
      humanCorrectness: 'unsolved',
      question: null,
      judgeReason: null,
      humanComment: null,
    });
    expect(result).toMatchObject({ status: 'insufficientSample', n: 1 });
  });

  it('样本校准未传 runId 时按最近一次运行读取', async () => {
    const { controller, datasetService } = createController();
    datasetService.getSampleCalibration.mockResolvedValue({
      scope: 'sample',
      status: 'noDataset',
      disagreements: [],
    });

    await controller.getSampleCalibration(Role.ADMIN, '   ');

    expect(datasetService.getSampleCalibration).toHaveBeenCalledWith({
      runId: undefined,
    });
  });

  it('发布门禁写入把模式、actor 与来源 IP 透传给服务', async () => {
    const { controller, datasetService } = createController();

    await controller.setReleaseGateMode(
      { mode: 'enforce' },
      'admin-1',
      '1.2.3.4',
    );

    expect(datasetService.setReleaseGateMode).toHaveBeenCalledWith(
      'enforce',
      'admin-1',
      '1.2.3.4',
    );
  });
});

describe('AiEvalController 发布证据', () => {
  const originalEvalFlag = process.env.AI_EVAL_ENABLED;

  beforeAll(() => {
    process.env.AI_EVAL_ENABLED = 'true';
  });

  afterAll(() => {
    if (originalEvalFlag === undefined) delete process.env.AI_EVAL_ENABLED;
    else process.env.AI_EVAL_ENABLED = originalEvalFlag;
  });

  it('证据响应透传 releaseManifest，并把当前角色传给服务', async () => {
    const { controller, datasetService } = createController();
    datasetService.getRunEvidence.mockResolvedValue({
      runId: 'run-1',
      ok: true,
      codeVersion: 'sha-abc',
      knowledgeFingerprint: 'kb-1',
      releaseManifest: {
        env: 'prod',
        codeSha: 'sha-abc',
        status: 'COMPLETE',
        kbVer: 'kb-1',
        promptVer: 'pv-1',
        indexVer: 'iv-1',
      },
      checks: [],
    });

    const result = await controller.getRunEvidence('run-1', Role.ADMIN);

    expect(datasetService.getRunEvidence).toHaveBeenCalledWith(
      'run-1',
      Role.ADMIN,
    );
    expect(result.releaseManifest?.status).toBe('COMPLETE');
  });
});

describe('AiEvalController 外部运行（harness 写入）', () => {
  const originalEvalFlag = process.env.AI_EVAL_ENABLED;

  beforeAll(() => {
    process.env.AI_EVAL_ENABLED = 'true';
  });

  afterAll(() => {
    if (originalEvalFlag === undefined) delete process.env.AI_EVAL_ENABLED;
    else process.env.AI_EVAL_ENABLED = originalEvalFlag;
  });

  it('三个写入端点仅允许 SUPER_ADMIN / ADMIN', () => {
    for (const method of [
      AiEvalController.prototype.createExternalRun,
      AiEvalController.prototype.ingestExternalResults,
      AiEvalController.prototype.promoteRun,
    ]) {
      const roles = Reflect.getMetadata(ROLES_KEY, method) as Role[];
      expect(roles).toEqual(
        expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
      );
      expect(roles).not.toContain(Role.VIEWER);
      expect(roles).not.toContain(Role.EDITOR);
    }
  });

  it('创建外部运行：DTO 与操作人原样转发', async () => {
    const { controller, datasetService } = createController();
    const dto = {
      datasetFingerprint: 'fp-1',
      cases: [{ caseId: 'knowledge:delivery', question: '多久送达？' }],
      codeVersion: 'abc1234',
      gateMode: 'shadow',
      judgeSpecVersion: 'v1',
      metricSpecVersion: '1',
    } as any;

    await controller.createExternalRun(dto, 'admin-1');

    expect(datasetService.createExternalRun).toHaveBeenCalledWith(
      dto,
      'admin-1',
    );
  });

  it('写入外部结果：runId 与结果原样转发', async () => {
    const { controller, datasetService } = createController();
    const dto = {
      status: 'COMPLETED',
      cases: [
        { caseId: 'knowledge:delivery', answerVerdict: 'correct' },
        {
          caseId: 'read:balance',
          answerVerdict: 'judge_error',
          judgeErrorKind: 'not_applicable',
        },
      ],
    } as any;

    await controller.ingestExternalResults('run-ext-1', dto);

    expect(datasetService.ingestExternalResults).toHaveBeenCalledWith(
      'run-ext-1',
      dto,
    );
  });

  it('登记基线：runId 与操作者原样转发', async () => {
    const { controller, datasetService } = createController();

    await controller.promoteRun('run-ext-1', 'admin-1');

    expect(datasetService.promoteRun).toHaveBeenCalledWith(
      'run-ext-1',
      'admin-1',
    );
  });
});

describe('AiEvalController VIEWER 脱敏', () => {
  it('数据集详情：VIEWER 的用例原文与期望置空，保留 id/tags', async () => {
    const { controller } = createController();

    const result: any = await controller.getDataset(
      'dataset-1',
      {},
      Role.VIEWER,
    );

    expect(result.cases[0]).toEqual({
      id: 'case-1',
      datasetId: 'dataset-1',
      question: null,
      answer: null,
      expect: null,
      expected: null,
      tags: ['refund'],
      metadata: { source: 'manual' },
      sourceFeedbackId: 'fb-1',
      source: 'feedback',
      createdAt: expect.any(Date),
    });
  });

  it('数据集详情：ADMIN 保留用例原文与期望', async () => {
    const { controller } = createController();

    const result: any = await controller.getDataset(
      'dataset-1',
      {},
      Role.ADMIN,
    );

    expect(result.cases[0].question).toBe('qa_eval_question_secret');
    expect(result.cases[0].answer).toBe('qa_eval_answer_secret');
    expect(result.cases[0].expected).toBe('应说明退款时效');
    expect(result.cases[0].expect).toEqual({ mustMention: ['退款'] });
  });

  it('运行结果：VIEWER 不返回实际回答/判分理由/用例原文，保留判分元信息', async () => {
    const { controller } = createController();

    const result: any = await controller.getRun('run-1', {}, Role.VIEWER);

    expect(result.results[0]).toEqual({
      id: 'result-1',
      runId: 'run-1',
      caseId: 'case-1',
      verdict: 'solved',
      score: 0.92,
      reason: null,
      actualAnswer: null,
      judgeModel: 'deepseek-chat',
      judgeVendor: 'deepseek',
      vendorIndependent: true,
      traceId: 'trace-1',
      latencyMs: 1234,
      createdAt: expect.any(Date),
      case: {
        id: 'case-1',
        datasetId: 'dataset-1',
        question: null,
        answer: null,
        expect: null,
        expected: null,
        tags: ['refund'],
        metadata: { source: 'manual' },
        sourceFeedbackId: 'fb-1',
        source: 'feedback',
        createdAt: expect.any(Date),
      },
    });
  });

  it('运行结果：ADMIN 保留实际回答/判分理由/用例原文', async () => {
    const { controller } = createController();

    const result: any = await controller.getRun('run-1', {}, Role.ADMIN);

    expect(result.results[0].actualAnswer).toBe('qa_eval_actual_answer_secret');
    expect(result.results[0].reason).toBe('qa_eval_reason_secret');
    expect(result.results[0].case.question).toBe('qa_eval_question_secret');
    expect(result.results[0].case.answer).toBe('qa_eval_answer_secret');
    expect(result.results[0].case.expected).toBe('应说明退款时效');
    expect(result.results[0].case.expect).toEqual({ mustMention: ['退款'] });
  });

  it('外部运行：VIEWER 仍能看到答案准确性三态，看不到判分理由与原文', async () => {
    const { controller, datasetService } = createController();
    datasetService.getRun.mockResolvedValueOnce({
      id: 'run-ext-1',
      datasetId: 'dataset-1',
      mode: 'EXTERNAL',
      status: 'COMPLETED',
      summary: {
        total: 3,
        accuracy: 0.5,
        judgeErrorRate: 0.3333,
        judgeError: 1,
        judgeErrorKinds: [{ kind: 'timeout', count: 1 }],
      },
      results: [
        {
          id: 'result-ext-1',
          runId: 'run-ext-1',
          caseId: 'case-1',
          // 任务完成度两列在 EXTERNAL 下就是 null，不拿 0 冒充
          verdict: null,
          score: null,
          answerVerdict: 'correct',
          answerScore: 1,
          judgeErrorKind: null,
          grounding: 'kb',
          reason: 'qa_eval_reason_secret',
          actualAnswer: 'qa_eval_actual_answer_secret',
          latencyMs: 900,
          createdAt: new Date('2026-11-24T00:00:00Z'),
          case: {
            id: 'case-1',
            datasetId: 'dataset-1',
            question: 'qa_eval_question_secret',
            answer: null,
            expect: null,
            expected: null,
            tags: ['delivery'],
            metadata: { source: 'harness' },
            sourceFeedbackId: null,
            source: 'external',
            createdAt: new Date('2026-11-24T00:00:00Z'),
          },
        },
      ],
    });

    const result: any = await controller.getRun('run-ext-1', {}, Role.VIEWER);

    expect(result.mode).toBe('EXTERNAL');
    // 判官错误率与错误类型分布对 VIEWER 可见：这是质量信号，不是原文
    expect(result.summary.judgeErrorRate).toBe(0.3333);
    expect(result.summary.judgeErrorKinds).toEqual([
      { kind: 'timeout', count: 1 },
    ]);
    expect(result.results[0]).toMatchObject({
      verdict: null,
      score: null,
      answerVerdict: 'correct',
      answerScore: 1,
      judgeErrorKind: null,
      grounding: 'kb',
      latencyMs: 900,
      // 判分理由与原文仍按既有规则隐藏
      reason: null,
      actualAnswer: null,
    });
    expect(result.results[0].case.question).toBeNull();
  });
});

describe('AiEvalController 回归用例可解释', () => {
  it('时间线与差异端点仍允许 VIEWER 读取', () => {
    for (const method of [
      AiEvalController.prototype.getCaseHistory,
      AiEvalController.prototype.getRunDiff,
    ]) {
      const roles = Reflect.getMetadata(ROLES_KEY, method) as Role[];
      expect(roles).toContain(Role.VIEWER);
      expect(roles).toContain(Role.ADMIN);
    }
  });

  it('用例时间线：VIEWER 看不到用例原文，ADMIN 可见', async () => {
    const { controller, datasetService } = createController();

    const viewer: any = await controller.getCaseHistory(
      'run-1',
      { caseId: 'case-1' },
      Role.VIEWER,
    );
    expect(viewer.case.question).toBeNull();
    expect(viewer.timeline[0].outcome).toBe('fail');
    expect(datasetService.getCaseHistory).toHaveBeenCalledWith(
      'run-1',
      'case-1',
    );

    const admin: any = await controller.getCaseHistory(
      'run-1',
      { caseId: 'case-1' },
      Role.ADMIN,
    );
    expect(admin.case.question).toBe('qa_eval_question_secret');
  });

  it('两次运行差异：VIEWER 看不到用例原文，admin 可见；基线参数原样转发', async () => {
    const { controller, datasetService } = createController();

    const viewer: any = await controller.getRunDiff(
      'run-2',
      { baselineRunId: 'run-1' },
      Role.VIEWER,
    );
    expect(viewer.classes.fixed[0].question).toBeNull();
    expect(viewer.counts.fixed).toBe(1);
    expect(datasetService.getRunDiff).toHaveBeenCalledWith('run-2', {
      baselineRunId: 'run-1',
    });

    const admin: any = await controller.getRunDiff('run-2', {}, Role.ADMIN);
    expect(admin.classes.fixed[0].question).toBe('qa_eval_question_secret');
  });
});

describe('AiEvalController 判官尝试留痕', () => {
  const originalEvalFlag = process.env.AI_EVAL_ENABLED;

  beforeAll(() => {
    process.env.AI_EVAL_ENABLED = 'true';
  });

  afterAll(() => {
    if (originalEvalFlag === undefined) delete process.env.AI_EVAL_ENABLED;
    else process.env.AI_EVAL_ENABLED = originalEvalFlag;
  });

  it('原始输出只对 SUPER_ADMIN / ADMIN 开放（VIEWER 403）', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.getJudgeAttempts,
    ) as Role[];

    expect(roles).toEqual(
      expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
    );
    expect(roles).not.toContain(Role.VIEWER);
    expect(roles).not.toContain(Role.EDITOR);
  });

  it('评测开关关闭时拒绝读取，而不是照常返回留痕', async () => {
    const { controller } = createController();
    process.env.AI_EVAL_ENABLED = 'false';
    try {
      await expect(
        controller.getJudgeAttempts('run-1', {}),
      ).rejects.toBeInstanceOf(ForbiddenException);
    } finally {
      process.env.AI_EVAL_ENABLED = 'true';
    }
  });

  it('分页与用例过滤参数原样转发', async () => {
    const { controller, attemptService } = createController();

    await controller.getJudgeAttempts('run-1', {
      page: 2,
      pageSize: 20,
      caseId: 'case-1',
    });

    expect(attemptService.list).toHaveBeenCalledWith('run-1', {
      page: 2,
      pageSize: 20,
      caseId: 'case-1',
    });
  });
});

describe('AiEvalController 知识库回归触发', () => {
  const originalEvalFlag = process.env.AI_EVAL_ENABLED;

  beforeAll(() => {
    process.env.AI_EVAL_ENABLED = 'true';
  });

  afterAll(() => {
    if (originalEvalFlag === undefined) delete process.env.AI_EVAL_ENABLED;
    else process.env.AI_EVAL_ENABLED = originalEvalFlag;
  });

  it('触发接口仅允许 SUPER_ADMIN / ADMIN，读取接口允许 VIEWER', () => {
    const triggerRoles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.triggerKbRegression,
    ) as Role[];
    expect(triggerRoles).toEqual(
      expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
    );
    expect(triggerRoles).not.toContain(Role.VIEWER);
    expect(triggerRoles).not.toContain(Role.EDITOR);

    const statusRoles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.getKbRegressionTrigger,
    ) as Role[];
    expect(statusRoles).toContain(Role.VIEWER);
  });

  it('派发成功返回 202 并透传操作人与请求 IP', async () => {
    const { controller, triggerService } = createController();

    const result = await controller.triggerKbRegression('admin-1', '1.2.3.4');

    expect(
      Reflect.getMetadata(
        '__httpCode__',
        AiEvalController.prototype.triggerKbRegression,
      ),
    ).toBe(202);
    expect(triggerService.trigger).toHaveBeenCalledWith({
      adminId: 'admin-1',
      requestIp: '1.2.3.4',
    });
    expect(result).toMatchObject({ id: 'trigger-1', status: 'DISPATCHED' });
  });

  it('评测开关关闭时拒绝触发，且不调用触发服务', async () => {
    const { controller, triggerService } = createController();
    process.env.AI_EVAL_ENABLED = 'false';
    try {
      await expect(
        controller.triggerKbRegression('admin-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(triggerService.trigger).not.toHaveBeenCalled();
    } finally {
      process.env.AI_EVAL_ENABLED = 'true';
    }
  });

  it('读取触发状态走 summary()', async () => {
    const { controller, triggerService } = createController();

    const result = await controller.getKbRegressionTrigger();

    expect(triggerService.summary).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ enabled: true, recent: [] });
  });
});

describe('AiEvalController 判官校准', () => {
  it('校准端点允许 VIEWER 读取', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.getRunCalibration,
    ) as Role[];

    expect(roles).toContain(Role.VIEWER);
    expect(roles).toContain(Role.ADMIN);
  });

  it('VIEWER 看不到判官理由、人工备注与题目原文，样本量保留', async () => {
    const { controller, datasetService } = createController();
    datasetService.getRunCalibration.mockResolvedValueOnce({
      runId: 'run-1',
      datasetId: 'ds-1',
      metricFamily: 'verdict3',
      status: 'ok',
      threshold: 20,
      n: 22,
      excluded: 0,
      agreements: 17,
      agreementRate: 77.3,
      disagreements: [
        {
          caseId: 'case-1',
          question: 'qa_eval_question_secret',
          judgeVerdict: 'solved',
          humanCorrectness: 'unsolved',
          judgeReason: 'judge_reason_secret',
          humanComment: 'human_comment_secret',
          labelerId: 'admin-1',
        },
      ],
      note: '一致率只用于评估判官口径，不进入任何指标或发布证据。',
    });

    const viewer: any = await controller.getRunCalibration(
      'run-1',
      Role.VIEWER,
    );

    expect(viewer.n).toBe(22);
    expect(viewer.disagreements[0].question).toBeNull();
    expect(viewer.disagreements[0].judgeReason).toBeNull();
    expect(viewer.disagreements[0].humanComment).toBeNull();
    expect(viewer.disagreements[0].judgeVerdict).toBe('solved');
    expect(datasetService.getRunCalibration).toHaveBeenCalledWith('run-1');
  });

  it('ADMIN 保留分歧明细原文', async () => {
    const { controller, datasetService } = createController();
    datasetService.getRunCalibration.mockResolvedValueOnce({
      runId: 'run-1',
      datasetId: 'ds-1',
      metricFamily: 'verdict3',
      status: 'insufficientSample',
      threshold: 20,
      n: 10,
      excluded: 0,
      disagreements: [
        {
          caseId: 'case-1',
          question: 'qa_eval_question_secret',
          judgeVerdict: 'solved',
          humanCorrectness: 'unsolved',
          judgeReason: 'judge_reason_secret',
          humanComment: 'human_comment_secret',
          labelerId: 'admin-1',
        },
      ],
      note: '样本不足（10/20）：不下结论，仅列出分歧明细供人工判断。',
    });

    const admin: any = await controller.getRunCalibration('run-1', Role.ADMIN);

    expect(admin.disagreements[0].question).toBe('qa_eval_question_secret');
    expect(admin.disagreements[0].judgeReason).toBe('judge_reason_secret');
  });
});

describe('AiEvalController 数据集 schema 与用例版本', () => {
  const originalEvalFlag = process.env.AI_EVAL_ENABLED;

  beforeAll(() => {
    process.env.AI_EVAL_ENABLED = 'true';
  });

  afterAll(() => {
    if (originalEvalFlag === undefined) delete process.env.AI_EVAL_ENABLED;
    else process.env.AI_EVAL_ENABLED = originalEvalFlag;
  });

  it('schema 更新与用例恢复仅允许 SUPER_ADMIN / ADMIN', () => {
    for (const handler of ['updateDataset', 'restoreCase'] as const) {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        AiEvalController.prototype[handler],
      ) as Role[];
      expect(roles).toEqual(
        expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
      );
      expect(roles).not.toContain(Role.VIEWER);
      expect(roles).not.toContain(Role.EDITOR);
    }
  });

  it('版本历史读取允许 VIEWER', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.listCaseVersions,
    ) as Role[];
    expect(roles).toContain(Role.VIEWER);
  });

  it('更新数据集把 schema 原样透传给服务', async () => {
    const { controller, datasetService } = createController();
    const dto = {
      inputSchema: { fields: { question: { type: 'string', required: true } } },
    } as any;

    await controller.updateDataset('dataset-1', dto);

    expect(datasetService.updateDataset).toHaveBeenCalledWith('dataset-1', dto);
  });

  it('恢复用例把数据集与用例 id 透传给服务', async () => {
    const { controller, datasetService } = createController();

    await controller.restoreCase('dataset-1', 'case-1', {});

    expect(datasetService.restoreCase).toHaveBeenCalledWith(
      'dataset-1',
      'case-1',
      undefined,
    );
  });

  it('版本历史透传分页参数，VIEWER 只看到脱敏内容', async () => {
    const { controller, datasetService } = createController();

    const viewer: any = await controller.listCaseVersions(
      'dataset-1',
      'case-1',
      { page: 1, pageSize: 10 },
      Role.VIEWER,
    );

    expect(datasetService.listCaseVersions).toHaveBeenCalledWith(
      'dataset-1',
      'case-1',
      { page: 1, pageSize: 10 },
    );
    expect(viewer.total).toBe(2);
    expect(viewer.versions[0].version).toBe(2);
    expect(viewer.versions[0].question).toBeNull();
    expect(viewer.versions[0].expectedAnswer).toBeNull();
  });
});

describe('AiEvalController 幂等导入', () => {
  const originalEvalFlag = process.env.AI_EVAL_ENABLED;

  beforeAll(() => {
    process.env.AI_EVAL_ENABLED = 'true';
  });

  afterAll(() => {
    if (originalEvalFlag === undefined) delete process.env.AI_EVAL_ENABLED;
    else process.env.AI_EVAL_ENABLED = originalEvalFlag;
  });

  it('仅允许 SUPER_ADMIN / ADMIN，且写入审计', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.importCases,
    ) as Role[];
    expect(roles).toEqual(
      expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
    );
    expect(roles).not.toContain(Role.VIEWER);
    expect(roles).not.toContain(Role.EDITOR);

    const audit = Reflect.getMetadata(
      AUDIT_METADATA_KEY,
      AiEvalController.prototype.importCases,
    ) as { module: string; action: string; targetParam?: string };
    expect(audit).toMatchObject({
      module: AUDIT_MODULE.EVAL,
      action: AUDIT_ACTION.EVAL_DATASET_IMPORT,
      targetParam: 'id',
    });
  });

  it('批次与数据集 id 原样转发给服务', async () => {
    const { controller, datasetService } = createController();
    const dto = {
      cases: [{ externalKey: 'knowledge:r01', question: '怎么退款' }],
    };

    const result = await controller.importCases('dataset-1', dto);

    expect(datasetService.importCases).toHaveBeenCalledWith('dataset-1', dto);
    expect(result).toMatchObject({ created: 1, failed: [] });
  });
});

describe('AiEvalController 治理、预校验与差异权限审计', () => {
  const originalEvalFlag = process.env.AI_EVAL_ENABLED;

  beforeAll(() => {
    process.env.AI_EVAL_ENABLED = 'true';
  });

  afterAll(() => {
    if (originalEvalFlag === undefined) delete process.env.AI_EVAL_ENABLED;
    else process.env.AI_EVAL_ENABLED = originalEvalFlag;
  });

  it('写接口仅 ADMIN/SUPER_ADMIN：克隆、元数据、预校验', () => {
    for (const handler of [
      'cloneDataset',
      'updateDatasetMetadata',
      'precheckImport',
    ] as const) {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        AiEvalController.prototype[handler],
      ) as Role[];
      expect(roles).toEqual(
        expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
      );
      expect(roles).not.toContain(Role.VIEWER);
      expect(roles).not.toContain(Role.EDITOR);
    }
  });

  it('预校验与草稿差异不写审计；克隆与元数据更新写审计并带原因', () => {
    expect(
      Reflect.getMetadata(
        AUDIT_METADATA_KEY,
        AiEvalController.prototype.precheckImport,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        AUDIT_METADATA_KEY,
        AiEvalController.prototype.getDatasetDraftDiff,
      ),
    ).toBeUndefined();

    expect(
      Reflect.getMetadata(
        AUDIT_METADATA_KEY,
        AiEvalController.prototype.cloneDataset,
      ),
    ).toMatchObject({
      module: AUDIT_MODULE.EVAL,
      action: AUDIT_ACTION.EVAL_DATASET_CREATE,
      targetParam: 'id',
    });
    expect(
      Reflect.getMetadata(
        AUDIT_METADATA_KEY,
        AiEvalController.prototype.updateDatasetMetadata,
      ),
    ).toMatchObject({
      module: AUDIT_MODULE.EVAL,
      action: AUDIT_ACTION.EVAL_DATASET_UPDATE,
      targetParam: 'id',
      reasonParam: 'reason',
    });
  });

  it('草稿差异允许 VIEWER 读取', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.getDatasetDraftDiff,
    ) as Role[];
    expect(roles).toContain(Role.VIEWER);
  });

  it('删除数据集仅 ADMIN/SUPER_ADMIN，VIEWER 无入口且不写装饰器审计', () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      AiEvalController.prototype.deleteDataset,
    ) as Role[];
    expect(roles).toEqual(
      expect.arrayContaining([Role.SUPER_ADMIN, Role.ADMIN]),
    );
    expect(roles).not.toContain(Role.VIEWER);
    expect(roles).not.toContain(Role.EDITOR);
    // 审计由服务在条件更新成功时写入，避免重复/并发删除重复留痕。
    expect(
      Reflect.getMetadata(
        AUDIT_METADATA_KEY,
        AiEvalController.prototype.deleteDataset,
      ),
    ).toBeUndefined();
  });

  it('只读角色调用删除接口被 RolesGuard 拒绝（403）且不触发服务', () => {
    const { datasetService } = createController();
    const context = {
      getHandler: () => AiEvalController.prototype.deleteDataset,
      getClass: () => AiEvalController,
      switchToHttp: () => ({
        getRequest: () => ({ user: { role: Role.VIEWER } }),
      }),
    } as any;

    expect(() => new RolesGuard(new Reflector()).canActivate(context)).toThrow(
      ForbiddenException,
    );
    expect(datasetService.deleteDataset).not.toHaveBeenCalled();
  });

  it('删除数据集转发 id、原因与操作者', async () => {
    const { controller, datasetService } = createController();

    const result = await controller.deleteDataset(
      'dataset-1',
      { reason: '清理废数据' },
      'admin-1',
    );

    expect(datasetService.deleteDataset).toHaveBeenCalledWith(
      'dataset-1',
      'admin-1',
      '清理废数据',
    );
    expect(result).toMatchObject({ deleted: true });
  });

  it('预校验透传行与选项，且不调用任何写服务', async () => {
    const { controller, datasetService } = createController();
    const dto = {
      rows: [{ question: '怎么退款', metadata: { turns: [{ role: 'user' }] } }],
      sourceFormat: 'csv' as const,
      allowHoldoutLeak: true,
    };

    const result = await controller.precheckImport('dataset-1', dto);

    expect(datasetService.precheckImport).toHaveBeenCalledWith(
      'dataset-1',
      dto.rows,
      { sourceFormat: 'csv', allowHoldoutLeak: true },
    );
    expect(datasetService.importCases).not.toHaveBeenCalled();
    expect(datasetService.addCases).not.toHaveBeenCalled();
    expect(result.summary.willCreate).toBe(1);
  });

  it('草稿差异与克隆/元数据更新原样转发参数与操作者', async () => {
    const { controller, datasetService } = createController();

    await controller.getDatasetDraftDiff('dataset-1');
    expect(datasetService.getDatasetDraftDiff).toHaveBeenCalledWith(
      'dataset-1',
    );

    await controller.cloneDataset(
      'dataset-1',
      { name: 'qa_dataset_copy' },
      'admin-1',
    );
    expect(datasetService.cloneDataset).toHaveBeenCalledWith('dataset-1', {
      name: 'qa_dataset_copy',
      createdBy: 'admin-1',
    });

    await controller.updateDatasetMetadata(
      'dataset-1',
      { status: 'frozen', reason: '定稿' },
      'admin-1',
    );
    expect(datasetService.updateDatasetMetadata).toHaveBeenCalledWith(
      'dataset-1',
      { status: 'frozen', reason: '定稿' },
      'admin-1',
    );
  });
});
