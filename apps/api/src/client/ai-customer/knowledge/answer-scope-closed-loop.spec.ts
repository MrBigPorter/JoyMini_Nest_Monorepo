import { HumanMessage } from '@langchain/core/messages';
import { handleRagQuery } from '@api/client/ai-customer/graph/nodes/orchestrator-utils/direct-handlers';
import { RagFaithfulnessService } from '@api/admin/rag/rag-faithfulness.service';
import { CoverageGateService } from './coverage-gate.service';
import type { AnswerPlan } from './answer-plan.service';

/**
 * 离线闭环集成测试：生成 → 覆盖闸门 → 轮次元数据 → 判官 correctness-v4。
 *
 * 外部模型全部用确定性桩替换，不访问网络/DB；校验运行时产出的
 * `answerPlan` 元数据与判官 v4 四类结论能够首尾相接。
 */

const generationInvoke = jest.fn(async () => ({
  content: DRAFT,
}));

jest.mock('@api/client/ai-customer/graph/llm-factory', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { RunnableLambda } = require('@langchain/core/runnables');
  const actual = jest.requireActual(
    '@api/client/ai-customer/graph/llm-factory',
  );
  const createModel = jest.fn(() => RunnableLambda.from(generationInvoke));
  return {
    ...actual,
    createLLM: createModel,
    createLlmFromConfig: createModel,
  };
});

jest.mock('@api/admin/ai-config/ai-config.runtime', () => ({
  getAiConfig: jest.fn(),
  getAiConfigEntry: jest.fn(() => undefined),
}));

jest.mock('meilisearch', () => ({ Meilisearch: class {} }));
jest.mock('p-limit', () => ({
  __esModule: true,
  default:
    () =>
    <T>(fn: () => Promise<T>) =>
      fn(),
}));

const QUESTION = '退款多久到账，手续费多少？';
const DRAFT = '退款审核通过后 1-3 个工作日原路退回。';
const REPAIRED = `${DRAFT} 银行转账退款手续费为 0。`;

const chunk = {
  chunkId: 'chunk-1',
  chunkIndex: 0,
  content: '退款审核通过后 1-3 个工作日原路退回。银行转账退款手续费为 0。',
  documentId: 'doc-refund',
  title: 'Refund Policy',
  domain: 'order',
  docId: 'refund-policy',
  keywords: ['refund'],
  priority: 'P0',
  contentType: 'policy',
  score: 0.9,
};

const PLAN: AnswerPlan = {
  planId: 'plan-refund',
  questionFingerprint: 'fp-refund',
  knowledgeVersionId: 'kv-refund',
  factIds: ['f-refund-time', 'f-refund-fee'],
  facts: [
    {
      factId: 'f-refund-time',
      documentId: 'doc-refund',
      documentVersion: 2,
      condition: '退款审核通过后',
      conclusion: '1-3 个工作日原路退回',
      sourceChunkId: 'chunk-1',
      sourceSectionPath: 'Refund > Timing',
      ordinal: 0,
    },
    {
      factId: 'f-refund-fee',
      documentId: 'doc-refund',
      documentVersion: 2,
      condition: '银行转账退款',
      conclusion: '手续费为 0',
      sourceChunkId: 'chunk-1',
      sourceSectionPath: 'Refund > Fees',
      ordinal: 1,
    },
  ],
};

const REQUIRED_FACTS = PLAN.facts.map((fact) => ({
  factId: fact.factId,
  factText: `${fact.condition} ${fact.conclusion}`,
  sourceRefs: [{ docKey: 'refund-policy' }],
}));

const verdicts = (fee: 'covered' | 'not_covered') =>
  JSON.stringify({
    verdicts: [
      { factId: 'f-refund-time', status: 'covered' },
      { factId: 'f-refund-fee', status: fee },
    ],
  });

const state = () =>
  ({ messages: [new HumanMessage(QUESTION)], userMemory: '' }) as any;

async function runGeneration(
  gate: CoverageGateService,
  draft: string = DRAFT,
): Promise<Awaited<ReturnType<typeof handleRagQuery>>> {
  generationInvoke.mockResolvedValueOnce({ content: draft } as any);
  const ragService = { retrieve: jest.fn(async () => [chunk]) };
  return handleRagQuery(state(), {} as any, ragService as any, null, {
    prefetchedResults: [chunk],
    answerPlan: PLAN,
    coverageGateService: gate,
  });
}

function replyContent(result: { messages?: unknown[] }): string {
  const messages = result.messages ?? [];
  const last = messages[messages.length - 1] as any;
  return String(last?.content ?? '');
}

