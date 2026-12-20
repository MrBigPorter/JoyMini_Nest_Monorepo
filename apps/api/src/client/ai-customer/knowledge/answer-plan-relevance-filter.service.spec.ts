import {
  ANSWER_PLAN_FILTER_MAX_CANDIDATES,
  ANSWER_PLAN_FILTER_MAX_SELECTED,
  AnswerPlanRelevanceFilterService,
  parseAnswerPlanFilterOutput,
  renderAnswerPlanFilterCandidates,
} from './answer-plan-relevance-filter.service';

const CANDIDATES = [
  {
    factId: 'fact-timing',
    condition: '退款审核通过后',
    conclusion: '1-3 个工作日原路退回',
    sourceSectionPath: 'Refund > Timing',
  },
  {
    factId: 'fact-fee',
    condition: '银行转账退款',
    conclusion: '手续费为 0',
    sourceSectionPath: 'Refund > Fees',
  },
];

describe('AnswerPlanRelevanceFilterService', () => {
  it('候选按章节分组渲染、使用短别名且不暴露内部 factId', () => {
    const rendered = renderAnswerPlanFilterCandidates(CANDIDATES);

    expect(rendered).toContain('## Section: Refund > Timing');
    expect(rendered).toContain('## Section: Refund > Fees');
    expect(rendered).toContain('[F1] Condition: 退款审核通过后');
    expect(rendered).toContain('Conclusion: 1-3 个工作日原路退回');
    expect(rendered).toContain('[F2]');
    expect(rendered).not.toContain('fact-timing');
    expect(rendered).not.toContain('fact-fee');
  });

  it('解析短别名与真实 factId，并按候选顺序返回', () => {
    expect(
      parseAnswerPlanFilterOutput(
        '```json\n{"selected":["F2","F1"]}\n```',
        CANDIDATES,
      ),
    ).toEqual({
      ok: true,
      factIds: ['fact-timing', 'fact-fee'],
    });
    expect(
      parseAnswerPlanFilterOutput(
        JSON.stringify({ selected: ['fact-fee'] }),
        CANDIDATES,
      ),
    ).toEqual({
      ok: true,
      factIds: ['fact-fee'],
    });
  });

  it('空选择合法但由服务降级；未知、重复与畸形输出可重试', () => {
    expect(parseAnswerPlanFilterOutput('{"selected":[]}', CANDIDATES)).toEqual({
      ok: true,
      factIds: [],
    });

    for (const raw of [
      'not json',
      '[]',
      '{"selected":"F1"}',
      '{"selected":["F3"]}',
      '{"selected":["F1","fact-timing"]}',
      '{"selected":[1]}',
    ]) {
      const parsed = parseAnswerPlanFilterOutput(raw, CANDIDATES);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.retryable).toBe(true);
    }
  });

  it('选中数量超过上限不可重试并返回失败', () => {
    const candidates = Array.from({ length: 41 }, (_, i) => ({
      factId: `f-${i}`,
      condition: `c-${i}`,
      conclusion: `k-${i}`,
      sourceSectionPath: null,
    }));
    const selected = candidates.map((_, i) => `F${i + 1}`);
    const parsed = parseAnswerPlanFilterOutput(
      JSON.stringify({ selected }),
      candidates,
    );

    expect(parsed).toEqual({
      ok: false,
      reason: `selected facts exceed limit (41 > ${ANSWER_PLAN_FILTER_MAX_SELECTED})`,
      retryable: false,
    });
  });

  it('成功筛选只把问题与候选事实交给模型，并返回候选子集', async () => {
    const runModel = jest.fn(
      async (_input: any): Promise<string> => '{"selected":["F2"]}',
    );
    const service = new AnswerPlanRelevanceFilterService({} as any, {
      runModel,
    });

    const result = await service.filterRelevantFacts({
      question: '退款手续费多少？',
      candidates: CANDIDATES.map((fact) => ({
        ...fact,
        // 即使调用方误带评测字段，也不会进入模型输入或返回结果。
        expectedAnswer: '不应出现',
        requiredFacts: ['不应出现'],
      })) as any,
    });

    expect(result).toEqual({
      ok: true,
      facts: [
        {
          factId: 'fact-fee',
          condition: '银行转账退款',
          conclusion: '手续费为 0',
          sourceSectionPath: 'Refund > Fees',
        },
      ],
    });
    expect(runModel).toHaveBeenCalledTimes(1);
    const input = runModel.mock.calls[0][0];
    expect(input.question).toBe('退款手续费多少？');
    expect(input.candidateFacts).toContain('[F2]');
    expect(input.candidateFacts).not.toContain('expectedAnswer');
    expect(input.candidateFacts).not.toContain('requiredFacts');
    expect(input.retryDirective).toBe('');
  });

  it('畸形输出最多重试一次，第二次合法即成功', async () => {
    const runModel = jest
      .fn()
      .mockResolvedValueOnce('not json')
      .mockResolvedValueOnce('{"selected":["F1"]}');
    const service = new AnswerPlanRelevanceFilterService({} as any, {
      runModel,
    });

    const result = await service.filterRelevantFacts({
      question: '退款多久到账？',
      candidates: CANDIDATES,
    });

    expect(result.ok).toBe(true);
    expect(runModel).toHaveBeenCalledTimes(2);
    expect(runModel.mock.calls[1][0].retryDirective).toContain('invalid');
  });

  it('连续两次畸形输出返回 invalid_output', async () => {
    const runModel = jest.fn(async () => 'not json');
    const service = new AnswerPlanRelevanceFilterService({} as any, {
      runModel,
    });

    const result = await service.filterRelevantFacts({
      question: '退款多久到账？',
      candidates: CANDIDATES,
    });

    expect(result).toEqual({ ok: false, reason: 'invalid_output' });
    expect(runModel).toHaveBeenCalledTimes(2);
  });

  it('首次空选择带提示重试一次，第二次合法即成功', async () => {
    const runModel = jest
      .fn()
      .mockResolvedValueOnce('{"selected":[]}')
      .mockResolvedValueOnce('{"selected":["F2"]}');
    const service = new AnswerPlanRelevanceFilterService({} as any, {
      runModel,
    });

    const result = await service.filterRelevantFacts({
      question: '退款手续费多少？',
      candidates: CANDIDATES,
    });

    expect(result.ok).toBe(true);
    expect(runModel).toHaveBeenCalledTimes(2);
    expect(runModel.mock.calls[0][0].retryDirective).toBe('');
    expect(runModel.mock.calls[1][0].retryDirective).toContain(
      'selected no facts',
    );
  });

  it('连续两次空选择才降级，不注入全量候选', async () => {
    const runModel = jest.fn(async () => '{"selected":[]}');
    const service = new AnswerPlanRelevanceFilterService({} as any, {
      runModel,
    });

    const result = await service.filterRelevantFacts({
      question: '不在知识库的问题',
      candidates: CANDIDATES,
    });

    expect(result).toEqual({ ok: false, reason: 'empty_selection' });
    expect(runModel).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['timeout', Object.assign(new Error('request timeout'), {}), 'timeout'],
    [
      'rate_limited',
      Object.assign(new Error('429 rate limit'), { status: 429 }),
      'rate_limited',
    ],
    ['unavailable', new Error('connection refused'), 'unavailable'],
  ])('模型调用异常 %s 不重试并降级', async (_name, error, reason) => {
    const runModel = jest.fn(async () => {
      throw error;
    });
    const service = new AnswerPlanRelevanceFilterService({} as any, {
      runModel,
    });

    const result = await service.filterRelevantFacts({
      question: '退款多久到账？',
      candidates: CANDIDATES,
    });

    expect(result).toEqual({ ok: false, reason });
    expect(runModel).toHaveBeenCalledTimes(1);
  });

  it('候选数超过上限时不调用模型', async () => {
    const runModel = jest.fn(async () => '{"selected":["F1"]}');
    const service = new AnswerPlanRelevanceFilterService({} as any, {
      runModel,
    });
    const candidates = Array.from(
      { length: ANSWER_PLAN_FILTER_MAX_CANDIDATES + 1 },
      (_, i) => ({
        factId: `f-${i}`,
        condition: 'c',
        conclusion: 'k',
        sourceSectionPath: null,
      }),
    );

    const result = await service.filterRelevantFacts({
      question: '退款多久到账？',
      candidates,
    });

    expect(result).toEqual({ ok: false, reason: 'too_many_candidates' });
    expect(runModel).not.toHaveBeenCalled();
  });

  it('超过选中上限直接返回 too_many_selected 且不重试', async () => {
    const candidates = Array.from({ length: 41 }, (_, i) => ({
      factId: `f-${i}`,
      condition: `c-${i}`,
      conclusion: `k-${i}`,
      sourceSectionPath: null,
    }));
    const runModel = jest.fn(async () =>
      JSON.stringify({
        selected: candidates.map((_, i) => `F${i + 1}`),
      }),
    );
    const service = new AnswerPlanRelevanceFilterService({} as any, {
      runModel,
    });

    const result = await service.filterRelevantFacts({
      question: '退款多久到账？',
      candidates,
    });

    expect(result).toEqual({ ok: false, reason: 'too_many_selected' });
    expect(runModel).toHaveBeenCalledTimes(1);
  });
});
