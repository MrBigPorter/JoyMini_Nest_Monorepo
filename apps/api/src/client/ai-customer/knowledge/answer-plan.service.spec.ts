import {
  AnswerPlanService,
  buildAnswerPlan,
  estimateAnswerPlanTokens,
  packAnswerPlanFacts,
  selectAnswerPlanFacts,
  splitAnswerPlanFactsByTokenBudget,
  type ActiveFactSetRow,
  type AnswerPlanFact,
} from './answer-plan.service';

const FACTS = [
  {
    factId: 'f-refund-time',
    condition: '退款审核通过后',
    conclusion: '1-3 个工作日原路退回',
    sourceChunkId: 'chunk-refund',
    sourceSectionPath: 'Refund > Timing',
    ordinal: 0,
  },
  {
    factId: 'f-refund-fee',
    condition: '银行转账退款',
    conclusion: '手续费为 0',
    sourceChunkId: 'chunk-fee',
    sourceSectionPath: 'Refund > Fees',
    ordinal: 1,
  },
];

const ACTIVE_FACT_SETS: ActiveFactSetRow[] = [
  {
    documentId: 'doc-refund',
    documentVersion: 2,
    facts: FACTS,
  },
];

function makeService(opts?: {
  documents?: Array<{ id: string; activeVersion: number | null }>;
  factSets?: ActiveFactSetRow[];
}) {
  const findDocuments = jest
    .fn()
    .mockResolvedValue(
      opts?.documents ?? [{ id: 'doc-refund', activeVersion: 2 }],
    );
  const findFactSets = jest
    .fn()
    .mockResolvedValue(opts?.factSets ?? ACTIVE_FACT_SETS);
  const prisma = {
    knowledgeDocument: { findMany: findDocuments },
    knowledgeFactSet: { findMany: findFactSets },
    // 运行时入口不应触碰评测用例表；故意不提供 aiEvalCase。
  };
  return {
    service: new AnswerPlanService(prisma as any),
    findDocuments,
    findFactSets,
  };
}