function makeJudge(invoke: jest.Mock) {
  const config = {
    get: jest.fn((key: string, fallback?: unknown) => {
      if (key === 'EVAL_JUDGE_SPEC') return 'v8';
      if (key === 'EVAL_JUDGE_REPEATS') return 1;
      if (key === 'EVAL_JUDGE_STRUCTURED_OUTPUT') return 'false';
      return fallback;
    }),
  };
  const rag = {
    getChunksByDocId: jest.fn(async (docId: string) =>
      docId === 'golden'
        ? [
            {
              docId: 'golden',
              title: 'Refund Policy',
              content: chunk.content,
            },
          ]
        : [],
    ),
    getChunksByIds: jest.fn(async (ids: string[]) =>
      ids.includes('cited-1')
        ? [{ docId: 'cited', title: 'Refund Policy', content: chunk.content }]
        : [],
    ),
  };
  const service = new RagFaithfulnessService(config as any, rag as any);
  (service as any).correctnessV4Chain = { invoke };
  (service as any).chain = { invoke };
  return { service, invoke };
}

function judgeAnswer(service: RagFaithfulnessService, answer: string) {
  return service.judge({
    question: QUESTION,
    answer,
    requiredFacts: REQUIRED_FACTS,
    expectedDocIds: ['golden'],
    citedDocIds: ['cited'],
    citedChunkIds: ['cited-1'],
    repeats: 1,
  });
}

