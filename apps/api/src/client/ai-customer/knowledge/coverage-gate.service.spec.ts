import {
  COVERAGE_CHECK_SYSTEM_PROMPT,
  COVERAGE_CHECKER_VERSION,
  CoverageCheckError,
  CoverageGateService,
  buildAnswerPlanTurnMetadata,
  classifyCoverageCheckerFailure,
  parseCoverageCheckOutput,
  selectMissingFactPlan,
  type CoverageCheckModelInput,
  type CoverageRepairModelInput,
} from './coverage-gate.service';
import type { AnswerPlan } from './answer-plan.service';

const PLAN: Pick<AnswerPlan, 'factIds' | 'facts'> = {
  factIds: ['f-refund-time', 'f-refund-fee'],
  facts: [
    {
      factId: 'f-refund-time',
      documentId: 'doc-refund',
      documentVersion: 2,
      condition: '退款审核通过后',
      conclusion: '1-3 个工作日原路退回',
      sourceChunkId: 'chunk-refund',
      sourceSectionPath: 'Refund > Timing',
      ordinal: 0,
    },
    {
      factId: 'f-refund-fee',
      documentId: 'doc-refund',
      documentVersion: 2,
      condition: '银行转账退款',
      conclusion: '手续费为 0',
      sourceChunkId: 'chunk-fee',
      sourceSectionPath: 'Refund > Fees',
      ordinal: 1,
    },
  ],
};

const llmConfig = { type: 'online' as const, model: 'deepseek-chat' };

describe('COVERAGE_CHECK_SYSTEM_PROMPT', () => {
  it('要求语义等价覆盖并明确重复事实不因措辞不同判缺失', () => {
    expect(COVERAGE_CHECK_SYSTEM_PROMPT).toContain('same meaning');
    expect(COVERAGE_CHECK_SYSTEM_PROMPT).toContain(
      'Do not require exact wording',
    );
    expect(COVERAGE_CHECK_SYSTEM_PROMPT).toContain(
      'covering either one satisfies both',
    );
    expect(COVERAGE_CHECK_SYSTEM_PROMPT).toContain(
      'distinct condition or outcome is genuinely missing',
    );
  });
});

describe('parseCoverageCheckOutput', () => {
  it('解析逐 factId 结论并按计划顺序稳定输出', () => {
    const parsed = parseCoverageCheckOutput(
      JSON.stringify({
        verdicts: [
          { factId: 'f-refund-fee', status: 'not_covered' },
          { factId: 'f-refund-time', status: 'covered' },
        ],
      }),
      PLAN,
    );

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.result).toEqual({
      checkerVersion: COVERAGE_CHECKER_VERSION,
      verdicts: [
        { factId: 'f-refund-time', status: 'covered' },
        { factId: 'f-refund-fee', status: 'not_covered' },
      ],
      missingFactIds: ['f-refund-fee'],
    });
  });

  it('拒绝非法 JSON', () => {
    const parsed = parseCoverageCheckOutput('not json at all', PLAN);
    expect(parsed.ok).toBe(false);
  });

  it('接受校验器短别名并映射回真实 factId', () => {
    const parsed = parseCoverageCheckOutput(
      JSON.stringify({
        verdicts: [
          { factId: 'F2', status: 'not_covered' },
          { factId: 'F1', status: 'covered' },
        ],
      }),
      PLAN,
    );

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.result.verdicts).toEqual([
      { factId: 'f-refund-time', status: 'covered' },
      { factId: 'f-refund-fee', status: 'not_covered' },
    ]);
    expect(parsed.result.missingFactIds).toEqual(['f-refund-fee']);
  });

  it('拒绝缺失、未知、重复与非法状态的判定', () => {
    expect(
      parseCoverageCheckOutput(
        JSON.stringify({
          verdicts: [{ factId: 'f-refund-time', status: 'covered' }],
        }),
        PLAN,
      ),
    ).toMatchObject({ ok: false });
    expect(
      parseCoverageCheckOutput(
        JSON.stringify({
          verdicts: [
            { factId: 'f-refund-time', status: 'covered' },
            { factId: 'f-refund-fee', status: 'covered' },
            { factId: 'f-unknown', status: 'covered' },
          ],
        }),
        PLAN,
      ),
    ).toMatchObject({ ok: false });
    expect(
      parseCoverageCheckOutput(
        JSON.stringify({
          verdicts: [
            { factId: 'f-refund-time', status: 'covered' },
            { factId: 'f-refund-time', status: 'not_covered' },
            { factId: 'f-refund-fee', status: 'covered' },
          ],
        }),
        PLAN,
      ),
    ).toMatchObject({ ok: false });
    expect(
      parseCoverageCheckOutput(
        JSON.stringify({
          verdicts: [
            { factId: 'f-refund-time', status: 'covered' },
            { factId: 'f-refund-fee', status: 'maybe' },
          ],
        }),
        PLAN,
      ),
    ).toMatchObject({ ok: false });
  });
});