describe('AnswerPlanService', () => {
  it('按检索命中的 chunk 生成计划，并只取激活版本 ready 事实', async () => {
    const { service, findFactSets } = makeService();

    const plan = await service.planForQuestion({
      question: '退款多久到账？',
      retrievedHits: [
        {
          chunkId: 'chunk-refund',
          documentId: 'doc-refund',
          resultKind: 'chunk',
        },
      ],
    });

    expect(plan).not.toBeNull();
    expect(plan!.factIds).toEqual(['f-refund-time']);
    expect(plan!.facts[0]).toMatchObject({
      factId: 'f-refund-time',
      condition: '退款审核通过后',
      conclusion: '1-3 个工作日原路退回',
      documentId: 'doc-refund',
      documentVersion: 2,
    });
    expect(plan!.planId).toMatch(/^[a-f0-9]{64}$/);
    expect(plan!.knowledgeVersionId).toMatch(/^[a-f0-9]{64}$/);
    expect(findFactSets).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'ready',
          OR: [{ documentId: 'doc-refund', documentVersion: 2 }],
        }),
      }),
    );
  });

  it('同一文档的 chunkIds 与完整章节并集进入候选事实', () => {
    const facts = selectAnswerPlanFacts(
      [
        {
          chunkId: 'chunk-refund',
          chunkIds: ['chunk-fee'],
          documentId: 'doc-refund',
          resultKind: 'chunk',
          includedSections: ['Refund > Timing'],
        },
      ],
      ACTIVE_FACT_SETS,
    );
    expect(facts.map((fact) => fact.factId)).toEqual([
      'f-refund-time',
      'f-refund-fee',
    ]);
  });

  it('部分章节只按 chunkIds 匹配，不包含缺口分块事实', () => {
    const facts = selectAnswerPlanFacts(
      [
        {
          chunkId: 'chunk-refund',
          chunkIds: ['chunk-refund'],
          documentId: 'doc-refund',
          resultKind: 'chunk',
        },
      ],
      ACTIVE_FACT_SETS,
    );
    expect(facts.map((fact) => fact.factId)).toEqual(['f-refund-time']);
  });

  it('非 document 形态的 includedSections 也按完整章节路径匹配', () => {
    const facts = selectAnswerPlanFacts(
      [
        {
          chunkId: 'chunk-unmatched',
          documentId: 'doc-refund',
          resultKind: 'chunk',
          includedSections: ['Refund > Fees'],
        },
      ],
      ACTIVE_FACT_SETS,
    );
    expect(facts.map((fact) => fact.factId)).toEqual(['f-refund-fee']);
  });

  it('broad 文档命中按 includedSections 筛选事实', () => {
    const facts = selectAnswerPlanFacts(
      [
        {
          chunkId: 'doc:doc-refund',
          documentId: 'doc-refund',
          resultKind: 'document',
          includedSections: ['Refund > Timing'],
        },
      ],
      ACTIVE_FACT_SETS,
    );
    expect(facts.map((fact) => fact.factId)).toEqual(['f-refund-time']);
  });

  it('注入相关性筛选器时只保留选中事实并保持候选顺序', async () => {
    const { service } = makeService();
    const filterRelevantFacts = jest.fn(async ({ candidates }: any) => ({
      ok: true as const,
      facts: candidates
        .filter((fact: any) => fact.factId === 'f-refund-fee')
        .map((fact: any) => ({
          factId: fact.factId,
          condition: fact.condition,
          conclusion: fact.conclusion,
          sourceSectionPath: fact.sourceSectionPath,
        })),
    }));

    const plan = await service.planForQuestion({
      question: '退款手续费多少？',
      retrievedHits: [
        {
          chunkId: 'chunk-refund',
          chunkIds: ['chunk-fee'],
          documentId: 'doc-refund',
          resultKind: 'chunk',
          includedSections: ['Refund > Timing'],
        },
      ],
      relevanceFilter: { filterRelevantFacts } as any,
    });

    expect(filterRelevantFacts).toHaveBeenCalledWith({
      question: '退款手续费多少？',
      candidates: [
        expect.objectContaining({ factId: 'f-refund-time' }),
        expect.objectContaining({ factId: 'f-refund-fee' }),
      ],
    });
    expect(plan?.factIds).toEqual(['f-refund-fee']);
    expect(plan?.facts.map((fact) => fact.factId)).toEqual(['f-refund-fee']);
  });

  it('计划只包含相关性筛选选中的事实，不自动扩展同章节未选事实', async () => {
    const factSet: ActiveFactSetRow = {
      documentId: 'doc-refund',
      documentVersion: 2,
      facts: [
        {
          factId: 'f-approved',
          condition: '审核通过',
          conclusion: '订单与退款状态变为 Refunded',
          sourceChunkId: 'chunk-outcomes',
          sourceSectionPath: 'Refund > Review Outcomes',
          ordinal: 0,
        },
        {
          factId: 'f-rejected',
          condition: '审核拒绝',
          conclusion: '退款状态变为 Refund failed',
          sourceChunkId: 'chunk-outcomes',
          sourceSectionPath: 'Refund > Review Outcomes',
          ordinal: 1,
        },
        {
          factId: 'f-wallet',
          condition: '钱包支付且审核通过',
          conclusion: '金额退回钱包',
          sourceChunkId: 'chunk-outcomes',
          sourceSectionPath: 'Refund > Review Outcomes',
          ordinal: 2,
        },
        {
          factId: 'f-review-time',
          condition: '所有用户',
          conclusion: '没有固定审核时限',
          sourceChunkId: 'chunk-outcomes',
          sourceSectionPath: 'Refund > Review Outcomes',
          ordinal: 3,
        },
        {
          factId: 'f-other',
          condition: '其他主题',
          conclusion: '不相关',
          sourceChunkId: 'chunk-other',
          sourceSectionPath: 'Refund > Other',
          ordinal: 4,
        },
      ],
    };
    const { service } = makeService({
      factSets: [factSet],
    });
    const filterRelevantFacts = jest.fn(async ({ candidates }: any) => ({
      ok: true as const,
      facts: candidates
        .filter((fact: any) =>
          ['f-review-time', 'f-other'].includes(fact.factId),
        )
        .map((fact: any) => ({
          factId: fact.factId,
          condition: fact.condition,
          conclusion: fact.conclusion,
          sourceSectionPath: fact.sourceSectionPath,
        })),
    }));

    const plan = await service.planForQuestion({
      question: '退款多久到账？',
      retrievedHits: [
        {
          chunkId: 'chunk-outcomes',
          chunkIds: ['chunk-outcomes', 'chunk-other'],
          documentId: 'doc-refund',
          resultKind: 'chunk',
          includedSections: ['Refund > Review Outcomes', 'Refund > Other'],
        },
      ],
      relevanceFilter: { filterRelevantFacts } as any,
    });

    expect(plan?.factIds).toEqual(['f-review-time', 'f-other']);
  });

  it('相关性筛选降级、空选择、抛出或返回外部事实时都不生成计划', async () => {
    const hit = {
      chunkId: 'chunk-refund',
      documentId: 'doc-refund',
      resultKind: 'chunk' as const,
    };
    const cases = [
      {
        filterRelevantFacts: jest.fn(async () => ({
          ok: false,
          reason: 'timeout',
        })),
      },
      { filterRelevantFacts: jest.fn(async () => ({ ok: true, facts: [] })) },
      {
        filterRelevantFacts: jest.fn(async () => {
          throw new Error('boom');
        }),
      },
      {
        filterRelevantFacts: jest.fn(async () => ({
          ok: true,
          facts: [
            {
              factId: 'f-not-a-candidate',
              condition: 'x',
              conclusion: 'y',
              sourceSectionPath: null,
            },
          ],
        })),
      },
    ];

    for (const relevanceFilter of cases) {
      const { service } = makeService();
      const plan = await service.planForQuestion({
        question: '退款多久到账？',
        retrievedHits: [hit],
        relevanceFilter: relevanceFilter as any,
      });
      expect(plan).toBeNull();
    }
  });

  it('无 ready 事实集时返回 null，走既有降级不生成伪计划', async () => {
    const { service } = makeService({ factSets: [] });

    const plan = await service.planForQuestion({
      question: '退款多久到账？',
      retrievedHits: [
        {
          chunkId: 'chunk-refund',
          documentId: 'doc-refund',
          resultKind: 'chunk',
        },
      ],
    });

    expect(plan).toBeNull();
  });

  it('检索 chunk 未命中任何 ready 事实时返回 null', async () => {
    const { service } = makeService();

    const plan = await service.planForQuestion({
      question: '退款多久到账？',
      retrievedHits: [
        {
          chunkId: 'chunk-unrelated',
          documentId: 'doc-refund',
          resultKind: 'chunk',
        },
      ],
    });

    expect(plan).toBeNull();
  });

  it('文档无激活版本或空问题不查询/不生成计划', async () => {
    const { service, findFactSets } = makeService({
      documents: [{ id: 'doc-refund', activeVersion: null }],
    });

    const plan = await service.planForQuestion({
      question: '退款多久到账？',
      retrievedHits: [
        {
          chunkId: 'chunk-refund',
          documentId: 'doc-refund',
          resultKind: 'chunk',
        },
      ],
    });

    expect(plan).toBeNull();
    expect(findFactSets).not.toHaveBeenCalled();
  });

  it('评测参照字段不在运行时输入：携带 expectedAnswer/requiredFacts 也不影响计划', () => {
    const hitsWithEvalFields: any = [
      {
        chunkId: 'chunk-refund',
        documentId: 'doc-refund',
        resultKind: 'chunk',
        expectedAnswer: '无关答案',
        requiredFacts: [{ factId: 'should-be-ignored', factText: 'x' }],
      },
    ];
    const base = selectAnswerPlanFacts(
      [
        {
          chunkId: 'chunk-refund',
          documentId: 'doc-refund',
          resultKind: 'chunk',
        },
      ],
      ACTIVE_FACT_SETS,
    );
    const withEval = selectAnswerPlanFacts(
      hitsWithEvalFields,
      ACTIVE_FACT_SETS,
    );

    expect(withEval).toEqual(base);
    expect(JSON.stringify(withEval)).not.toContain('should-be-ignored');
    const plan = buildAnswerPlan({
      question: '退款多久到账？',
      knowledgeVersionId: 'kv-1',
      facts: withEval,
    })!;
    expect(plan).not.toHaveProperty('expectedAnswer');
    expect(plan).not.toHaveProperty('requiredFacts');
  });

  it('同输入生成确定性 planId 与 questionFingerprint', () => {
    const input = {
      question: '  退款  多久到账？ ',
      knowledgeVersionId: 'kv-1',
      facts: selectAnswerPlanFacts(
        [
          {
            chunkId: 'chunk-refund',
            documentId: 'doc-refund',
            resultKind: 'chunk',
          },
        ],
        ACTIVE_FACT_SETS,
      ),
    };
    const left = buildAnswerPlan(input);
    const right = buildAnswerPlan(input);
    expect(left).toEqual(right);
  });
});