describe('回答范围事实契约 · 生成→闸门→评测离线闭环', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    generationInvoke.mockReset();
    generationInvoke.mockResolvedValue({ content: DRAFT } as any);
  });

  it('正常通过：草稿逐字发布，元数据 passed，判官 v4 判 complete', async () => {
    const gate = new CoverageGateService({} as any, {
      runModel: jest.fn(async () => verdicts('covered')),
      runRepair: jest.fn(),
    });

    const result = await runGeneration(gate);
    const answer = replyContent(result);

    expect(answer).toBe(DRAFT);
    expect(result.transferToHuman).toBeUndefined();
    expect(result.answerPlan).toEqual({
      planId: 'plan-refund',
      knowledgeVersionId: 'kv-refund',
      factIds: ['f-refund-time', 'f-refund-fee'],
      gateStatus: 'passed',
      missingFactIds: [],
      repairAttempts: 0,
      degradedReason: null,
      checkerVersion: 'coverage-check-v1',
    });

    const invoke = jest.fn(async (_input: { input: string }) =>
      JSON.stringify({
        verdict: 'complete',
        score: 1,
        missingFactIds: [],
        gapFactIds: [],
        reason: '覆盖全部必答事实',
      }),
    );
    const { service } = makeJudge(invoke);
    const judged = await judgeAnswer(service, answer);

    expect(invoke).toHaveBeenCalledTimes(1);
    const input = (invoke.mock.calls[0][0] as { input: string }).input;
    expect(input).toContain('REQUIRED_FACTS:');
    expect(input).toContain('f-refund-time');
    expect(input).toContain('f-refund-fee');
    expect(input).not.toContain('EXPECTED_ANSWER:');
    expect(judged).toMatchObject({
      verdict: 'complete',
      faithful: true,
      judgeSpecVersion: 'v8',
      judgePromptVersion: 'correctness-v4',
      missingFactIds: [],
      gapFactIds: [],
    });
  });

  it('缺项补写：只补缺失事实，发布补写稿，元数据 repaired', async () => {
    const runModel = jest
      .fn(async () => verdicts('covered'))
      .mockResolvedValueOnce(verdicts('not_covered'))
      .mockResolvedValueOnce(verdicts('covered'));
    const runRepair = jest.fn(
      async (_input: { missingFacts: string }) => REPAIRED,
    );
    const gate = new CoverageGateService({} as any, { runModel, runRepair });

    const result = await runGeneration(gate);
    const answer = replyContent(result);

    expect(answer).toBe(REPAIRED);
    expect(result.transferToHuman).toBeUndefined();
    expect(result.answerPlan).toMatchObject({
      gateStatus: 'repaired',
      missingFactIds: [],
      repairAttempts: 1,
      degradedReason: null,
    });
    expect(runModel).toHaveBeenCalledTimes(2);
    expect(runRepair).toHaveBeenCalledTimes(1);
    const repairInput = runRepair.mock.calls[0][0] as {
      missingFacts: string;
    };
    expect(repairInput.missingFacts).toContain('[f-refund-fee]');
    expect(repairInput.missingFacts).not.toContain('[f-refund-time]');

    const { service } = makeJudge(
      jest.fn(async () =>
        JSON.stringify({ verdict: 'complete', score: 1, reason: 'ok' }),
      ),
    );
    const judged = await judgeAnswer(service, answer);
    expect(judged.verdict).toBe('complete');
    expect(judged.judgePromptVersion).toBe('correctness-v4');
  });

  it('补写仍缺项：fail-closed 转人工，元数据保留缺失 factId', async () => {
    const runModel = jest
      .fn(async () => verdicts('not_covered'))
      .mockResolvedValueOnce(verdicts('not_covered'))
      .mockResolvedValueOnce(verdicts('not_covered'));
    const runRepair = jest.fn(async () => `${DRAFT}`);
    const gate = new CoverageGateService({} as any, { runModel, runRepair });

    const result = await runGeneration(gate);
    const answer = replyContent(result);

    expect(answer).not.toBe(DRAFT);
    expect(answer).not.toContain('1-3 个工作日');
    expect(result.ragSources).toEqual([]);
    expect(result.transferToHuman).toBe(true);
    expect(result.transferReason).toBe('coverage_gate_missing_facts');
    expect(result.answerPlan).toMatchObject({
      gateStatus: 'degraded_missing_facts',
      missingFactIds: ['f-refund-fee'],
      repairAttempts: 1,
      degradedReason: 'missing_facts',
    });
    expect(runRepair).toHaveBeenCalledTimes(1);
  });

  it('依赖失败分账：超时/限流/不可用 fail-closed 且 missingFactIds 为空', async () => {
    const cases = [
      {
        label: 'timeout',
        error: Object.assign(new Error('request timed out'), {
          code: 'ETIMEDOUT',
        }),
        gateStatus: 'degraded_checker_timeout',
        degradedReason: 'checker_timeout',
      },
      {
        label: 'rate_limit',
        error: Object.assign(new Error('Too Many Requests'), { status: 429 }),
        gateStatus: 'degraded_checker_rate_limited',
        degradedReason: 'checker_rate_limited',
      },
      {
        label: 'unavailable',
        error: Object.assign(new Error('connect ECONNREFUSED'), {
          code: 'ECONNREFUSED',
        }),
        gateStatus: 'degraded_checker_unavailable',
        degradedReason: 'checker_unavailable',
      },
    ];

    for (const entry of cases) {
      const gate = new CoverageGateService({} as any, {
        runModel: jest.fn(async () => {
          throw entry.error;
        }),
        runRepair: jest.fn(),
      });
      const result = await runGeneration(gate);

      expect(result.transferToHuman).toBe(true);
      expect(result.ragSources).toEqual([]);
      expect(result.transferReason).toBe(
        `coverage_gate_${entry.degradedReason}`,
      );
      expect(result.answerPlan).toMatchObject({
        gateStatus: entry.gateStatus,
        missingFactIds: [],
        repairAttempts: 0,
        degradedReason: entry.degradedReason,
        checkerVersion: 'coverage-check-v1',
      });
    }
  });

  it('判官 v4 四类结论：complete / incomplete / incorrect / reference_gap', async () => {
    const scenarios = [
      {
        name: 'complete',
        raw: {
          verdict: 'complete',
          score: 1,
          missingFactIds: [],
          gapFactIds: [],
          reason: 'ok',
        },
        expected: {
          verdict: 'complete',
          faithful: true,
          missingFactIds: [],
          gapFactIds: [],
        },
      },
      {
        name: 'incomplete',
        raw: {
          verdict: 'incomplete',
          score: 0.5,
          missingFactIds: ['f-refund-fee'],
          gapFactIds: [],
          reason: '漏了手续费',
        },
        expected: {
          verdict: 'incomplete',
          faithful: null,
          missingFactIds: ['f-refund-fee'],
          gapFactIds: [],
        },
      },
      {
        name: 'incorrect',
        raw: {
          verdict: 'incorrect',
          score: 0,
          unsupportedClaims: ['退款需要 24 小时'],
          reason: '与知识库矛盾',
        },
        expected: {
          verdict: 'incorrect',
          faithful: false,
        },
      },
      {
        name: 'reference_gap',
        raw: {
          verdict: 'reference_gap',
          gapFactIds: ['f-refund-time'],
          reason: '知识库无出处',
        },
        expected: {
          verdict: 'reference_gap',
          faithful: null,
          gapFactIds: ['f-refund-time'],
        },
      },
    ];

    for (const scenario of scenarios) {
      const invoke = jest.fn(async (_input: { input: string }) =>
        JSON.stringify(scenario.raw),
      );
      const { service } = makeJudge(invoke);
      const result = await judgeAnswer(service, DRAFT);

      expect(result.judgeSpecVersion).toBe('v8');
      expect(result.judgePromptVersion).toBe('correctness-v4');
      expect(result.referenceKind).toBe('required_facts');
      expect(result.errorKind).toBeUndefined();
      expect(result).toMatchObject(scenario.expected);
      const input = (invoke.mock.calls[0][0] as { input: string }).input;
      expect(input).toContain('REQUIRED_FACTS:');
      expect(input).not.toContain('EXPECTED_ANSWER:');
    }
  });
});
