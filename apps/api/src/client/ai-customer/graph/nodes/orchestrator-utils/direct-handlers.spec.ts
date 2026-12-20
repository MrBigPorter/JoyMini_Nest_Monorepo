import { HumanMessage } from '@langchain/core/messages';
import { Logger } from '@nestjs/common';
import {
  buildGeneralChatContext,
  generateKnowledgeAnswer,
  handleGeneralChat,
  handleRagQuery,
  prepareRagContext,
  retrieveKnowledge,
  toRagCitations,
} from './direct-handlers';
import { createLlmFromConfig } from '@api/client/ai-customer/graph/llm-factory';
import { CoverageGateService } from '@api/client/ai-customer/knowledge/coverage-gate.service';

// 合成/生成阶段的模型调用：必须包成 Runnable，pipe 才会真正走 invoke。
const invokeMock = jest.fn(async (_input?: any) => ({
  content: '答案：5-8 个工作日。',
}));
jest.mock('@api/client/ai-customer/graph/llm-factory', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { RunnableLambda } = require('@langchain/core/runnables');
  const actual = jest.requireActual(
    '@api/client/ai-customer/graph/llm-factory',
  );
  const createModel = jest.fn(() => RunnableLambda.from(invokeMock));
  return {
    ...actual,
    createLLM: createModel,
    createLlmFromConfig: createModel,
  };
});

jest.mock('@api/admin/ai-config/ai-config.runtime', () => ({
  getAiConfig: jest.fn(),
}));

import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';

describe('toRagCitations', () => {
  it('保留引用元数据，并截断内容预览', () => {
    const longContent = 'x'.repeat(1800);
    const citations = toRagCitations([
      {
        chunkId: 'chunk-1',
        chunkIndex: 0,
        content: longContent,
        documentId: 'doc-1',
        title: 'Refund Policy',
        domain: 'order',
        docId: 'refund-policy',
        keywords: ['refund'],
        priority: 'P0',
        contentType: 'policy',
        score: 0.91,
      },
    ]);

    expect(citations).toEqual([
      {
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        docId: 'refund-policy',
        title: 'Refund Policy',
        domain: 'order',
        score: 0.91,
        content: 'x'.repeat(1500),
      },
    ]);
  });
});

const chunk = {
  chunkId: 'chunk-1',
  chunkIndex: 0,
  content: 'Delivery takes 5-8 business days.',
  documentId: 'doc-1',
  title: 'Shipping Policy',
  domain: 'order',
  docId: 'shipping-policy',
  keywords: ['shipping'],
  priority: 'P0',
  contentType: 'policy',
  score: 0.9,
};

describe('retrieveKnowledge · 双语检索', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getAiConfig as jest.Mock).mockReset();
  });

  it('改写成功 → 原问句 + 英文变体一起检索', async () => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };
    const rewriteService = { rewrite: jest.fn(async () => 'shipping time') };

    const results = await retrieveKnowledge(
      '多久发货',
      ragService as any,
      rewriteService as any,
    );

    expect(ragService.retrieve).toHaveBeenCalledWith('多久发货', {
      topK: 5,
      queryVariants: ['shipping time'],
    });
    expect(results).toEqual([chunk]);
  });

  it('改写失败 → 只用原问句，不阻塞检索', async () => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };
    const rewriteService = {
      rewrite: jest.fn(async () => {
        throw new Error('model timeout');
      }),
    };

    await retrieveKnowledge(
      '多久发货',
      ragService as any,
      rewriteService as any,
    );

    expect(ragService.retrieve).toHaveBeenCalledWith('多久发货', {
      topK: 5,
      queryVariants: undefined,
    });
  });

  it('没有改写服务 → 只用原问句', async () => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };

    await retrieveKnowledge('多久发货', ragService as any);

    expect(ragService.retrieve).toHaveBeenCalledWith('多久发货', {
      topK: 5,
      queryVariants: undefined,
    });
  });

  it('配置中心改 answerTopK → 检索条数跟随配置', async () => {
    (getAiConfig as jest.Mock).mockReturnValue(8);
    const ragService = { retrieve: jest.fn(async () => [chunk]) };

    await retrieveKnowledge('多久发货', ragService as any);

    expect(ragService.retrieve).toHaveBeenCalledWith('多久发货', {
      topK: 8,
      queryVariants: undefined,
    });
  });
});

