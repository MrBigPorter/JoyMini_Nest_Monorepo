import {
  ANSWER_PLAN_FILTER_MAX_CANDIDATES,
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
  it('候选按章节分组渲染、使用章节短别名且不暴露内部 factId', () => {
    const rendered = renderAnswerPlanFilterCandidates(CANDIDATES);

    expect(rendered).toContain('## [S1] Section: Refund > Timing');
    expect(rendered).toContain('## [S2] Section: Refund > Fees');
    expect(rendered).toContain('[F1] Condition: 退款审核通过后');
    expect(rendered).toContain('Conclusion: 1-3 个工作日原路退回');
    expect(rendered).toContain('[F2]');
    expect(rendered).not.toContain('fact-timing');
    expect(rendered).not.toContain('fact-fee');
  });

  it('解析 core/supporting 章节短别名，选中章节内全部事实并按候选顺序返回', () => {
    const candidates = [
      {
        factId: 'fact-timing',
        condition: '退款审核通过后',
        conclusion: '1-3 个工作日原路退回',
        sourceSectionPath: 'Refund > Timing',
      },
      {
        factId: 'fact-timing-alt',
        condition: '节假日退款',
        conclusion: '顺延到工作日',
        sourceSectionPath: 'Refund > Timing',
      },
      {
        factId: 'fact-fee',
        condition: '银行转账退款',
        conclusion: '手续费为 0',
        sourceSectionPath: 'Refund > Fees',
      },
    ];

    expect(
      parseAnswerPlanFilterOutput(
        '```json\n{"core":["S2"],"supporting":["S1"]}\n```',
        candidates,
      ),
    ).toEqual({
      ok: true,
      factIds: ['fact-timing', 'fact-timing-alt', 'fact-fee'],
      coreFactIds: ['fact-fee'],
      supportingFactIds: ['fact-timing', 'fact-timing-alt'],
    });
    expect(
      parseAnswerPlanFilterOutput(
        JSON.stringify({ core: ['S1'], supporting: [] }),
        candidates,
      ),
    ).toEqual({
      ok: true,
      factIds: ['fact-timing', 'fact-timing-alt'],
      coreFactIds: ['fact-timing', 'fact-timing-alt'],
      supportingFactIds: [],
    });
  });

  it('空选择合法但由服务降级；未知、重复、缺失字段与畸形输出可重试', () => {
    expect(
      parseAnswerPlanFilterOutput('{"core":[],"supporting":[]}', CANDIDATES),
    ).toEqual({
      ok: true,
      factIds: [],
      coreFactIds: [],
      supportingFactIds: [],
    });

    for (const raw of [
      'not json',
      '[]',
      '{"core":"S1","supporting":[]}',
      '{"core":["S1"]}',
      '{"core":[],"supporting":"S2"}',
      '{"core":["S3"],"supporting":[]}',
      '{"core":["S1","S1"],"supporting":[]}',
      '{"core":["S1"],"supporting":["S1"]}',
      '{"core":[1],"supporting":[]}',
      '{"sections":["S1"]}',
    ]) {
      const parsed = parseAnswerPlanFilterOutput(raw, CANDIDATES);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.retryable).toBe(true);
    }
  });

  it('选中章节事实数超过 40 条仍成功，不再按条数拒绝', () => {
    const candidates = Array.from({ length: 41 }, (_, i) => ({
      factId: `f-${i}`,
      condition: `c-${i}`,
      conclusion: `k-${i}`,
      sourceSectionPath: null,
    }));
    const parsed = parseAnswerPlanFilterOutput(
      JSON.stringify({ core: ['S1'], supporting: [] }),
      candidates,
    );

    expect(parsed).toEqual({
      ok: true,
      factIds: candidates.map((fact) => fact.factId),
      coreFactIds: candidates.map((fact) => fact.factId),
      supportingFactIds: [],
    });
  });

  it('成功筛选只把问题与候选事实交给模型，并返回带优先级的选中事实子集', async () => {
    const runModel = jest.fn(
      async (_input: any): Promise<string> =>
        '{"core":["S2"],"supporting":["S1"]}',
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
          factId: 'fact-timing',
          condition: '退款审核通过后',
          conclusion: '1-3 个工作日原路退回',
          sourceSectionPath: 'Refund > Timing',
          priority: 'supporting',
        },
        {
          factId: 'fact-fee',
          condition: '银行转账退款',
          conclusion: '手续费为 0',
          sourceSectionPath: 'Refund > Fees',
          priority: 'core',
        },
      ],
    });
    expect(runModel).toHaveBeenCalledTimes(1);
    const input = runModel.mock.calls[0][0];
    expect(input.question).toBe('退款手续费多少？');
    expect(input.candidateFacts).toContain('[S2] Section: Refund > Fees');
    expect(input.candidateFacts).not.toContain('expectedAnswer');
    expect(input.candidateFacts).not.toContain('requiredFacts');
    expect(input.retryDirective).toBe('');
  });

  it('模型返回 41 条事实仍成功，不再降级为 too_many_selected', async () => {
    const candidates = Array.from({ length: 41 }, (_, i) => ({
      factId: `f-${i}`,
      condition: `c-${i}`,
      conclusion: `k-${i}`,
      sourceSectionPath: null,
    }));
    const runModel = jest.fn(async () =>
      JSON.stringify({ core: ['S1'], supporting: [] }),
    );
    const service = new AnswerPlanRelevanceFilterService({} as any, {
      runModel,
    });

    const result = await service.filterRelevantFacts({
      question: '退款多久到账？',
      candidates,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.facts).toHaveLength(41);
      expect(result.facts.every((fact) => fact.priority === 'core')).toBe(true);
    }
    expect(runModel).toHaveBeenCalledTimes(1);
  });

  it('畸形输出最多重试一次，第二次合法即成功', async () => {
    const runModel = jest
      .fn()
      .mockResolvedValueOnce('not json')
      .mockResolvedValueOnce('{"core":["S1"],"supporting":[]}');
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
      .mockResolvedValueOnce('{"core":[],"supporting":[]}')
      .mockResolvedValueOnce('{"core":["S2"],"supporting":[]}');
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
      'selected no sections',
    );
  });

  it('连续两次空选择才降级，不注入全量候选', async () => {
    const runModel = jest.fn(async () => '{"core":[],"supporting":[]}');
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
    const runModel = jest.fn(async () => '{"core":["S1"],"supporting":[]}');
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
});
