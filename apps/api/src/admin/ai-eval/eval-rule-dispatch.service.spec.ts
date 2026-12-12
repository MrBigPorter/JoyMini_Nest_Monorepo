import {
  EvalRuleDispatchService,
  isSampled,
  matchFilter,
  planDelay,
  samplingRatio,
} from './eval-rule-dispatch.service';

function assignment(
  id: string,
  overrides: Record<string, any> = {},
) {
  const { disabledAt = null, version = {} } = overrides;
  return {
    id,
    evaluatorVersionId: `evv-${id}`,
    disabledAt,
    evaluatorVersion: {
      id: `evv-${id}`,
      isDeleted: false,
      promptTemplate: `prompt-${id}`,
      model: 'deepseek-chat',
      vendor: 'deepseek',
      modelParams: {},
      outputDefinition: { type: 'BOOLEAN' },
      ...version,
    },
  };
}

function rule(overrides: Record<string, any> = {}) {
  return {
    id: 'rule-1',
    ruleKey: 'knowledge-multi-judge',
    version: 1,
    targetObject: 'INTERNAL_RUN',
    filter: null,
    sampling: 1,
    delayMs: 0,
    isDeleted: false,
    assignments: [assignment('a1')],
    ...overrides,
  };
}

function fakePrisma(rules: any[]) {
  return {
    evalRule: {
      findMany: jest.fn(async ({ where }: any) =>
        rules.filter(
          (item) =>
            where.isDeleted === item.isDeleted &&
            where.targetObject.in.includes(item.targetObject),
        ),
      ),
    },
  } as any;
}

describe('EvalRuleDispatchService', () => {
  it('无规则时返回空派发', async () => {
    const service = new EvalRuleDispatchService(fakePrisma([]));
    await expect(
      service.resolve({
        runId: 'run-1',
        caseId: 'case-1',
        runSource: 'INTERNAL',
      }),
    ).resolves.toEqual([]);
  });

  it('按运行来源匹配规则，不匹配的来源被忽略', async () => {
    const internal = rule();
    const external = rule({
      id: 'rule-2',
      ruleKey: 'external-rule',
      version: 1,
      targetObject: 'EXTERNAL_RUN',
    });
    const service = new EvalRuleDispatchService(
      fakePrisma([internal, external]),
    );

    const results = await service.resolve({
      runId: 'run-1',
      caseId: 'case-1',
      runSource: 'INTERNAL',
    });
    expect(results.map((item) => item.ruleKey)).toEqual([
      'knowledge-multi-judge',
    ]);
    expect(results[0].status).toBe('dispatched');
  });

  it('同一 ruleKey 只取未删除的最大版本', async () => {
    const v1 = rule({ id: 'rule-v1', version: 1 });
    const v2 = rule({ id: 'rule-v2', version: 2 });
    const service = new EvalRuleDispatchService(fakePrisma([v2, v1]));

    const results = await service.resolve({
      runId: 'run-1',
      caseId: 'case-1',
      runSource: 'INTERNAL',
    });
    expect(results).toHaveLength(1);
    expect(results[0].ruleVersion).toBe(2);
  });

  it('过滤命中时派发，未命中时给出原因', async () => {
    const service = new EvalRuleDispatchService(
      fakePrisma([rule({ filter: { domain: 'knowledge' } })]),
    );

    const hit = await service.resolve({
      runId: 'run-1',
      caseId: 'case-1',
      runSource: 'INTERNAL',
      caseMetadata: { domain: 'knowledge' },
    });
    expect(hit[0].status).toBe('dispatched');

    const miss = await service.resolve({
      runId: 'run-1',
      caseId: 'case-1',
      runSource: 'INTERNAL',
      caseMetadata: { domain: 'action' },
    });
    expect(miss[0].status).toBe('excluded');
    expect(miss[0].reason).toBe('filter_mismatch:domain');
    expect(miss[0].assignments).toEqual([]);
  });

  it('数组过滤按包含匹配，嵌套字段可按点路径读取', async () => {
    expect(matchFilter({ domain: ['knowledge', 'read'] }, { domain: 'read' })).toBeNull();
    expect(
      matchFilter({ 'meta.lang': ['zh'] }, { meta: { lang: 'zh' } }),
    ).toBeNull();
    expect(matchFilter({ 'meta.lang': ['en'] }, { meta: { lang: 'zh' } })).toBe(
      'filter_mismatch:meta.lang',
    );
  });

  it('停用的指派不参与派发；全部停用时规则不产生判分', async () => {
    const service = new EvalRuleDispatchService(
      fakePrisma([
        rule({
          assignments: [
            assignment('a1'),
            assignment('a2', { disabledAt: new Date() }),
          ],
        }),
      ]),
    );
    const results = await service.resolve({
      runId: 'run-1',
      caseId: 'case-1',
      runSource: 'INTERNAL',
    });
    expect(results[0].assignments.map((item) => item.assignmentId)).toEqual([
      'a1',
    ]);

    const none = new EvalRuleDispatchService(
      fakePrisma([rule({ assignments: [assignment('a2', { disabledAt: new Date() })] })]),
    );
    const noneResults = await none.resolve({
      runId: 'run-1',
      caseId: 'case-1',
      runSource: 'INTERNAL',
    });
    expect(noneResults[0].status).toBe('excluded');
    expect(noneResults[0].reason).toBe('no_active_assignment');
  });
});