describe('handleRagQuery · 预取结果复用', () => {
  beforeEach(() => jest.clearAllMocks());

  const state = (text: string) =>
    ({ messages: [new HumanMessage(text)], userMemory: '' }) as any;

  it('传入预取结果时不再检索一次', async () => {
    const ragService = { retrieve: jest.fn() };

    const result = await handleRagQuery(
      state('退款多久到账'),
      {} as any,
      ragService as any,
      null,
      {
        prefetchedResults: [chunk],
      },
    );

    expect(ragService.retrieve).not.toHaveBeenCalled();
    expect(result.ragSources?.map((s: any) => s.docId)).toEqual([
      'shipping-policy',
    ]);
  });

  it('RAG 回答使用 temperature 0 降低生成波动', async () => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };

    await handleRagQuery(
      state('退款多久到账'),
      {} as any,
      ragService as any,
      null,
      {},
    );

    expect(createLlmFromConfig).toHaveBeenCalledWith(expect.anything(), {
      temperature: 0,
    });
  });

  it('改写失败不影响用户可见回答', async () => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };
    const rewriteOk = { rewrite: jest.fn(async () => 'shipping time') };
    const rewriteFails = { rewrite: jest.fn(async () => null) };

    const withRewrite = await handleRagQuery(
      state('退款多久到账'),
      {} as any,
      ragService as any,
      null,
      { queryRewriteService: rewriteOk as any },
    );
    const withoutRewrite = await handleRagQuery(
      state('退款多久到账'),
      {} as any,
      ragService as any,
      null,
      { queryRewriteService: rewriteFails as any },
    );

    const lastContent = (r: any) => r.messages[r.messages.length - 1].content;
    expect(lastContent(withRewrite)).toBe(lastContent(withoutRewrite));
  });
});

describe('direct-handlers · 同轮上下文覆盖', () => {
  const oldState = {
    activeEntity: '',
    slots: { codeword: '旧暗号' },
    corrections: [],
    unresolved: [],
  };
  const nextState = {
    ...oldState,
    slots: { codeword: '紫色小猫' },
  };

  const stateWith = (contextState: any) =>
    ({
      messages: [new HumanMessage('你好')],
      userMemory: '',
      rollingSummary: '',
      pendingConfirm: null,
      contextState,
    }) as any;

  const logger = () =>
    ({ log: jest.fn(), debug: jest.fn(), warn: jest.fn() }) as any;

  beforeEach(() => jest.clearAllMocks());

  it('buildGeneralChatContext 优先使用传入状态', () => {
    const { conversationContext } = buildGeneralChatContext(
      stateWith(oldState),
      nextState,
    );

    expect(conversationContext).toContain('紫色小猫');
    expect(conversationContext).not.toContain('旧暗号');
  });

  it('prepareRagContext 优先使用传入状态', () => {
    const { summary } = prepareRagContext(
      stateWith(oldState),
      [chunk],
      null,
      nextState,
    );

    expect(summary).toContain('紫色小猫');
    expect(summary).not.toContain('旧暗号');
  });

  it('handleGeneralChat 把传入状态注入 prompt', async () => {
    await handleGeneralChat(
      stateWith(oldState),
      {} as any,
      logger(),
      nextState,
    );

    const calls = invokeMock.mock.calls as any[];
    const rendered = JSON.stringify(calls[calls.length - 1]?.[0]);
    expect(rendered).toContain('紫色小猫');
    expect(rendered).not.toContain('旧暗号');
  });

  it('handleRagQuery 的 fallback 也使用传入状态', async () => {
    const ragService = { retrieve: jest.fn(async () => []) };

    await handleRagQuery(
      stateWith(oldState),
      {} as any,
      ragService as any,
      null,
      undefined,
      nextState,
    );

    const calls = invokeMock.mock.calls as any[];
    const rendered = JSON.stringify(calls[calls.length - 1]?.[0]);
    expect(rendered).toContain('紫色小猫');
    expect(rendered).not.toContain('旧暗号');
  });
});

