import {
  ANSWER_PLAN_FILTER_MAX_CANDIDATES,
  ANSWER_PLAN_FILTER_SYSTEM_PROMPT,
  ANSWER_PLAN_FILTER_VERSION,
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
  it('筛选器版本为事实级 v4', () => {
    expect(ANSWER_PLAN_FILTER_VERSION).toBe('answer-plan-filter-v4');
  });

  it('promotion 边界规则对齐 golden：完整机制必答，不因其它活动名 demote', () => {
    // 根因 1（r80/r06/rz29/rz30）：旧规则把 Flash Sale 先到先得、结算组合判为 supporting。
    expect(ANSWER_PLAN_FILTER_SYSTEM_PROMPT).toContain(
      'COMPLETE mechanism of the promotion asked about',
    );
    expect(ANSWER_PLAN_FILTER_SYSTEM_PROMPT).toContain(
      'Do NOT treat a fact as supporting merely because it names a different offer',
    );
    expect(ANSWER_PLAN_FILTER_SYSTEM_PROMPT).not.toContain(
      'rules for other promotions',
    );
  });

  it('contact 边界规则：任一渠道询问时所有渠道并必答原子化', () => {
    // 根因 2（r41/rz24）：旧规则让模型只留被点名的那条渠道，demote chat/email。
    expect(ANSWER_PLAN_FILTER_SYSTEM_PROMPT).toContain(
      'ALL support channels and their availability/online-status constraints are co-required together',
    );
    expect(ANSWER_PLAN_FILTER_SYSTEM_PROMPT).toContain(
      'do NOT select only the literally named channel',
    );
  });

  it('候选按章节分组渲染、使用事实短别名且不暴露内部 factId', () => {
    const rendered = renderAnswerPlanFilterCandidates(CANDIDATES);

    expect(rendered).toContain('## Section: Refund > Timing');
    expect(rendered).toContain('## Section: Refund > Fees');
    expect(rendered).toContain('[F1] Condition: 退款审核通过后');
    expect(rendered).toContain('Conclusion: 1-3 个工作日原路退回');
    expect(rendered).toContain('[F2]');
    expect(rendered).not.toContain('[S1]');
    expect(rendered).not.toContain('fact-timing');
    expect(rendered).not.toContain('fact-fee');
  });

  it('解析事实级 required/supporting 短别名并按候选顺序返回', () => {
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
        '```json\n{"required":["F3"],"supporting":["F1","F2"]}\n```',
        candidates,
      ),
    ).toEqual({
      ok: true,
      factIds: ['fact-timing', 'fact-timing-alt', 'fact-fee'],
      requiredFactIds: ['fact-fee'],
      supportingFactIds: ['fact-timing', 'fact-timing-alt'],
    });
    expect(
      parseAnswerPlanFilterOutput(
        JSON.stringify({ required: ['F1'], supporting: [] }),
        candidates,
      ),
    ).toEqual({
      ok: true,
      factIds: ['fact-timing'],
      requiredFactIds: ['fact-timing'],
      supportingFactIds: [],
    });
  });

  it('事实级选择不因同章节其他事实而自动扩展 required', () => {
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
    ];
    const parsed = parseAnswerPlanFilterOutput(
      JSON.stringify({ required: ['F1'], supporting: [] }),
      candidates,
    );

    expect(parsed).toEqual({
      ok: true,
      factIds: ['fact-timing'],
      requiredFactIds: ['fact-timing'],
      supportingFactIds: [],
    });
  });

  it('required 必须非空；未知、重复、重叠、旧章节字段与畸形输出可重试', () => {
    expect(
      parseAnswerPlanFilterOutput(
        '{"required":[],"supporting":[]}',
        CANDIDATES,
      ),
    ).toMatchObject({ ok: false, retryable: true });
    expect(
      parseAnswerPlanFilterOutput(
        '{"required":[],"supporting":["F1"]}',
        CANDIDATES,
      ),
    ).toMatchObject({ ok: false, retryable: true });

    for (const raw of [
      'not json',
      '[]',
      '{"required":"F1","supporting":[]}',
      '{"required":["F1"]}',
      '{"required":["F1"],"supporting":"F2"}',
      '{"required":["S1"],"supporting":[]}',
      '{"required":["F3"],"supporting":[]}',
      '{"required":["F1","F1"],"supporting":[]}',
      '{"required":["F1"],"supporting":["F1"]}',
      '{"required":[1],"supporting":[]}',
      '{"core":["S1"],"supporting":["S2"]}',
      '{"sections":["F1"]}',
    ]) {
      const parsed = parseAnswerPlanFilterOutput(raw, CANDIDATES);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.retryable).toBe(true);
    }
  });

  it('选中事实数超过 40 条仍成功，不再按条数拒绝', () => {
    const candidates = Array.from({ length: 41 }, (_, i) => ({
      factId: `f-${i}`,
      condition: `c-${i}`,
      conclusion: `k-${i}`,
      sourceSectionPath: null,
    }));
    const parsed = parseAnswerPlanFilterOutput(
      JSON.stringify({
        required: candidates.map((_, i) => `F${i + 1}`),
        supporting: [],
      }),
      candidates,
    );

    expect(parsed).toEqual({
      ok: true,
      factIds: candidates.map((fact) => fact.factId),
      requiredFactIds: candidates.map((fact) => fact.factId),
      supportingFactIds: [],
    });
  });

  it('成功筛选只把问题与候选事实交给模型，并返回 required/supporting 事实子集', async () => {
    const runModel = jest.fn(
      async (_input: any): Promise<string> =>
        '{"required":["F2"],"supporting":["F1"]}',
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
          priority: 'required',
        },
      ],
    });
    expect(runModel).toHaveBeenCalledTimes(1);
    const input = runModel.mock.calls[0][0];
    expect(input.question).toBe('退款手续费多少？');
    expect(input.candidateFacts).toContain('## Section: Refund > Fees');
    expect(input.candidateFacts).not.toContain('expectedAnswer');
    expect(input.candidateFacts).not.toContain('requiredFacts');
    expect(input.retryDirective).toBe('');
  });

  it('模型返回 41 条 required 事实仍成功，不再降级为 too_many_selected', async () => {
    const candidates = Array.from({ length: 41 }, (_, i) => ({
      factId: `f-${i}`,
      condition: `c-${i}`,
      conclusion: `k-${i}`,
      sourceSectionPath: null,
    }));
    const runModel = jest.fn(async () =>
      JSON.stringify({
        required: candidates.map((_, i) => `F${i + 1}`),
        supporting: [],
      }),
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
      expect(result.facts.every((fact) => fact.priority === 'required')).toBe(
        true,
      );
    }
    expect(runModel).toHaveBeenCalledTimes(1);
  });

  it('畸形输出最多重试一次，第二次合法即成功', async () => {
    const runModel = jest
      .fn()
      .mockResolvedValueOnce('not json')
      .mockResolvedValueOnce('{"required":["F1"],"supporting":[]}');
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

  it('首次空 required 带纠偏提示重试一次，第二次合法即成功', async () => {
    const runModel = jest
      .fn()
      .mockResolvedValueOnce('{"required":[],"supporting":["F1"]}')
      .mockResolvedValueOnce('{"required":["F2"],"supporting":[]}');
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
      'selected no required facts',
    );
  });

  it('连续两次空 required 才降级，不注入全量候选', async () => {
    const runModel = jest.fn(async () => '{"required":[],"supporting":["F1"]}');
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
    const runModel = jest.fn(async () => '{"required":["F1"],"supporting":[]}');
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