describe('确定性采样', () => {
  it('同一输入重复计算得到同一个比例', () => {
    const first = samplingRatio('run-1', 'case-1', 'rule-a', 1);
    const second = samplingRatio('run-1', 'case-1', 'rule-a', 1);
    expect(first).toBe(second);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(1);
  });

  it('sampling=1 全量、sampling=0 全排除', () => {
    const input = { runId: 'run-1', caseId: 'case-1' };
    expect(isSampled({ ruleKey: 'r', version: 1 }, input, 1)).toBe(true);
    expect(isSampled({ ruleKey: 'r', version: 1 }, input, 0)).toBe(false);
  });

  it('0.5 采样在固定样本集上可复现，换 runId 会改变选择', () => {
    const input = { runId: 'run-1' };
    const pick = (runId: string) =>
      Array.from({ length: 200 }, (_, index) => `case-${index}`).filter(
        (caseId) =>
          isSampled({ ruleKey: 'rule-a', version: 1 }, { runId, caseId }, 0.5),
      );
    const first = pick(input.runId);
    const second = pick(input.runId);
    const other = pick('run-2');
    expect(first).toEqual(second);
    expect(first.length).toBeGreaterThan(50);
    expect(first.length).toBeLessThan(150);
    expect(first).not.toEqual(other);
  });
});

describe('延迟派发', () => {
  it('预算内等待，超预算跳过', () => {
    expect(planDelay(10, 20)).toEqual({ exceeded: false, waitMs: 10 });
    expect(planDelay(10, null)).toEqual({ exceeded: false, waitMs: 10 });
    expect(planDelay(30, 20)).toEqual({ exceeded: true, waitMs: 0 });
  });

  it('超预算时规则记 delay_exceeded 且不产生判分', async () => {
    const service = new EvalRuleDispatchService(
      fakePrisma([rule({ delayMs: 500 })]) as any,
    );
    const results = await service.resolve({
      runId: 'run-1',
      caseId: 'case-1',
      runSource: 'INTERNAL',
      timeBudgetMs: 10,
    });
    expect(results[0].status).toBe('delay_exceeded');
    expect(results[0].reason).toBe('delay_exceeds_run_budget');
    expect(results[0].assignments).toEqual([]);
  });

  it('预算内等待后正常派发并记录实际延迟', async () => {
    const service = new EvalRuleDispatchService(
      fakePrisma([rule({ delayMs: 1 })]) as any,
    );
    const results = await service.resolve({
      runId: 'run-1',
      caseId: 'case-1',
      runSource: 'INTERNAL',
      timeBudgetMs: 1000,
    });
    expect(results[0].status).toBe('dispatched');
    expect(results[0].appliedDelayMs).toBe(1);
  });
});