describe('CoverageGateService', () => {
  it('全部覆盖：返回 passed 所需的完整结构化结论', async () => {
    const runModel = jest.fn(async (_input: CoverageCheckModelInput) =>
      JSON.stringify({
        verdicts: [
          { factId: 'f-refund-time', status: 'covered' },
          { factId: 'f-refund-fee', status: 'covered' },
        ],
      }),
    );
    const service = new CoverageGateService(llmConfig, { runModel });

    const result = await service.check({
      plan: PLAN,
      question: '退款多久到账，手续费多少？',
      answer: '退款审核通过后 1-3 个工作日原路退回，银行转账退款手续费为 0。',
    });

    expect(result).toEqual({
      checkerVersion: COVERAGE_CHECKER_VERSION,
      verdicts: [
        { factId: 'f-refund-time', status: 'covered' },
        { factId: 'f-refund-fee', status: 'covered' },
      ],
      missingFactIds: [],
    });
    expect(runModel).toHaveBeenCalledTimes(1);
    const input = runModel.mock.calls[0][0];
    expect(input.requiredFacts).toContain('[F1] Condition: 退款审核通过后');
    expect(input.requiredFacts).toContain('[F2] Condition: 银行转账退款');
    expect(input.requiredFacts).not.toContain('f-refund-time');
    expect(input.requiredFacts).toContain('退款审核通过后');
    expect(input.requiredFacts).toContain('1-3 个工作日原路退回');
    expect(input.question).toBe('退款多久到账，手续费多少？');
    expect(input.answer).toContain('手续费为 0');
  });

  it('长 factId 不进入校验提示词，短别名结果仍返回真实 factId', async () => {
    const longIds = ['a'.repeat(64), 'b'.repeat(64)];
    const longPlan: Pick<AnswerPlan, 'factIds' | 'facts'> = {
      factIds: longIds,
      facts: PLAN.facts.map((fact, index) => ({
        ...fact,
        factId: longIds[index],
      })),
    };
    const runModel = jest.fn(async (_input: CoverageCheckModelInput) =>
      JSON.stringify({
        verdicts: [
          { factId: 'F1', status: 'covered' },
          { factId: 'F2', status: 'not_covered' },
        ],
      }),
    );
    const service = new CoverageGateService(llmConfig, { runModel });

    const result = await service.check({
      plan: longPlan,
      question: '退款多久到账，手续费多少？',
      answer: '退款审核通过后 1-3 个工作日原路退回。',
    });

    expect(runModel.mock.calls[0][0].requiredFacts).toContain('[F1]');
    expect(runModel.mock.calls[0][0].requiredFacts).not.toContain(longIds[0]);
    expect(result.verdicts).toEqual([
      { factId: longIds[0], status: 'covered' },
      { factId: longIds[1], status: 'not_covered' },
    ]);
    expect(result.missingFactIds).toEqual([longIds[1]]);
  });

  it('首次畸形输出时重试一次，重试成功则返回结果', async () => {
    const runModel = jest
      .fn()
      .mockResolvedValueOnce('not valid json')
      .mockResolvedValueOnce(
        JSON.stringify({
          verdicts: [
            { factId: 'F1', status: 'covered' },
            { factId: 'F2', status: 'covered' },
          ],
        }),
      );
    const service = new CoverageGateService(llmConfig, { runModel });

    const result = await service.check({
      plan: PLAN,
      question: '退款多久到账，手续费多少？',
      answer: '退款审核通过后 1-3 个工作日原路退回，银行转账退款手续费为 0。',
    });

    expect(runModel).toHaveBeenCalledTimes(2);
    expect(runModel.mock.calls[0][0].retryDirective).toBe('');
    expect(runModel.mock.calls[1][0].retryDirective).toContain(
      'not valid JSON',
    );
    expect(result.missingFactIds).toEqual([]);
  });

  it('部分缺失：missingFactIds 只列未覆盖的 factId', async () => {
    const runModel = jest.fn(async () =>
      JSON.stringify({
        verdicts: [
          { factId: 'f-refund-time', status: 'not_covered' },
          { factId: 'f-refund-fee', status: 'covered' },
        ],
      }),
    );
    const service = new CoverageGateService(llmConfig, { runModel });

    const result = await service.check({
      plan: PLAN,
      question: '退款多久到账，手续费多少？',
      answer: '银行转账退款手续费为 0。',
    });

    expect(result.missingFactIds).toEqual(['f-refund-time']);
    expect(result.verdicts).toEqual([
      { factId: 'f-refund-time', status: 'not_covered' },
      { factId: 'f-refund-fee', status: 'covered' },
    ]);
  });

  it('畸形输出：拒绝并抛出 malformed_output，不伪装成覆盖通过', async () => {
    const runModel = jest.fn(async () => '{"verdicts": [not valid');
    const service = new CoverageGateService(llmConfig, { runModel });

    await expect(
      service.check({
        plan: PLAN,
        question: '退款多久到账？',
        answer: '退款审核通过后 1-3 个工作日原路退回。',
      }),
    ).rejects.toMatchObject({
      name: 'CoverageCheckError',
      code: 'malformed_output',
    });
    expect(runModel).toHaveBeenCalledTimes(2);

    try {
      await service.check({
        plan: PLAN,
        question: '退款多久到账？',
        answer: '退款审核通过后 1-3 个工作日原路退回。',
      });
    } catch (err) {
      expect(err).toBeInstanceOf(CoverageCheckError);
    }
  });
});