describe('AnswerPlan 容量预算与 required/supporting 装入', () => {
  const makeFacts = (
    count: number,
    sectionPrefix = 'Refund',
  ): AnswerPlanFact[] =>
    Array.from({ length: count }, (_, i) => ({
      factId: `f-${i}`,
      documentId: 'doc-refund',
      documentVersion: 2,
      condition: `条件 ${i} ${'甲'.repeat(30)}`,
      conclusion: `结论 ${i} ${'乙'.repeat(40)}`,
      sourceChunkId: 'chunk-refund',
      sourceSectionPath: `${sectionPrefix} > 节 ${i % 3}`,
      ordinal: i,
    }));

  const priorities = (entries: Array<[string, 'required' | 'supporting']>) =>
    entries.map(([factId, priority]) => ({ factId, priority }));

  it('计划只装 required，supporting 单独记账且永不因预算进入计划', () => {
    const facts = makeFacts(5);
    const budget = estimateAnswerPlanTokens([facts[1], facts[3]]) + 10_000;

    const packed = packAnswerPlanFacts({
      candidates: facts,
      selected: priorities([
        ['f-0', 'supporting'],
        ['f-1', 'required'],
        ['f-2', 'supporting'],
        ['f-3', 'required'],
        ['f-4', 'supporting'],
      ]),
      planTokenBudget: budget,
    });

    expect(packed.requiredOverflow).toBe(false);
    expect(packed.facts.map((fact) => fact.factId)).toEqual(['f-1', 'f-3']);
    expect(packed.supportingFactIds).toEqual(['f-0', 'f-2', 'f-4']);
    expect(packed.planTokensUsed).toBe(
      estimateAnswerPlanTokens([facts[1], facts[3]]),
    );
  });

  it('required 自身超预算时不丢任何 required，标记 requiredOverflow', () => {
    const facts = makeFacts(4);
    const requiredTokens = estimateAnswerPlanTokens([facts[0], facts[1]]);

    const packed = packAnswerPlanFacts({
      candidates: facts,
      selected: priorities([
        ['f-0', 'required'],
        ['f-1', 'required'],
        ['f-2', 'supporting'],
        ['f-3', 'supporting'],
      ]),
      planTokenBudget: requiredTokens - 1,
    });

    expect(packed.requiredOverflow).toBe(true);
    expect(packed.facts.map((fact) => fact.factId)).toEqual(['f-0', 'f-1']);
    expect(packed.supportingFactIds).toEqual(['f-2', 'f-3']);
    expect(packed.planTokensUsed).toBe(requiredTokens);
  });

  it('未给 token 预算时仍只装 required 并记录 supporting', () => {
    const facts = makeFacts(3);
    const packed = packAnswerPlanFacts({
      candidates: facts,
      selected: priorities([
        ['f-0', 'required'],
        ['f-1', 'supporting'],
        ['f-2', 'supporting'],
      ]),
    });

    expect(packed.facts.map((fact) => fact.factId)).toEqual(['f-0']);
    expect(packed.supportingFactIds).toEqual(['f-1', 'f-2']);
    expect(packed.requiredOverflow).toBe(false);
  });

  it('required 超预算按章节/事实切批，每批不超预算且不丢事实', () => {
    const facts = makeFacts(12);
    const budget = estimateAnswerPlanTokens(facts.slice(0, 4));

    const batches = splitAnswerPlanFactsByTokenBudget(facts, budget);

    expect(batches.length).toBeGreaterThan(1);
    expect(
      batches
        .flat()
        .map((fact) => fact.factId)
        .sort(),
    ).toEqual(facts.map((fact) => fact.factId).sort());
    for (const batch of batches) {
      expect(estimateAnswerPlanTokens(batch)).toBeLessThanOrEqual(budget);
    }
  });

  it('planForQuestion 接收 planTokenBudget：只把 required 放进计划并记录 supporting 元数据', async () => {
    const factSet: ActiveFactSetRow = {
      documentId: 'doc-refund',
      documentVersion: 2,
      facts: makeFacts(4).map((fact) => ({
        factId: fact.factId,
        condition: fact.condition,
        conclusion: fact.conclusion,
        sourceChunkId: fact.sourceChunkId,
        sourceSectionPath: fact.sourceSectionPath,
        ordinal: fact.ordinal,
      })),
    };
    const { service } = makeService({ factSets: [factSet] });
    const facts = makeFacts(4);
    const budget = estimateAnswerPlanTokens([facts[1], facts[3]]);
    const filterRelevantFacts = jest.fn(async ({ candidates }: any) => ({
      ok: true as const,
      facts: [
        { ...candidates[0], priority: 'supporting' as const },
        { ...candidates[1], priority: 'required' as const },
        { ...candidates[2], priority: 'supporting' as const },
        { ...candidates[3], priority: 'required' as const },
      ],
    }));

    const plan = await service.planForQuestion({
      question: '退款多久到账？',
      retrievedHits: [
        {
          chunkId: 'chunk-refund',
          documentId: 'doc-refund',
          resultKind: 'chunk',
        },
      ],
      relevanceFilter: { filterRelevantFacts } as any,
      planTokenBudget: budget,
    });

    expect(plan).not.toBeNull();
    expect(plan!.factIds).toEqual(['f-1', 'f-3']);
    expect(plan!.budget).toEqual({
      planTokenBudget: budget,
      planTokensUsed: budget,
      requiredFactCount: 2,
      supportingFactCount: 2,
      supportingFactIds: ['f-0', 'f-2'],
      requiredOverflow: false,
    });
  });

  it('required 超出 planTokenBudget 时仍生成计划（不返回 null）并保留全部 required', async () => {
    const facts = makeFacts(4);
    const factSet: ActiveFactSetRow = {
      documentId: 'doc-refund',
      documentVersion: 2,
      facts: facts.map((fact) => ({
        factId: fact.factId,
        condition: fact.condition,
        conclusion: fact.conclusion,
        sourceChunkId: fact.sourceChunkId,
        sourceSectionPath: fact.sourceSectionPath,
        ordinal: fact.ordinal,
      })),
    };
    const { service } = makeService({ factSets: [factSet] });
    const filterRelevantFacts = jest.fn(async ({ candidates }: any) => ({
      ok: true as const,
      facts: [
        { ...candidates[0], priority: 'required' as const },
        { ...candidates[1], priority: 'required' as const },
        { ...candidates[2], priority: 'supporting' as const },
        { ...candidates[3], priority: 'supporting' as const },
      ],
    }));

    const plan = await service.planForQuestion({
      question: '退款多久到账？',
      retrievedHits: [
        {
          chunkId: 'chunk-refund',
          documentId: 'doc-refund',
          resultKind: 'chunk',
        },
      ],
      relevanceFilter: { filterRelevantFacts } as any,
      planTokenBudget: 1,
    });

    expect(plan).not.toBeNull();
    expect(plan!.factIds).toEqual(['f-0', 'f-1']);
    expect(plan!.budget).toMatchObject({
      planTokenBudget: 1,
      requiredFactCount: 2,
      supportingFactCount: 2,
      supportingFactIds: ['f-2', 'f-3'],
      requiredOverflow: true,
    });
    expect(plan!.budget!.planTokensUsed).toBeGreaterThan(1);
  });

  it('筛选只返回 supporting 事实时不生成空必答计划', async () => {
    const { service } = makeService();
    const filterRelevantFacts = jest.fn(async ({ candidates }: any) => ({
      ok: true as const,
      facts: candidates.map((fact: any) => ({
        ...fact,
        priority: 'supporting' as const,
      })),
    }));

    const plan = await service.planForQuestion({
      question: '退款多久到账？',
      retrievedHits: [
        {
          chunkId: 'chunk-refund',
          documentId: 'doc-refund',
          resultKind: 'chunk',
        },
      ],
      relevanceFilter: { filterRelevantFacts } as any,
    });

    expect(plan).toBeNull();
  });
});