describe('handleRagQuery · 覆盖闸门元数据与可观测性', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getAiConfig as jest.Mock).mockReset();
  });

  const state = () =>
    ({ messages: [new HumanMessage('退款多久到账')], userMemory: '' }) as any;

  const plan = {
    planId: 'plan-1',
    questionFingerprint: 'fp-1',
    knowledgeVersionId: 'kv-1',
    factIds: ['f-refund-fee', 'f-refund-time'],
    facts: [
      {
        factId: 'f-refund-fee',
        documentId: 'doc-1',
        documentVersion: 1,
        condition: '退款申请审核通过',
        conclusion: '不收取手续费',
        sourceChunkId: 'chunk-1',
        sourceSectionPath: 'refund-fee',
        ordinal: 0,
      },
      {
        factId: 'f-refund-time',
        documentId: 'doc-1',
        documentVersion: 1,
        condition: '原路退回',
        conclusion: '1-3 个工作日到账',
        sourceChunkId: 'chunk-1',
        sourceSectionPath: 'refund-time',
        ordinal: 1,
      },
    ],
  };

  const coveredVerdicts = JSON.stringify({
    verdicts: [
      { factId: 'f-refund-fee', status: 'covered' },
      { factId: 'f-refund-time', status: 'covered' },
    ],
  });

  const makeOptions = (overrides: Record<string, any> = {}) => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };
    const answerPlanService = {
      planForQuestion: jest.fn(async (): Promise<any> => plan),
    };
    const gate = new CoverageGateService({} as any, {
      runModel: jest.fn(async () => coveredVerdicts),
      runRepair: jest.fn(async ({ draftAnswer }: any) => draftAnswer),
    });
    return {
      ragService,
      answerPlanService,
      gate,
      options: {
        prefetchedResults: [chunk],
        answerPlanService: answerPlanService as any,
        coverageGateService: gate,
        ...overrides,
      },
    };
  };

  it('通过时记录完整 answerPlan 元数据且回答正文不变', async () => {
    const { ragService, answerPlanService, options } = makeOptions();

    const result = await handleRagQuery(
      state(),
      {} as any,
      ragService as any,
      null,
      options,
    );

    expect(answerPlanService.planForQuestion).toHaveBeenCalledWith({
      question: '退款多久到账',
      retrievedHits: [
        {
          chunkId: 'chunk-1',
          documentId: 'doc-1',
          resultKind: undefined,
          includedSections: undefined,
        },
      ],
      planTokenBudget: expect.any(Number),
    });
    const messages = result.messages ?? [];
    const last = messages[messages.length - 1] as any;
    // passed 时闸门返回的 finalAnswer 与草稿逐字一致，元数据不改变回答正文。
    expect(last.content).toBe('答案：5-8 个工作日。');
    expect(result.answerPlan).toEqual({
      planId: 'plan-1',
      knowledgeVersionId: 'kv-1',
      factIds: ['f-refund-fee', 'f-refund-time'],
      gateStatus: 'passed',
      missingFactIds: [],
      repairAttempts: 0,
      degradedReason: null,
      checkerVersion: 'coverage-check-v1',
    });
    expect(result.transferToHuman).toBeUndefined();
    expect(result.ragSources).toHaveLength(1);
  });

  it('把交付章节/分块与相关性筛选器传给 Planner；筛选降级走旧 prompt 且不调用闸门', async () => {
    const relevanceFilter = { filterRelevantFacts: jest.fn() };
    const deliveredResult = {
      ...chunk,
      matchedChunkIds: ['chunk-1', 'chunk-2'],
      includedSections: ['Shipping Policy > Delivery'],
    };
    const { ragService, answerPlanService, gate, options } = makeOptions({
      prefetchedResults: [deliveredResult],
      answerPlanRelevanceFilter: relevanceFilter,
    });
    const enforceSpy = jest.spyOn(gate, 'enforce');
    answerPlanService.planForQuestion.mockResolvedValueOnce(null);

    const result = await handleRagQuery(
      state(),
      {} as any,
      ragService as any,
      null,
      options,
    );

    expect(answerPlanService.planForQuestion).toHaveBeenCalledWith({
      question: '退款多久到账',
      retrievedHits: [
        {
          chunkId: 'chunk-1',
          documentId: 'doc-1',
          resultKind: undefined,
          includedSections: ['Shipping Policy > Delivery'],
          chunkIds: ['chunk-1', 'chunk-2'],
        },
      ],
      relevanceFilter,
      planTokenBudget: expect.any(Number),
    });
    expect(enforceSpy).not.toHaveBeenCalled();
    expect(result.answerPlan).toBeNull();
    expect(result.transferToHuman).toBeUndefined();
    const calls = invokeMock.mock.calls as any[];
    const rendered = JSON.stringify(calls[calls.length - 1]?.[0]);
    expect(rendered).not.toContain('Required Facts Plan');
  });

  it('未完整交付的命中不会传给 planner', async () => {
    const huge = { ...chunk, preassembled: true, content: 'x'.repeat(50_000) };
    const relevanceFilter = { filterRelevantFacts: jest.fn() };
    const { ragService, answerPlanService, gate, options } = makeOptions({
      prefetchedResults: [huge],
      answerPlanRelevanceFilter: relevanceFilter,
    });
    const enforceSpy = jest.spyOn(gate, 'enforce');
    answerPlanService.planForQuestion.mockResolvedValueOnce(null);

    await handleRagQuery(state(), {} as any, ragService as any, null, options);

    expect(answerPlanService.planForQuestion).toHaveBeenCalledWith({
      question: '退款多久到账',
      retrievedHits: [],
      relevanceFilter,
      planTokenBudget: expect.any(Number),
    });
    expect(enforceSpy).not.toHaveBeenCalled();
  });

  it('补写后仍缺项与校验依赖超时可通过降级原因和缺失事实区分', async () => {
    const missingGate = new CoverageGateService({} as any, {
      runModel: jest.fn(async () =>
        JSON.stringify({
          verdicts: [
            { factId: 'f-refund-fee', status: 'not_covered' },
            { factId: 'f-refund-time', status: 'covered' },
          ],
        }),
      ),
      runRepair: jest.fn(async ({ draftAnswer }: any) => draftAnswer),
    });
    const timeoutGate = new CoverageGateService({} as any, {
      runModel: jest.fn(async () => {
        throw new Error('request timeout');
      }),
      runRepair: jest.fn(async ({ draftAnswer }: any) => draftAnswer),
    });
    const ragService = { retrieve: jest.fn(async () => [chunk]) };

    const missingResult = await handleRagQuery(
      state(),
      {} as any,
      ragService as any,
      null,
      {
        prefetchedResults: [chunk],
        answerPlan: plan,
        coverageGateService: missingGate,
      },
    );
    const timeoutResult = await handleRagQuery(
      state(),
      {} as any,
      ragService as any,
      null,
      {
        prefetchedResults: [chunk],
        answerPlan: plan,
        coverageGateService: timeoutGate,
      },
    );

    expect(missingResult.answerPlan).toEqual({
      planId: 'plan-1',
      knowledgeVersionId: 'kv-1',
      factIds: ['f-refund-fee', 'f-refund-time'],
      gateStatus: 'degraded_missing_facts',
      missingFactIds: ['f-refund-fee'],
      repairAttempts: 2,
      degradedReason: 'missing_facts',
      checkerVersion: 'coverage-check-v1',
    });
    expect(timeoutResult.answerPlan).toEqual({
      planId: 'plan-1',
      knowledgeVersionId: 'kv-1',
      factIds: ['f-refund-fee', 'f-refund-time'],
      gateStatus: 'degraded_checker_timeout',
      missingFactIds: [],
      repairAttempts: 0,
      degradedReason: 'checker_timeout',
      checkerVersion: 'coverage-check-v1',
    });

    // 两种降级都 fail-closed：不发布草稿、不带引用、转人工兜底。
    for (const result of [missingResult, timeoutResult]) {
      const messages = result.messages ?? [];
      const last = messages[messages.length - 1] as any;
      expect(last.content).not.toBe('答案：5-8 个工作日。');
      expect(result.ragSources).toEqual([]);
      expect(result.transferToHuman).toBe(true);
    }
    expect(missingResult.transferReason).toBe('coverage_gate_missing_facts');
    expect(timeoutResult.transferReason).toBe('coverage_gate_checker_timeout');
    // 依赖失败不得被记为回答缺项。
    expect(timeoutResult.answerPlan?.missingFactIds).toEqual([]);
    expect(timeoutResult.answerPlan?.degradedReason).not.toBe(
      missingResult.answerPlan?.degradedReason,
    );
  });

  it('核心生成函数 fail-closed 不发布草稿，也不携带转人工副作用', async () => {
    const missingGate = new CoverageGateService({} as any, {
      runModel: jest.fn(async () =>
        JSON.stringify({
          verdicts: [
            { factId: 'f-refund-fee', status: 'not_covered' },
            { factId: 'f-refund-time', status: 'covered' },
          ],
        }),
      ),
      runRepair: jest.fn(async ({ draftAnswer }: any) => draftAnswer),
    });
    const ragService = { retrieve: jest.fn(async () => [chunk]) };

    const result = await generateKnowledgeAnswer(
      state(),
      {} as any,
      ragService as any,
      null,
      {
        prefetchedResults: [chunk],
        answerPlan: plan,
        coverageGateService: missingGate,
      },
    );

    expect(result).toEqual({
      answer: null,
      ragSources: [],
      answerPlan: {
        planId: 'plan-1',
        knowledgeVersionId: 'kv-1',
        factIds: ['f-refund-fee', 'f-refund-time'],
        gateStatus: 'degraded_missing_facts',
        missingFactIds: ['f-refund-fee'],
        repairAttempts: 2,
        degradedReason: 'missing_facts',
        checkerVersion: 'coverage-check-v1',
      },
      failClosedReason: 'coverage_gate_missing_facts',
      promptName: 'rag',
    });
    expect(result).not.toHaveProperty('transferToHuman');
    expect(result).not.toHaveProperty('transferReason');
  });
});