describe('CoverageGateService.enforce', () => {
  const QUESTION = '退款多久到账，手续费多少？';
  const DRAFT = '退款审核通过后 1-3 个工作日原路退回。';

  it('首次全覆盖：passed，不触发补写', async () => {
    const runModel = jest.fn(async (_input: CoverageCheckModelInput) =>
      JSON.stringify({
        verdicts: [
          { factId: 'f-refund-time', status: 'covered' },
          { factId: 'f-refund-fee', status: 'covered' },
        ],
      }),
    );
    const runRepair = jest.fn();
    const service = new CoverageGateService(llmConfig, {
      runModel,
      runRepair,
    });

    const outcome = await service.enforce({
      plan: PLAN,
      question: QUESTION,
      draftAnswer: DRAFT,
    });

    expect(outcome).toMatchObject({
      gateStatus: 'passed',
      published: true,
      finalAnswer: DRAFT,
      missingFactIds: [],
      repairAttempts: 0,
      degradedReason: null,
      checkerVersion: COVERAGE_CHECKER_VERSION,
    });
    expect(runModel).toHaveBeenCalledTimes(1);
    expect(runRepair).not.toHaveBeenCalled();
  });

  it('补写成功：仅把缺失 factIds 交给补写，二次校验通过后 repaired', async () => {
    const runModel = jest
      .fn(async (_input: CoverageCheckModelInput) => '')
      .mockResolvedValueOnce(
        JSON.stringify({
          verdicts: [
            { factId: 'f-refund-time', status: 'covered' },
            { factId: 'f-refund-fee', status: 'not_covered' },
          ],
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          verdicts: [
            { factId: 'f-refund-time', status: 'covered' },
            { factId: 'f-refund-fee', status: 'covered' },
          ],
        }),
      );
    const runRepair = jest.fn(
      async (_input: CoverageRepairModelInput) =>
        `${DRAFT} 银行转账退款手续费为 0。`,
    );
    const service = new CoverageGateService(llmConfig, {
      runModel,
      runRepair,
    });

    const outcome = await service.enforce({
      plan: PLAN,
      question: QUESTION,
      draftAnswer: DRAFT,
    });

    expect(outcome).toMatchObject({
      gateStatus: 'repaired',
      published: true,
      finalAnswer: `${DRAFT} 银行转账退款手续费为 0。`,
      missingFactIds: [],
      repairAttempts: 1,
      degradedReason: null,
      checkerVersion: COVERAGE_CHECKER_VERSION,
    });
    expect(runModel).toHaveBeenCalledTimes(2);
    expect(runRepair).toHaveBeenCalledTimes(1);
    const repairInput = runRepair.mock.calls[0][0];
    expect(repairInput.missingFacts).toContain('[f-refund-fee]');
    expect(repairInput.missingFacts).toContain('手续费为 0');
    expect(repairInput.missingFacts).not.toContain('[f-refund-time]');
    expect(repairInput.missingFacts).not.toContain('退款审核通过后');
    expect(repairInput.question).toBe(QUESTION);
    expect(repairInput.draftAnswer).toBe(DRAFT);
    expect(repairInput.languageInstruction).toContain(
      'Reply in Simplified Chinese',
    );
  });

  it('补写目标语言来自用户问题，不跟随英文草稿', async () => {
    const runRepair = jest.fn(
      async (_input: CoverageRepairModelInput) => '中文回答',
    );
    const service = new CoverageGateService(llmConfig, {
      runModel: jest.fn(),
      runRepair,
    });

    await service.repairMissingFacts({
      plan: PLAN,
      missingFactIds: ['f-refund-fee'],
      question: '退款多久到账？',
      draftAnswer: 'Your refund will arrive soon.',
    });

    expect(runRepair.mock.calls[0][0].languageInstruction).toContain(
      'Reply in Simplified Chinese',
    );
  });

  it('补写后仍缺项：最多补写两次，达到上限仍缺项则 degraded_missing_facts', async () => {
    const missingFee = JSON.stringify({
      verdicts: [
        { factId: 'f-refund-time', status: 'covered' },
        { factId: 'f-refund-fee', status: 'not_covered' },
      ],
    });
    const runModel = jest.fn(async () => missingFee);
    const runRepair = jest.fn(async () => '仍没有手续费说明的回答');
    const service = new CoverageGateService(llmConfig, {
      runModel,
      runRepair,
    });

    const outcome = await service.enforce({
      plan: PLAN,
      question: QUESTION,
      draftAnswer: DRAFT,
    });

    expect(outcome).toMatchObject({
      gateStatus: 'degraded_missing_facts',
      published: false,
      finalAnswer: null,
      missingFactIds: ['f-refund-fee'],
      repairAttempts: 2,
      degradedReason: 'missing_facts',
      checkerVersion: COVERAGE_CHECKER_VERSION,
    });
    expect(outcome.finalAnswer).toBeNull();
    expect(runModel).toHaveBeenCalledTimes(3);
    expect(runRepair).toHaveBeenCalledTimes(2);
  });

  it('两轮补写分别补齐不同缺项：第二次补写后通过并记为 repaired(2)', async () => {
    const missingFee = JSON.stringify({
      verdicts: [
        { factId: 'f-refund-time', status: 'covered' },
        { factId: 'f-refund-fee', status: 'not_covered' },
      ],
    });
    const missingTime = JSON.stringify({
      verdicts: [
        { factId: 'f-refund-time', status: 'not_covered' },
        { factId: 'f-refund-fee', status: 'covered' },
      ],
    });
    const allCovered = JSON.stringify({
      verdicts: [
        { factId: 'f-refund-time', status: 'covered' },
        { factId: 'f-refund-fee', status: 'covered' },
      ],
    });
    const runModel = jest
      .fn()
      .mockResolvedValueOnce(missingFee)
      .mockResolvedValueOnce(missingTime)
      .mockResolvedValueOnce(allCovered);
    const runRepair = jest
      .fn()
      .mockResolvedValueOnce('第一次补写后的回答')
      .mockResolvedValueOnce('第二次补写后的完整回答');
    const service = new CoverageGateService(llmConfig, {
      runModel,
      runRepair,
    });

    const outcome = await service.enforce({
      plan: PLAN,
      question: QUESTION,
      draftAnswer: DRAFT,
    });

    expect(outcome).toMatchObject({
      gateStatus: 'repaired',
      published: true,
      finalAnswer: '第二次补写后的完整回答',
      missingFactIds: [],
      repairAttempts: 2,
      degradedReason: null,
      checkerVersion: COVERAGE_CHECKER_VERSION,
    });
    expect(runModel).toHaveBeenCalledTimes(3);
    expect(runRepair).toHaveBeenCalledTimes(2);
    expect(runRepair.mock.calls[0][0].missingFacts).toContain('[f-refund-fee]');
    expect(runRepair.mock.calls[1][0].missingFacts).toContain(
      '[f-refund-time]',
    );
    expect(runRepair.mock.calls[1][0].draftAnswer).toBe('第一次补写后的回答');
  });

  it('selectMissingFactPlan 只保留缺失事实且保持计划顺序', () => {
    const missingPlan = selectMissingFactPlan(PLAN, ['f-refund-fee']);
    expect(missingPlan.factIds).toEqual(['f-refund-fee']);
    expect(missingPlan.facts.map((fact) => fact.factId)).toEqual([
      'f-refund-fee',
    ]);
  });

  it('校验依赖超时：degraded_checker_timeout，fail-closed 不发布', async () => {
    const timeoutErr = Object.assign(new Error('request timed out'), {
      code: 'ETIMEDOUT',
    });
    const runModel = jest.fn(async (_input: CoverageCheckModelInput) => {
      throw timeoutErr;
    });
    const runRepair = jest.fn();
    const service = new CoverageGateService(llmConfig, {
      runModel,
      runRepair,
    });

    const outcome = await service.enforce({
      plan: PLAN,
      question: QUESTION,
      draftAnswer: DRAFT,
    });

    expect(outcome).toMatchObject({
      gateStatus: 'degraded_checker_timeout',
      published: false,
      finalAnswer: null,
      missingFactIds: [],
      repairAttempts: 0,
      degradedReason: 'checker_timeout',
      checkerVersion: COVERAGE_CHECKER_VERSION,
      verdicts: [],
    });
    expect(runRepair).not.toHaveBeenCalled();
  });

  it('校验依赖限流：degraded_checker_rate_limited，与超时/不可用可区分', async () => {
    const rateLimitErr = Object.assign(new Error('Too Many Requests'), {
      status: 429,
    });
    const runModel = jest.fn(async (_input: CoverageCheckModelInput) => {
      throw rateLimitErr;
    });
    const service = new CoverageGateService(llmConfig, {
      runModel,
      runRepair: jest.fn(),
    });

    const outcome = await service.enforce({
      plan: PLAN,
      question: QUESTION,
      draftAnswer: DRAFT,
    });

    expect(outcome).toMatchObject({
      gateStatus: 'degraded_checker_rate_limited',
      published: false,
      finalAnswer: null,
      degradedReason: 'checker_rate_limited',
    });
  });

  it('校验依赖不可用：degraded_checker_unavailable，与超时/限流可区分', async () => {
    const unavailableErr = Object.assign(
      new Error('connect ECONNREFUSED 127.0.0.1:443'),
      { code: 'ECONNREFUSED' },
    );
    const runModel = jest.fn(async (_input: CoverageCheckModelInput) => {
      throw unavailableErr;
    });
    const service = new CoverageGateService(llmConfig, {
      runModel,
      runRepair: jest.fn(),
    });

    const outcome = await service.enforce({
      plan: PLAN,
      question: QUESTION,
      draftAnswer: DRAFT,
    });

    expect(outcome).toMatchObject({
      gateStatus: 'degraded_checker_unavailable',
      published: false,
      finalAnswer: null,
      degradedReason: 'checker_unavailable',
    });
  });

  it('三类依赖失败的降级原因互不相同', () => {
    expect(classifyCoverageCheckerFailure('429 Too Many Requests')).toBe(
      'rate_limit',
    );
    expect(classifyCoverageCheckerFailure('judge timed out')).toBe('timeout');
    expect(classifyCoverageCheckerFailure(new Error('service down'))).toBe(
      'unavailable',
    );
  });

  it('二次校验超时：按依赖失败降级，不把补写草稿当 repaired 发布', async () => {
    const timeoutErr = Object.assign(new Error('timed out'), {
      code: 'ETIMEDOUT',
    });
    const runModel = jest
      .fn(async (_input: CoverageCheckModelInput) => '')
      .mockResolvedValueOnce(
        JSON.stringify({
          verdicts: [
            { factId: 'f-refund-time', status: 'covered' },
            { factId: 'f-refund-fee', status: 'not_covered' },
          ],
        }),
      )
      .mockRejectedValueOnce(timeoutErr);
    const runRepair = jest.fn(async () => `${DRAFT} 银行转账退款手续费为 0。`);
    const service = new CoverageGateService(llmConfig, {
      runModel,
      runRepair,
    });

    const outcome = await service.enforce({
      plan: PLAN,
      question: QUESTION,
      draftAnswer: DRAFT,
    });

    expect(outcome).toMatchObject({
      gateStatus: 'degraded_checker_timeout',
      published: false,
      finalAnswer: null,
      repairAttempts: 1,
      degradedReason: 'checker_timeout',
    });
    expect(runRepair).toHaveBeenCalledTimes(1);
  });

  it('校验器返回畸形输出：enforce fail-closed，不标记覆盖通过', async () => {
    const runModel = jest.fn(async () => 'not valid json');
    const service = new CoverageGateService(llmConfig, {
      runModel,
      runRepair: jest.fn(),
    });

    const outcome = await service.enforce({
      plan: PLAN,
      question: QUESTION,
      draftAnswer: DRAFT,
    });

    expect(outcome).toMatchObject({
      gateStatus: 'degraded_checker_unavailable',
      published: false,
      finalAnswer: null,
      degradedReason: 'checker_invalid_output',
    });
  });

  it('额外 KB 支持事实：回答含计划外事实仍 passed，不误判缺项', async () => {
    const answerWithExtra =
      '退款审核通过后 1-3 个工作日原路退回，银行转账退款手续费为 0；另外退款会原路退回原支付账户。';
    const runModel = jest.fn(async (_input: CoverageCheckModelInput) =>
      JSON.stringify({
        verdicts: [
          { factId: 'f-refund-time', status: 'covered' },
          { factId: 'f-refund-fee', status: 'covered' },
        ],
      }),
    );
    const runRepair = jest.fn();
    const service = new CoverageGateService(llmConfig, {
      runModel,
      runRepair,
    });

    const outcome = await service.enforce({
      plan: PLAN,
      question: QUESTION,
      draftAnswer: answerWithExtra,
    });

    expect(outcome).toMatchObject({
      gateStatus: 'passed',
      published: true,
      finalAnswer: answerWithExtra,
      missingFactIds: [],
      repairAttempts: 0,
      degradedReason: null,
    });
    expect(runRepair).not.toHaveBeenCalled();
    const input = runModel.mock.calls[0][0];
    expect(input.answer).toContain('另外退款会原路退回原支付账户');
    expect(input.requiredFacts).not.toContain('另外退款');
  });
});