describe('回答出口语言指令注入', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getAiConfig as jest.Mock).mockReset();
  });

  const zhState = () =>
    ({ messages: [new HumanMessage('退款多久到账？')], userMemory: '' }) as any;

  const lastRenderedInput = () => {
    const calls = invokeMock.mock.calls as any[];
    return JSON.stringify(calls[calls.length - 1]?.[0]);
  };

  it('RAG 主路径按本轮中文问句注入中文指令', async () => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };
    await handleRagQuery(zhState(), {} as any, ragService as any, null, {
      prefetchedResults: [chunk],
    });

    expect(lastRenderedInput()).toContain('Reply in Simplified Chinese');
  });

  it('RAG 无检索兜底注入中文指令', async () => {
    const ragService = { retrieve: jest.fn(async () => []) };
    await handleRagQuery(zhState(), {} as any, ragService as any, null);

    expect(lastRenderedInput()).toContain('Reply in Simplified Chinese');
  });

  it('General Chat 注入中文指令', async () => {
    await handleGeneralChat(zhState(), {} as any);

    expect(lastRenderedInput()).toContain('Reply in Simplified Chinese');
  });
});

describe('handleRagQuery · 计划容量预算与 required 溢出分批', () => {
  const state = () =>
    ({ messages: [new HumanMessage('退款多久到账')], userMemory: '' }) as any;

  const makeFacts = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      factId: `f-refund-${i}`,
      documentId: 'doc-1',
      documentVersion: 1,
      condition: `退款条件 ${i} ${'条件说明'.repeat(10)}`,
      conclusion: `退款结论 ${i} ${'结论说明'.repeat(15)}`,
      sourceChunkId: 'chunk-1',
      sourceSectionPath: `Refund > Section ${i % 3}`,
      ordinal: i,
    }));

  const makeGate = (factIds: string[], finalAnswer: string) =>
    ({
      enforce: jest.fn(async () => ({
        gateStatus: 'passed',
        published: true,
        finalAnswer,
        missingFactIds: [],
        repairAttempts: 0,
        degradedReason: null,
        checkerVersion: 'coverage-check-v1',
        verdicts: factIds.map((factId) => ({ factId, status: 'covered' })),
      })),
    }) as any;

  beforeEach(() => {
    jest.clearAllMocks();
    (getAiConfig as jest.Mock).mockReset();
  });

  afterEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({ content: '答案：5-8 个工作日。' });
  });

  it('计划 token 与容量预算写入上下文预算日志，必答/supporting 计数可见', async () => {
    const facts = makeFacts(2);
    const plan = {
      planId: 'plan-budget',
      questionFingerprint: 'fp-budget',
      knowledgeVersionId: 'kv-1',
      factIds: facts.map((fact) => fact.factId),
      facts,
      budget: {
        planTokenBudget: 1_000,
        planTokensUsed: 120,
        requiredFactCount: 2,
        supportingFactCount: 2,
        supportingFactIds: ['f-supporting-1', 'f-supporting-2'],
        requiredOverflow: false,
      },
    };
    const answerPlanService = {
      planForQuestion: jest.fn(async () => plan),
    };
    const gate = makeGate(plan.factIds, '答案：5-8 个工作日。');
    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    try {
      await handleRagQuery(
        state(),
        {} as any,
        { retrieve: jest.fn(async () => [chunk]) } as any,
        null,
        {
          prefetchedResults: [chunk],
          answerPlanService: answerPlanService as any,
          coverageGateService: gate,
        },
      );

      const budgetLines = logSpy.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.includes('"event":"context.budget"'));
      expect(budgetLines).toHaveLength(1);
      const budget = JSON.parse(budgetLines[0]);
      expect(budget.plan).toMatchObject({
        planTokenBudget: expect.any(Number),
        planTokensUsed: expect.any(Number),
        planRequiredFactCount: 2,
        planSupportingFactCount: 2,
        planRequiredOverflow: false,
        planOverflowBatches: 0,
      });
      expect(budget.plan).not.toHaveProperty('planDroppedSupportingFacts');
      expect(budget.plan.planTokenBudget).toBeGreaterThan(0);
      expect(budget.plan.planTokensUsed).toBeGreaterThan(0);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('必答计划超大时优先计划、文档按剩余预算重建', async () => {
    const facts = makeFacts(12);
    const plan = {
      planId: 'plan-docs-budget',
      questionFingerprint: 'fp-docs-budget',
      knowledgeVersionId: 'kv-1',
      factIds: facts.map((fact) => fact.factId),
      facts,
    };
    const answerPlanService = {
      planForQuestion: jest.fn(async () => plan),
    };
    const gate = makeGate(plan.factIds, '答案：5-8 个工作日。');
    const hugeChunk = {
      ...chunk,
      content: 'Delivery timeline details. '.repeat(400),
    };
    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    try {
      await handleRagQuery(
        state(),
        {} as any,
        { retrieve: jest.fn(async () => [hugeChunk]) } as any,
        null,
        {
          prefetchedResults: [hugeChunk],
          answerPlanService: answerPlanService as any,
          coverageGateService: gate,
        },
      );

      const budgetLines = logSpy.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.includes('"event":"context.budget"'));
      const budget = JSON.parse(budgetLines[budgetLines.length - 1]);
      const docsBudget =
        budget.plan.planTokenBudget - budget.plan.planTokensUsed;
      expect(budget.segments.turn).toBeLessThanOrEqual(docsBudget);
      expect(budget.segments.turn).toBeLessThan(budget.plan.planTokenBudget);
      expect(gate.enforce).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('required 超预算时分批生成草稿并合并，闸门收到完整 required 计划', async () => {
    const facts = makeFacts(120);
    const plan = {
      planId: 'plan-overflow',
      questionFingerprint: 'fp-overflow',
      knowledgeVersionId: 'kv-1',
      factIds: facts.map((fact) => fact.factId),
      facts,
      budget: {
        planTokenBudget: 600,
        planTokensUsed: 99999,
        requiredFactCount: 120,
        supportingFactCount: 0,
        supportingFactIds: [],
        requiredOverflow: true,
      },
    };
    const answerPlanService = {
      planForQuestion: jest.fn(async () => plan),
    };
    const gate = makeGate(plan.factIds, '合并后的完整回答');
    const draftCalls: string[] = [];
    invokeMock.mockImplementation(async (input: any) => {
      if (JSON.stringify(input ?? '').includes('Draft Answers')) {
        draftCalls.push('merge');
        return { content: '合并后的完整回答' };
      }
      draftCalls.push('draft');
      return { content: '批次草稿' };
    });

    const result = await handleRagQuery(
      state(),
      {} as any,
      { retrieve: jest.fn(async () => [chunk]) } as any,
      null,
      {
        prefetchedResults: [chunk],
        answerPlanService: answerPlanService as any,
        coverageGateService: gate,
      },
    );

    const draftCount = draftCalls.filter((kind) => kind === 'draft').length;
    expect(draftCount).toBeGreaterThan(1);
    expect(draftCalls.filter((kind) => kind === 'merge')).toHaveLength(1);
    expect(gate.enforce).toHaveBeenCalledTimes(1);
    const enforceArg = gate.enforce.mock.calls[0][0];
    expect(enforceArg.plan.factIds).toEqual(plan.factIds);
    expect(enforceArg.draftAnswer).toBe('合并后的完整回答');
    const messages = result.messages ?? [];
    const last = messages[messages.length - 1] as any;
    expect(last.content).toBe('合并后的完整回答');
    expect(result.answerPlan?.planId).toBe('plan-overflow');
  });

  it('required 溢出分批并发有上限，草稿按批次顺序合并', async () => {
    const facts = makeFacts(400);
    const plan = {
      planId: 'plan-overflow-parallel',
      questionFingerprint: 'fp-overflow-parallel',
      knowledgeVersionId: 'kv-1',
      factIds: facts.map((fact) => fact.factId),
      facts,
      budget: {
        planTokenBudget: 600,
        planTokensUsed: 99999,
        requiredFactCount: 400,
        supportingFactCount: 0,
        supportingFactIds: [],
        requiredOverflow: true,
      },
    };
    const answerPlanService = {
      planForQuestion: jest.fn(async () => plan),
    };
    const gate = makeGate(plan.factIds, '合并后的完整回答');
    let inFlight = 0;
    let maxInFlight = 0;
    let dispatchIndex = 0;
    let mergePromptText = '';
    invokeMock.mockImplementation(async (input: any) => {
      const promptText = JSON.stringify(input ?? '');
      if (promptText.includes('Draft Answers')) {
        mergePromptText = promptText;
        return { content: '合并后的完整回答' };
      }
      const dispatch = dispatchIndex;
      dispatchIndex += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        // 先派发的批次更慢完成，验证合并顺序仍按批次下标而不是完成顺序。
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, 60 - dispatch * 15)),
        );
        return { content: `草稿:${dispatch}` };
      } finally {
        inFlight -= 1;
      }
    });

    await handleRagQuery(
      state(),
      {} as any,
      { retrieve: jest.fn(async () => [chunk]) } as any,
      null,
      {
        prefetchedResults: [chunk],
        answerPlanService: answerPlanService as any,
        coverageGateService: gate,
      },
    );

    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(3);
    const draftMarkers = [
      ...mergePromptText.matchAll(/### Draft (\d+)\\n草稿:(\d+)/g),
    ].map((match) => Number(match[2]));
    expect(draftMarkers.length).toBeGreaterThan(3);
    expect(draftMarkers).toEqual(draftMarkers.map((_, index) => index));
  });

  it('计划能装下时不分批、不合并，照常单次生成', async () => {
    const facts = makeFacts(2);
    const plan = {
      planId: 'plan-fit',
      questionFingerprint: 'fp-fit',
      knowledgeVersionId: 'kv-1',
      factIds: facts.map((fact) => fact.factId),
      facts,
    };
    const answerPlanService = {
      planForQuestion: jest.fn(async () => plan),
    };
    const gate = makeGate(plan.factIds, '答案：5-8 个工作日。');
    invokeMock.mockImplementation(async () => ({
      content: '答案：5-8 个工作日。',
    }));

    await handleRagQuery(
      state(),
      {} as any,
      { retrieve: jest.fn(async () => [chunk]) } as any,
      null,
      {
        prefetchedResults: [chunk],
        answerPlanService: answerPlanService as any,
        coverageGateService: gate,
      },
    );

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(invokeMock.mock.calls[0][0] ?? '')).not.toContain(
      'Draft Answers',
    );
  });
});