describe('buildAnswerPlanTurnMetadata · 轮次元数据映射', () => {
  const QUESTION = '退款多久到账？';
  const DRAFT = '退款审核通过后 1-3 个工作日原路退回。';
  it('字段齐全且不改变回答正文', async () => {
    const runModel = jest.fn(async (_input: CoverageCheckModelInput) =>
      JSON.stringify({
        verdicts: [
          { factId: 'f-refund-time', status: 'covered' },
          { factId: 'f-refund-fee', status: 'covered' },
        ],
      }),
    );
    const service = new CoverageGateService(llmConfig, {
      runModel,
      runRepair: jest.fn(),
    });
    const plan = {
      planId: 'plan-1',
      knowledgeVersionId: 'kv-1',
      ...PLAN,
    };

    const outcome = await service.enforce({
      plan,
      question: QUESTION,
      draftAnswer: DRAFT,
    });
    const meta = buildAnswerPlanTurnMetadata(plan, outcome);

    expect(meta).toEqual({
      planId: 'plan-1',
      knowledgeVersionId: 'kv-1',
      factIds: ['f-refund-time', 'f-refund-fee'],
      gateStatus: 'passed',
      missingFactIds: [],
      repairAttempts: 0,
      degradedReason: null,
      checkerVersion: COVERAGE_CHECKER_VERSION,
    });
    expect(outcome.finalAnswer).toBe(DRAFT);
  });

  it('依赖失败与回答缺项的 gateStatus/degradedReason 可区分', async () => {
    const plan = { planId: 'p', knowledgeVersionId: 'kv', ...PLAN };
    const missingService = new CoverageGateService(llmConfig, {
      runModel: jest
        .fn(async (_input: CoverageCheckModelInput) =>
          JSON.stringify({
            verdicts: [
              { factId: 'f-refund-time', status: 'covered' },
              { factId: 'f-refund-fee', status: 'not_covered' },
            ],
          }),
        )
        .mockResolvedValueOnce(
          JSON.stringify({
            verdicts: [
              { factId: 'f-refund-time', status: 'covered' },
              { factId: 'f-refund-fee', status: 'not_covered' },
            ],
          }),
        )
        .mockResolvedValueOnce(
          JSON.stringify({
            verdicts: [
              { factId: 'f-refund-time', status: 'covered' },
              { factId: 'f-refund-fee', status: 'not_covered' },
            ],
          }),
        ),
      runRepair: jest.fn(async () => DRAFT),
    });
    const missingOutcome = await missingService.enforce({
      plan,
      question: QUESTION,
      draftAnswer: DRAFT,
    });

    const timeoutService = new CoverageGateService(llmConfig, {
      runModel: jest.fn(async (_input: CoverageCheckModelInput) => {
        throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
      }),
      runRepair: jest.fn(),
    });
    const failureOutcome = await timeoutService.enforce({
      plan,
      question: QUESTION,
      draftAnswer: DRAFT,
    });

    const missingMeta = buildAnswerPlanTurnMetadata(plan, missingOutcome);
    const failureMeta = buildAnswerPlanTurnMetadata(plan, failureOutcome);
    expect(missingMeta).toMatchObject({
      gateStatus: 'degraded_missing_facts',
      degradedReason: 'missing_facts',
      missingFactIds: ['f-refund-fee'],
      repairAttempts: 2,
    });
    expect(failureMeta).toMatchObject({
      gateStatus: 'degraded_checker_timeout',
      degradedReason: 'checker_timeout',
      missingFactIds: [],
      repairAttempts: 0,
    });
    expect(missingMeta.gateStatus).not.toBe(failureMeta.gateStatus);
    expect(missingMeta.degradedReason).not.toBe(failureMeta.degradedReason);
  });
});
