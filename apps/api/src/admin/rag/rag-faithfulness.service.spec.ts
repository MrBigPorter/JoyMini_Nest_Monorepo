import {
  CORRECTNESS_PROMPT_VERSION,
  CORRECTNESS_V1_PROMPT_VERSION,
  CORRECTNESS_V3_PROMPT_VERSION,
  CORRECTNESS_V5_PROMPT_VERSION,
  JUDGE_PROMPT_VERSION,
  RagFaithfulnessService,
  parseJudgeOutput,
} from './rag-faithfulness.service';
import { JUDGE_RAW_OUTPUT_LIMIT } from '@api/common/ai/judge-raw-output';
import { structuredOutputEnabled } from '@api/common/ai/judge-structured-output';
import { setAiConfigRuntime } from '@api/admin/ai-config/ai-config.runtime';

jest.mock('meilisearch', () => ({ Meilisearch: class {} }));
jest.mock('p-limit', () => ({
  __esModule: true,
  default:
    () =>
    <T>(fn: () => Promise<T>) =>
      fn(),
}));

describe('parseJudgeOutput', () => {
  it('解析合法 JSON 输出', () => {
    const result = parseJudgeOutput(
      '{"faithful": true, "score": 0.9, "unsupportedClaims": [], "reason": "supported"}',
    );

    expect(result).toEqual({
      faithful: true,
      score: 0.9,
      unsupportedClaims: [],
      reason: 'supported',
    });
  });

  it('容忍 markdown code fence', () => {
    const result = parseJudgeOutput(
      '```json\n{"faithful": false, "score": 0.2, "unsupportedClaims": ["5 days"], "reason": "invented"}\n```',
    );

    expect(result?.faithful).toBe(false);
    expect(result?.score).toBe(0.2);
    expect(result?.unsupportedClaims).toEqual(['5 days']);
  });

  it('非法输出返回 null', () => {
    expect(parseJudgeOutput('not json')).toBeNull();
    expect(parseJudgeOutput('{"score": 0.5}')).toBeNull();
  });

  it('score 会被夹到 0..1', () => {
    expect(
      parseJudgeOutput('{"faithful": true, "score": 1.5, "reason": ""}')?.score,
    ).toBe(1);
    expect(
      parseJudgeOutput('{"faithful": false, "score": -1, "reason": ""}')?.score,
    ).toBe(0);
  });

  it('verdict 归一化大小写、空白与别名', () => {
    expect(parseJudgeOutput('{"verdict":" Complete ","reason":"ok"}')).toEqual({
      faithful: true,
      verdict: 'complete',
      score: 1,
      unsupportedClaims: [],
      missingFacts: [],
      gapFacts: [],
      reason: 'ok',
    });
    expect(parseJudgeOutput('{"verdict":"correct"}')?.verdict).toBe('complete');
    expect(parseJudgeOutput('{"verdict":"Reference Gap"}')?.verdict).toBe(
      'reference_gap',
    );
    expect(parseJudgeOutput('{"verdict":"reference-gap"}')?.verdict).toBe(
      'reference_gap',
    );
    expect(parseJudgeOutput('{"verdict":"incomplete"}')?.faithful).toBeNull();
  });

  it('未知 verdict 记录警告而不是静默丢弃', () => {
    const withFaithful = parseJudgeOutput(
      '{"verdict":"mostly","faithful":true,"score":0.8,"reason":"ok"}',
    );
    expect(withFaithful?.faithful).toBe(true);
    expect(withFaithful?.verdict).toBeUndefined();
    expect(withFaithful?.verdictWarning).toBe('unknown_verdict:mostly');

    // 无显式 faithful 时无法得出合法结论，返回 null（由调用方记录原始输出）。
    expect(parseJudgeOutput('{"verdict":"mostly","reason":"?"}')).toBeNull();
  });

  it('列表字段去空白、去空项、去重并截断到 10 条', () => {
    const claims = [
      '  事实A ',
      '事实A',
      '',
      '   ',
      '事实B',
      42,
      ...Array.from({ length: 12 }, (_, i) => `事实${i + 3}`),
    ];
    const result = parseJudgeOutput(
      JSON.stringify({
        verdict: 'incomplete',
        unsupportedClaims: claims,
        missingFacts: [' 到账时效 ', '到账时效', ''],
        gapFacts: [],
        reason: 'r',
      }),
    );
    expect(result?.missingFacts).toEqual(['到账时效']);
    expect(result?.unsupportedClaims).toHaveLength(10);
    expect(result?.unsupportedClaims?.slice(0, 3)).toEqual([
      '事实A',
      '事实B',
      '事实3',
    ]);
    expect(result?.gapFacts).toEqual([]);
  });

  it('correctness-v4 解析四类结论并保留 factId 列表', () => {
    const complete = parseJudgeOutput(
      JSON.stringify({
        verdict: 'complete',
        score: 1,
        missingFactIds: [],
        gapFactIds: [],
        unsupportedClaims: [],
        reason: 'ok',
      }),
    );
    expect(complete).toMatchObject({
      verdict: 'complete',
      faithful: true,
      missingFactIds: [],
      gapFactIds: [],
    });

    const incomplete = parseJudgeOutput(
      JSON.stringify({
        verdict: 'incomplete',
        score: 0.5,
        missingFactIds: [' f-refund-fee ', 'f-refund-fee', 'f-refund-time'],
        gapFactIds: [],
        missingFacts: ['手续费为 0'],
        reason: '漏了手续费',
      }),
    );
    expect(incomplete?.verdict).toBe('incomplete');
    expect(incomplete?.faithful).toBeNull();
    expect(incomplete?.missingFactIds).toEqual([
      'f-refund-fee',
      'f-refund-time',
    ]);
    expect(incomplete?.gapFactIds).toEqual([]);
    expect(incomplete?.missingFacts).toEqual(['手续费为 0']);

    const gap = parseJudgeOutput(
      JSON.stringify({
        verdict: 'reference_gap',
        gapFactIds: ['f-return-path'],
        missingFactIds: [],
        reason: 'KB 无出处',
      }),
    );
    expect(gap?.verdict).toBe('reference_gap');
    expect(gap?.faithful).toBeNull();
    expect(gap?.gapFactIds).toEqual(['f-return-path']);
    expect(gap?.missingFactIds).toEqual([]);

    const incorrect = parseJudgeOutput(
      JSON.stringify({
        verdict: 'incorrect',
        score: 0,
        missingFactIds: [],
        gapFactIds: [],
        unsupportedClaims: ['24 小时后不可退'],
        reason: '与 KB 矛盾',
      }),
    );
    expect(incorrect?.verdict).toBe('incorrect');
    expect(incorrect?.faithful).toBe(false);
    expect(incorrect?.unsupportedClaims).toEqual(['24 小时后不可退']);
  });

  it('correctness-v5 解析 omittedSupportingFactIds 并保持可选诊断语义', () => {
    const complete = parseJudgeOutput(
      JSON.stringify({
        verdict: 'complete',
        score: 1,
        missingFactIds: [],
        gapFactIds: [],
        omittedSupportingFactIds: [' f-extra ', 'f-extra', 'f-tip'],
        unsupportedClaims: [],
        reason: 'must_have 全覆盖，支持事实未提',
      }),
    );
    expect(complete).toMatchObject({
      verdict: 'complete',
      faithful: true,
      missingFactIds: [],
      gapFactIds: [],
      omittedSupportingFactIds: ['f-extra', 'f-tip'],
    });

    const v4 = parseJudgeOutput(
      JSON.stringify({
        verdict: 'complete',
        missingFactIds: [],
        gapFactIds: [],
        reason: 'ok',
      }),
    );
    expect(v4).not.toHaveProperty('omittedSupportingFactIds');
  });

  it('旧 correctness-v3 解析结果不凭空增加 factId 字段', () => {
    const legacy = parseJudgeOutput(
      JSON.stringify({
        verdict: 'incomplete',
        missingFacts: ['到账时效'],
        reason: 'r',
      }),
    );
    expect(legacy?.missingFacts).toEqual(['到账时效']);
    expect(legacy).not.toHaveProperty('missingFactIds');
    expect(legacy).not.toHaveProperty('gapFactIds');
    expect(legacy).not.toHaveProperty('omittedSupportingFactIds');
  });
});

describe('structuredOutputEnabled', () => {
  it('默认开启，只有显式 false 才关闭', () => {
    expect(structuredOutputEnabled(undefined)).toBe(true);
    expect(structuredOutputEnabled(null)).toBe(true);
    expect(structuredOutputEnabled('')).toBe(true);
    expect(structuredOutputEnabled('true')).toBe(true);
    expect(structuredOutputEnabled('false')).toBe(false);
    expect(structuredOutputEnabled(' FALSE ')).toBe(false);
  });
});

describe('RagFaithfulnessService', () => {
  function makeService({
    spec,
    repeatsEnv,
    chunks = {},
    chunksById = {},
    invoke,
    structuredInvoke,
    structuredEnv = 'false',
  }: {
    spec?: string;
    repeatsEnv?: string | number;
    chunks?: Record<string, Array<Record<string, unknown>>>;
    chunksById?: Record<string, Array<Record<string, unknown>>>;
    invoke?: jest.Mock;
    structuredInvoke?: jest.Mock;
    structuredEnv?: string | boolean;
  } = {}) {
    const config = {
      get: jest.fn((key: string, fallback?: unknown) => {
        if (key === 'EVAL_JUDGE_SPEC') return spec;
        if (key === 'EVAL_JUDGE_REPEATS') return repeatsEnv;
        if (key === 'EVAL_JUDGE_STRUCTURED_OUTPUT') return structuredEnv;
        return fallback;
      }),
    };
    const rag = {
      getChunksByDocId: jest.fn(async (docId: string) => chunks[docId] ?? []),
      getChunksByIds: jest.fn(async (chunkIds: string[]) =>
        chunkIds.flatMap((chunkId) => chunksById[chunkId] ?? []),
      ),
    };
    const service = new RagFaithfulnessService(config as any, rag as any);
    const chainInvoke =
      invoke ??
      jest.fn(async () => '{"faithful": true, "score": 1, "reason": "ok"}');
    (service as any).chain = { invoke: chainInvoke };
    (service as any).correctnessChain = { invoke: chainInvoke };
    (service as any).correctnessV1Chain = { invoke: chainInvoke };
    (service as any).correctnessV3Chain = { invoke: chainInvoke };
    (service as any).correctnessV4Chain = { invoke: chainInvoke };
    (service as any).correctnessV5Chain = { invoke: chainInvoke };
    const structuredCalls = structuredInvoke ?? jest.fn();
    (service as any).structuredChain = { invoke: structuredCalls };
    (service as any).structuredCorrectnessChain = { invoke: structuredCalls };
    (service as any).structuredCorrectnessV1Chain = { invoke: structuredCalls };
    (service as any).structuredCorrectnessV3Chain = { invoke: structuredCalls };
    (service as any).structuredCorrectnessV4Chain = { invoke: structuredCalls };
    (service as any).structuredCorrectnessV5Chain = { invoke: structuredCalls };
    return {
      service,
      rag,
      chainInvoke,
      config,
      structuredInvoke: structuredCalls,
    };
  }

  const chunk = (docId: string, content: string) => ({
    docId,
    title: docId,
    content,
  });

  const source = [{ docId: 'd', content: 'c' }];

  /** 按顺序返回给定输出（字符串视为成功，Error 视为调用失败）。 */
  const invokeSequence = (...outputs: Array<string | Error>) => {
    let index = 0;
    return jest.fn(async () => {
      const next = outputs[Math.min(index, outputs.length - 1)];
      index += 1;
      if (next instanceof Error) throw next;
      return next;
    });
  };

  const faithfulJson = (faithful: boolean, reason = 'r') =>
    JSON.stringify({ faithful, score: faithful ? 1 : 0, reason });

  it('没有 golden 时按 citedDocIds 由服务端取 chunk（v4 旧口径）', async () => {
    const { service, rag, chainInvoke } = makeService({
      spec: 'v4',
      chunks: { 'refund-policy': [chunk('refund-policy', '退款 1-3 天')] },
      repeatsEnv: 1,
    });

    const result = await service.judge({
      question: '退款多久到账？',
      answer: '1-3 天',
      citedDocIds: ['refund-policy'],
    });

    expect(rag.getChunksByDocId).toHaveBeenCalledWith('refund-policy');
    expect(chainInvoke).toHaveBeenCalledTimes(1);
    expect(result.faithful).toBe(true);
    expect(result.judgeSpecVersion).toBe('v4');
    expect(result.judgePromptVersion).toBe(JUDGE_PROMPT_VERSION);
    expect(result.judgeInputHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('把判官输入截断标记透传到结果', async () => {
    const ids = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'];
    const chunks = Object.fromEntries(
      ids.map((docId) => [docId, [chunk(docId, 'x'.repeat(3000))]]),
    );
    const { service } = makeService({ spec: 'v4', repeatsEnv: 1, chunks });

    const result = await service.judge({
      question: 'q',
      answer: 'a'.repeat(5000),
      expectedDocIds: ids,
    });

    expect(result.judgeInputTruncation).toEqual({
      truncatedSources: 4,
      droppedSources: 2,
      answerTruncated: true,
    });
  });

  it('expected 与 cited 合并去重，golden 文档优先（v4）', async () => {
    const { service, rag } = makeService({
      spec: 'v4',
      repeatsEnv: 1,
      chunks: {
        golden: [chunk('golden', 'golden text')],
        cited: [chunk('cited', 'cited text')],
      },
    });

    await service.judge({
      question: 'q',
      answer: 'a',
      expectedDocIds: ['golden'],
      citedDocIds: ['golden', 'cited'],
    });

    expect(
      rag.getChunksByDocId.mock.calls.map((call: unknown[]) => call[0]),
    ).toEqual(['golden', 'cited']);
  });

  it('v4：citedChunkIds 精确取 chunk，不再展开整篇文档', async () => {
    const { service, rag } = makeService({
      spec: 'v4',
      repeatsEnv: 1,
      chunks: { golden: [chunk('golden', 'golden text')] },
      chunksById: {
        c1: [chunk('cited', 'cited chunk 1')],
        c2: [chunk('cited', 'cited chunk 2')],
      },
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      expectedDocIds: ['golden'],
      citedDocIds: ['cited'],
      citedChunkIds: ['c1', 'c2'],
    });

    expect(rag.getChunksByIds).toHaveBeenCalledWith(['c1', 'c2']);
    // cited 文档已被精确 chunk 覆盖，不再整篇展开
    expect(
      rag.getChunksByDocId.mock.calls.map((call: unknown[]) => call[0]),
    ).toEqual(['golden']);
    expect(result.sourceCount).toBe(3);
  });

  it('v4：doc:<documentId> 形式的 chunkId 回退整篇文档', async () => {
    const { service, rag } = makeService({
      spec: 'v4',
      repeatsEnv: 1,
      chunks: { 'broad-doc': [chunk('broad-doc', 'whole doc')] },
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      citedChunkIds: ['doc:broad-doc'],
    });

    expect(rag.getChunksByIds).not.toHaveBeenCalled();
    expect(rag.getChunksByDocId).toHaveBeenCalledWith('broad-doc');
    expect(result.sourceCount).toBe(1);
  });

  it('v4：cited chunk 属于 golden 文档时跳过，避免重复', async () => {
    const { service } = makeService({
      spec: 'v4',
      repeatsEnv: 1,
      chunks: { golden: [chunk('golden', 'golden text')] },
      chunksById: { c1: [chunk('golden', 'golden text')] },
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      expectedDocIds: ['golden'],
      citedChunkIds: ['c1'],
    });

    expect(result.sourceCount).toBe(1);
  });

  it('v3：忽略 citedChunkIds，保持按 docId 取全文的旧口径', async () => {
    const { service, rag } = makeService({
      spec: 'v3',
      repeatsEnv: 1,
      chunks: { cited: [chunk('cited', 'whole doc')] },
      chunksById: { c1: [chunk('cited', 'one chunk')] },
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      citedDocIds: ['cited'],
      citedChunkIds: ['c1'],
    });

    expect(rag.getChunksByIds).not.toHaveBeenCalled();
    expect(rag.getChunksByDocId).toHaveBeenCalledWith('cited');
    expect(result.judgeSpecVersion).toBe('v3');
  });

  it('没有任何来源：返回 not_applicable，不调用判官', async () => {
    const { service, chainInvoke } = makeService();

    const result = await service.judge({
      question: 'q',
      answer: 'a',
    });

    expect(chainInvoke).not.toHaveBeenCalled();
    expect(result.faithful).toBeNull();
    expect(result.score).toBeNull();
    expect(result.errorKind).toBe('not_applicable');
    expect(result.judgeSpecVersion).toBe('v7');
    expect(result.judgeRepeats).toBeUndefined();
  });

  it('三次判定一致：采用该结论，agreement 1', async () => {
    const { service, chainInvoke } = makeService({
      chunks: { d: [chunk('d', 'c')] },
      invoke: invokeSequence(
        faithfulJson(true),
        faithfulJson(true),
        faithfulJson(true),
      ),
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(chainInvoke).toHaveBeenCalledTimes(3);
    expect(result.faithful).toBe(true);
    expect(result.judgeRepeats).toBe(3);
    expect(result.judgeAttempts).toHaveLength(3);
    expect(result.judgeSuccessfulAttempts).toBe(3);
    expect(result.judgeAgreement).toBe(1);
    expect(result.judgeDisagreement).toBe(false);
    expect(result.judgeLowAttempts).toBe(false);
  });

  it('三次判定 2:1：采用多数结论，agreement 0.67', async () => {
    const { service } = makeService({
      chunks: { d: [chunk('d', 'c')] },
      invoke: invokeSequence(
        faithfulJson(false),
        faithfulJson(false),
        faithfulJson(true),
      ),
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(result.faithful).toBe(false);
    expect(result.judgeAgreement).toBe(0.67);
    expect(result.judgeDisagreement).toBe(false);
    expect(result.judgeLowAttempts).toBe(false);
  });

  it('两次成功但结论相反：平票记 judge_error，单列分歧', async () => {
    const { service } = makeService({
      chunks: { d: [chunk('d', 'c')] },
      invoke: invokeSequence(
        faithfulJson(true),
        faithfulJson(false),
        new Error('judge timed out'),
      ),
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(result.faithful).toBeNull();
    expect(result.reason).toBe('judge_disagreement');
    expect(result.errorKind).toBe('timeout');
    expect(result.judgeAgreement).toBe(0.5);
    expect(result.judgeDisagreement).toBe(true);
    expect(result.judgeLowAttempts).toBe(false);
  });

  it('仅 1 次成功：记 judge_error，保留逐次错误类型', async () => {
    const { service } = makeService({
      chunks: { d: [chunk('d', 'c')] },
      invoke: invokeSequence(
        faithfulJson(true),
        new Error('judge rate limit 429'),
        new Error('judge timed out'),
      ),
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(result.faithful).toBeNull();
    expect(result.reason).toBe('judge_disagreement');
    expect(result.errorKind).toBe('rate_limit');
    expect(result.judgeSuccessfulAttempts).toBe(1);
    expect(result.judgeAgreement).toBe(1);
    expect(result.judgeDisagreement).toBe(true);
    expect(result.judgeLowAttempts).toBe(true);
  });

  it('三次全部失败：沿用失败分类，agreement 0', async () => {
    const { service } = makeService({
      chunks: { d: [chunk('d', 'c')] },
      invoke: invokeSequence(
        new Error('invalid api key'),
        new Error('invalid api key'),
        new Error('invalid api key'),
      ),
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(result.faithful).toBeNull();
    expect(result.reason).toBe('judge_error');
    expect(result.errorKind).toBe('auth');
    expect(result.judgeSuccessfulAttempts).toBe(0);
    expect(result.judgeAgreement).toBe(0);
    expect(result.judgeDisagreement).toBe(false);
    expect(result.judgeLowAttempts).toBe(true);
  });

  it('N=1 等价单次判定，并标记尝试次数不足', async () => {
    const { service, chainInvoke } = makeService({
      chunks: { d: [chunk('d', 'c')] },
      invoke: invokeSequence(faithfulJson(true)),
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
      repeats: 1,
    });

    expect(chainInvoke).toHaveBeenCalledTimes(1);
    expect(result.faithful).toBe(true);
    expect(result.judgeRepeats).toBe(1);
    expect(result.judgeAgreement).toBe(1);
    expect(result.judgeLowAttempts).toBe(true);
  });

  it('EVAL_JUDGE_REPEATS 非法值回落 3 次', async () => {
    const { service, chainInvoke, config } = makeService({
      repeatsEnv: '4',
      chunks: { d: [chunk('d', 'c')] },
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(config.get).toHaveBeenCalledWith('EVAL_JUDGE_REPEATS');
    expect(chainInvoke).toHaveBeenCalledTimes(3);
    expect(result.judgeRepeats).toBe(3);
  });

  it('判官输出无法解析：faithful null + output_format，不算回答错误', async () => {
    const { service } = makeService({
      chunks: { d: [chunk('d', 'c')] },
      invoke: jest.fn(async () => 'not json'),
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(result.faithful).toBeNull();
    expect(result.score).toBeNull();
    expect(result.errorKind).toBe('output_format');
  });

  it('判官调用失败：按错误类型归档', async () => {
    const { service } = makeService({
      chunks: { d: [chunk('d', 'c')] },
      invoke: jest.fn(async () => {
        throw new Error('judge timed out after 30s');
      }),
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(result.faithful).toBeNull();
    expect(result.errorKind).toBe('timeout');
    expect(result.judgeInputHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('成功判定带截断后的原始输出与截断标记', async () => {
    const raw = faithfulJson(true, 'supported');
    const { service } = makeService({
      chunks: { d: [chunk('d', 'c')] },
      repeatsEnv: 1,
      invoke: jest.fn(async () => raw),
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(result.judgeAttempts?.[0].rawOutput).toBe(raw);
    expect(result.judgeAttempts?.[0].rawTruncated).toBe(false);
    expect(result.rawOutput).toBe(raw);
    expect(result.rawTruncated).toBe(false);
  });

  it('解析失败同样保留原始输出，便于复盘', async () => {
    const { service } = makeService({
      chunks: { d: [chunk('d', 'c')] },
      repeatsEnv: 1,
      invoke: jest.fn(async () => 'not json at all'),
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(result.errorKind).toBe('output_format');
    expect(result.judgeAttempts?.[0].rawOutput).toBe('not json at all');
    expect(result.rawOutput).toBe('not json at all');
    expect(result.rawTruncated).toBe(false);
  });

  it('原始输出超过上限时截断并标记', async () => {
    const raw = `{"faithful": true, "score": 1, "reason": "${'x'.repeat(5000)}"}`;
    const { service } = makeService({
      chunks: { d: [chunk('d', 'c')] },
      repeatsEnv: 1,
      invoke: jest.fn(async () => raw),
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(result.rawOutput).toHaveLength(JUDGE_RAW_OUTPUT_LIMIT);
    expect(result.rawTruncated).toBe(true);
    expect(result.judgeAttempts?.[0].rawTruncated).toBe(true);
  });

  it('EVAL_JUDGE_SPEC=v1 时走旧口径并标注版本', async () => {
    const { service } = makeService({
      spec: 'v1',
      chunks: { d: [chunk('d', 'c')] },
      repeatsEnv: 1,
    });

    const result = await service.judge({
      question: 'q',
      answer: 'a',
      sources: source,
    });

    expect(result.judgeSpecVersion).toBe('v1');
    expect(result.judgePromptVersion).toBe(JUDGE_PROMPT_VERSION);
    expect(result.faithful).toBe(true);
  });

  it('判官提示词版本随解码约束上调', () => {
    expect(JUDGE_PROMPT_VERSION).toBe('strict-v2');
  });

  it('未配置开关时服务内持有结构化链（默认开启）', () => {
    const config = {
      get: jest.fn((key: string, fallback?: unknown) => {
        if (key === 'AI_LLM_TYPE') return 'online';
        if (key === 'DEEPSEEK_API_KEY') return 'test-key';
        return fallback;
      }),
    };
    const service = new RagFaithfulnessService(
      config as any,
      {
        getChunksByDocId: jest.fn(),
      } as any,
    );

    expect((service as any).structuredChain).toBeDefined();
  });

  describe('v5 correctness（预期答案口径，legacy prompt）', () => {
    it('有预期答案：只送问题/回答/预期答案，不取任何文档', async () => {
      const { service, rag, chainInvoke } = makeService({
        spec: 'v5',
        repeatsEnv: 1,
      });

      const result = await service.judge({
        question: '退款多久到账？',
        answer: '3–5 个工作日。',
        expectedAnswer: '退款审核通过后 3–5 个工作日到账。',
        expectedDocIds: ['refund-policy'],
        citedDocIds: ['refund-policy'],
      });

      expect(rag.getChunksByDocId).not.toHaveBeenCalled();
      expect(rag.getChunksByIds).not.toHaveBeenCalled();
      expect(chainInvoke).toHaveBeenCalledTimes(1);
      const input = chainInvoke.mock.calls[0][0] as { input: string };
      expect(input.input).toContain('EXPECTED_ANSWER:');
      expect(input.input).not.toContain('SOURCES:');
      expect(result.faithful).toBe(true);
      expect(result.judgeSpecVersion).toBe('v5');
      expect(result.judgePromptVersion).toBe(CORRECTNESS_V1_PROMPT_VERSION);
      expect(result.judgePromptVersion).toBe('correctness-v1');
      expect(result.referenceKind).toBe('expected_answer');
      expect(result.sourceCount).toBe(0);
      expect(result.judgeInputTruncation).toEqual({
        truncatedSources: 0,
        droppedSources: 0,
        answerTruncated: false,
        expectedAnswerTruncated: false,
      });
    });

    it('缺预期答案（按 docId 调用）：missing_reference，零判官调用', async () => {
      const { service, rag, chainInvoke } = makeService({
        spec: 'v5',
        repeatsEnv: 1,
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        expectedDocIds: ['golden'],
        citedChunkIds: ['c1'],
      });

      expect(rag.getChunksByDocId).not.toHaveBeenCalled();
      expect(rag.getChunksByIds).not.toHaveBeenCalled();
      expect(chainInvoke).not.toHaveBeenCalled();
      expect(result.faithful).toBeNull();
      expect(result.score).toBeNull();
      expect(result.reason).toBe('missing_reference');
      expect(result.errorKind).toBe('not_applicable');
      expect(result.referenceKind).toBe('missing');
      expect(result.judgePromptVersion).toBe(CORRECTNESS_V1_PROMPT_VERSION);
      expect(result.judgeSpecVersion).toBe('v5');
    });

    it('仍传 sources 的旧调用方保持来源口径（strict-v2）', async () => {
      const { service, chainInvoke } = makeService({
        repeatsEnv: 1,
        invoke: jest.fn(async () => faithfulJson(true)),
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        sources: source,
      });

      expect(chainInvoke).toHaveBeenCalledTimes(1);
      expect(result.judgePromptVersion).toBe(JUDGE_PROMPT_VERSION);
      expect(result.referenceKind).toBeUndefined();
    });

    it('判官失败仍走 judge_error 分类，不记 missing_reference', async () => {
      const { service } = makeService({
        spec: 'v6',
        repeatsEnv: 1,
        invoke: jest.fn(async () => {
          throw new Error('judge timed out after 30s');
        }),
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        expectedAnswer: '预期答案',
      });

      expect(result.faithful).toBeNull();
      expect(result.reason).toBe('judge_error');
      expect(result.errorKind).toBe('timeout');
      expect(result.referenceKind).toBe('expected_answer');
    });

    it('预期答案超过 4000 字符时截断并留标记', async () => {
      const { service, chainInvoke } = makeService({
        spec: 'v5',
        repeatsEnv: 1,
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        expectedAnswer: 'x'.repeat(4001),
      });

      const input = chainInvoke.mock.calls[0][0] as { input: string };
      expect(input.input).not.toContain('x'.repeat(4001));
      expect(result.judgeInputTruncation?.expectedAnswerTruncated).toBe(true);
    });
  });

  describe('答案事实契约开关决定默认判官版本', () => {
    const switchEntry = (value: boolean) => ({
      getEntrySync: (key: string) =>
        key === 'switches.answerFactContractEnabled'
          ? ({
              key,
              value,
              version: 1,
              source: 'db',
              stale: false,
              highRisk: true,
              appliesAt: 'runtime',
              fetchedAt: 0,
            } as any)
          : undefined,
    });

    afterEach(() => {
      setAiConfigRuntime(null);
    });

    it('开关开启且未显式指定版本：默认 v9 / correctness-v5（契约 v2）', async () => {
      setAiConfigRuntime(switchEntry(true));
      const { service, chainInvoke } = makeService({ repeatsEnv: 1 });
      const result = await service.judge({
        question: '退款多久到账？',
        answer: '3–5 个工作日。',
        requiredFacts: [
          {
            factId: 'refund_timing',
            factText: '退款审核通过后 3–5 个工作日到账',
            essentiality: 'must_have',
            sourceRefs: [{ docKey: 'refund-policy' }],
          },
        ],
      });
      expect(chainInvoke).toHaveBeenCalledTimes(1);
      expect(result.judgeSpecVersion).toBe('v9');
      expect(result.judgePromptVersion).toBe('correctness-v5');
      expect(result.referenceKind).toBe('required_facts');
      const input = (chainInvoke.mock.calls[0][0] as { input: string }).input;
      expect(input).toContain('essentiality=must_have');
    });

    it('开关开启但事实为 legacy_v1：v9 标 missing_reference，不推断默认等级', async () => {
      setAiConfigRuntime(switchEntry(true));
      const { service, chainInvoke } = makeService({ repeatsEnv: 1 });
      const result = await service.judge({
        question: '退款多久到账？',
        answer: '3–5 个工作日。',
        requiredFacts: [
          {
            factId: 'refund_timing',
            factText: '退款审核通过后 3–5 个工作日到账',
          },
        ],
      });
      expect(chainInvoke).not.toHaveBeenCalled();
      expect(result.reason).toBe('missing_reference');
      expect(result.errorKind).toBe('not_applicable');
      expect(result.judgeSpecVersion).toBe('v9');
      expect(result.judgePromptVersion).toBe('correctness-v5');
    });

    it('开关关闭且未显式指定版本：仍默认 v7 / correctness-v3', async () => {
      setAiConfigRuntime(switchEntry(false));
      const { service } = makeService({ repeatsEnv: 1 });
      const result = await service.judge({
        question: '退款多久到账？',
        answer: '3–5 个工作日。',
        expectedAnswer: '退款审核通过后 3–5 个工作日到账。',
      });
      expect(result.judgeSpecVersion).toBe('v7');
      expect(result.judgePromptVersion).toBe(CORRECTNESS_V3_PROMPT_VERSION);
    });

    it('显式请求版本优先于开关默认值', async () => {
      setAiConfigRuntime(switchEntry(true));
      const { service } = makeService({ repeatsEnv: 1 });
      const result = await service.judge({
        question: '退款多久到账？',
        answer: '3–5 个工作日。',
        expectedAnswer: '退款审核通过后 3–5 个工作日到账。',
        judgeSpecVersion: 'v6',
      });
      expect(result.judgeSpecVersion).toBe('v6');
    });
  });

  describe('v7 KB 唯一权威正确性（默认口径，兼容 v6）', () => {
    it('默认 v7 装配 golden/cited 角色证据并按 correctness-v3 调用', async () => {
      const { service, rag, chainInvoke } = makeService({
        repeatsEnv: 1,
        chunks: {
          golden: [chunk('golden', '黄金正文')],
          cited: [chunk('cited', '引用正文')],
        },
      });

      const result = await service.judge({
        question: '退款多久到账？',
        answer: '3–5 个工作日。',
        expectedAnswer: '退款审核通过后 3–5 个工作日到账。',
        expectedDocIds: ['golden'],
        citedDocIds: ['cited'],
      });

      expect(rag.getChunksByDocId).toHaveBeenCalledWith('golden');
      expect(rag.getChunksByDocId).toHaveBeenCalledWith('cited');
      expect(chainInvoke).toHaveBeenCalledTimes(1);
      const input = chainInvoke.mock.calls[0][0] as { input: string };
      expect(input.input).toContain('REFERENCE_SOURCES:');
      expect(input.input).toContain('[GOLDEN docId=golden]');
      expect(input.input).toContain('CITED_SOURCES:');
      expect(input.input).toContain('[CITED docId=cited]');
      expect(result.judgeSpecVersion).toBe('v7');
      expect(result.judgePromptVersion).toBe(CORRECTNESS_V3_PROMPT_VERSION);
      expect(result.judgePromptVersion).toBe('correctness-v3');
      expect(result.evidenceRoles).toEqual({ golden: 1, cited: 1 });
      expect(result.missingCitedSources).toBe(0);
      expect(result.judgeInputTruncation).toMatchObject({
        goldenSources: 1,
        citedSources: 1,
      });
      expect(result.referenceKind).toBe('expected_answer');
    });

    it('citedChunkIds 精确取 chunk 并透传缺失计数', async () => {
      const { service, chainInvoke } = makeService({
        repeatsEnv: 1,
        chunks: { golden: [chunk('golden', '黄金正文')] },
        chunksById: {
          c1: [{ docId: 'refund', chunkId: 'c1', content: '精确 chunk' }],
        },
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        expectedAnswer: 'expected',
        expectedDocIds: ['golden'],
        citedChunkIds: ['c1', 'c-missing'],
      });

      const input = chainInvoke.mock.calls[0][0] as { input: string };
      expect(input.input).toContain('[CITED docId=refund chunkId=c1]');
      expect(result.evidenceRoles).toEqual({ golden: 1, cited: 1 });
      expect(result.missingCitedSources).toBe(1);
      expect(result.judgeInputTruncation?.missingCitedSources).toBe(1);
      expect(result.faithful).toBe(true);
    });

    it('golden 请求但解析为空：evidence_unavailable，零模型调用，不降级', async () => {
      const { service, chainInvoke } = makeService({ repeatsEnv: 1 });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        expectedAnswer: 'expected',
        expectedDocIds: ['missing-golden'],
        citedDocIds: ['some-cited'],
      });

      expect(chainInvoke).not.toHaveBeenCalled();
      expect(result.faithful).toBeNull();
      expect(result.score).toBeNull();
      expect(result.reason).toBe('judge_error');
      expect(result.error).toBe('golden_evidence_unavailable');
      expect(result.errorKind).toBe('evidence_unavailable');
      expect(result.judgeSpecVersion).toBe('v7');
      expect(result.judgePromptVersion).toBe(CORRECTNESS_V3_PROMPT_VERSION);
      expect(result.evidenceRoles).toEqual({ golden: 0, cited: 0 });
      expect(result.usage).toBeUndefined();
    });

    it('无 golden 请求时只送 cited 证据；两者皆无仍可判定', async () => {
      const { service, chainInvoke } = makeService({ repeatsEnv: 1 });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        expectedAnswer: 'expected',
        citedDocIds: ['missing-cited'],
      });

      expect(chainInvoke).toHaveBeenCalledTimes(1);
      const input = chainInvoke.mock.calls[0][0] as { input: string };
      expect(input.input).not.toContain('REFERENCE_SOURCES:');
      expect(input.input).not.toContain('CITED_SOURCES:');
      expect(result.evidenceRoles).toEqual({ golden: 0, cited: 0 });
      expect(result.missingCitedSources).toBe(1);
    });

    it('v7 分层结论：incomplete 忠实为 null，reference_gap 算成功判定，incorrect 为 false', async () => {
      const run = async (payload: Record<string, unknown>) => {
        const { service } = makeService({
          repeatsEnv: 1,
          invoke: jest.fn(async () => JSON.stringify(payload)),
        });
        return service.judge({
          question: 'q',
          answer: 'a',
          expectedAnswer: 'expected',
        });
      };

      const incomplete = await run({
        verdict: 'incomplete',
        score: 0.6,
        missingFacts: ['到账时效'],
        reason: '漏了时效',
      });
      expect(incomplete.verdict).toBe('incomplete');
      expect(incomplete.faithful).toBeNull();
      expect(incomplete.missingFacts).toEqual(['到账时效']);
      expect(incomplete.errorKind).toBeUndefined();
      expect(incomplete.judgeSuccessfulAttempts).toBe(1);

      const gap = await run({
        verdict: 'reference_gap',
        gapFacts: ['退货路径'],
        reason: 'KB 无出处',
      });
      expect(gap.verdict).toBe('reference_gap');
      expect(gap.faithful).toBeNull();
      expect(gap.gapFacts).toEqual(['退货路径']);
      expect(gap.errorKind).toBeUndefined();
      expect(gap.judgeSuccessfulAttempts).toBe(1);

      const incorrect = await run({
        verdict: 'incorrect',
        score: 0,
        unsupportedClaims: ['不存在的规定'],
        reason: '与 KB 矛盾',
      });
      expect(incorrect.verdict).toBe('incorrect');
      expect(incorrect.faithful).toBe(false);
      expect(incorrect.judgeSuccessfulAttempts).toBe(1);
    });

    it('v7 多数聚合按 verdict 投票，而非按派生 faithful', async () => {
      const outputs = [
        JSON.stringify({
          verdict: 'incomplete',
          missingFacts: ['f'],
          reason: 'r1',
        }),
        JSON.stringify({
          verdict: 'incomplete',
          missingFacts: ['f'],
          reason: 'r2',
        }),
        JSON.stringify({ verdict: 'complete', reason: 'r3' }),
      ];
      const { service } = makeService({
        repeatsEnv: 3,
        invoke: invokeSequence(...outputs),
      });
      const result = await service.judge({
        question: 'q',
        answer: 'a',
        expectedAnswer: 'expected',
      });
      expect(result.verdict).toBe('incomplete');
      expect(result.faithful).toBeNull();
      expect(result.judgeAgreement).toBeCloseTo(0.67, 2);
    });

    it('v5 与 v6 各自使用配对的 prompt 版本与链', async () => {
      const v5 = makeService({ spec: 'v5', repeatsEnv: 1 });
      const v6 = makeService({ spec: 'v6', repeatsEnv: 1 });
      const v5Chain = jest.fn(async () => faithfulJson(true));
      const v6Chain = jest.fn(async () => faithfulJson(true));
      (v5.service as any).correctnessV1Chain = { invoke: v5Chain };
      (v5.service as any).correctnessChain = { invoke: jest.fn() };
      (v6.service as any).correctnessV1Chain = { invoke: jest.fn() };
      (v6.service as any).correctnessChain = { invoke: v6Chain };

      const v5Result = await v5.service.judge({
        question: 'q',
        answer: 'a',
        expectedAnswer: 'expected',
      });
      const v6Result = await v6.service.judge({
        question: 'q',
        answer: 'a',
        expectedAnswer: 'expected',
      });

      expect(v5Chain).toHaveBeenCalledTimes(1);
      expect(v6Chain).toHaveBeenCalledTimes(1);
      expect(v5Result.judgePromptVersion).toBe(CORRECTNESS_V1_PROMPT_VERSION);
      expect(v6Result.judgePromptVersion).toBe(CORRECTNESS_PROMPT_VERSION);
    });
  });

  describe('结构化输出', () => {
    const structuredOk = (verdict: Record<string, unknown>) =>
      jest.fn(async () => ({
        raw: { content: JSON.stringify(verdict) },
        parsed: verdict,
      }));

    it('结构化成功：直接用 parsed，不再调文本链', async () => {
      const structuredInvoke = structuredOk({
        faithful: false,
        score: 0.1,
        reason: 'invented',
      });
      const { service, chainInvoke } = makeService({
        structuredEnv: 'true',
        structuredInvoke,
        repeatsEnv: 1,
        chunks: { d: [chunk('d', 'c')] },
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        sources: source,
      });

      expect(structuredInvoke).toHaveBeenCalledTimes(1);
      expect(structuredInvoke).toHaveBeenCalledWith(
        { input: expect.any(String) },
        // 用量采集器挂在链调用配置上（task 5.1）。
        { callbacks: [expect.objectContaining({ role: 'judge' })] },
      );
      expect(chainInvoke).not.toHaveBeenCalled();
      expect(result.faithful).toBe(false);
      expect(result.score).toBe(0.1);
      expect(result.errorKind).toBeUndefined();
      expect(result.judgeAttempts?.[0].rawOutput).toBe(
        '{"faithful":false,"score":0.1,"reason":"invented"}',
      );
    });

    it('schema 不匹配时回退解析同一次原始输出，不重发请求', async () => {
      const structuredInvoke = jest.fn(async () => ({
        // zod 拒绝：unsupportedClaims 不是数组。
        raw: {
          content:
            '{"faithful":true,"score":"high","reason":"ok","unsupportedClaims":"n/a"}',
        },
        parsed: null,
      }));
      const { service, chainInvoke } = makeService({
        structuredEnv: 'true',
        structuredInvoke,
        repeatsEnv: 1,
        chunks: { d: [chunk('d', 'c')] },
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        sources: source,
      });

      // 文本解析救回：分值非数字时按 faithful 兜底，声明列表过滤为非数组。
      expect(result.faithful).toBe(true);
      expect(result.score).toBe(1);
      expect(result.unsupportedClaims).toEqual([]);
      expect(structuredInvoke).toHaveBeenCalledTimes(1);
      expect(chainInvoke).not.toHaveBeenCalled();
    });

    it('提供方拒绝结构化请求（4xx）时降级走文本链', async () => {
      const structuredInvoke = jest.fn(async () => {
        throw Object.assign(
          new Error('400 This response_format type is unavailable now'),
          { status: 400 },
        );
      });
      const { service, chainInvoke } = makeService({
        structuredEnv: 'true',
        structuredInvoke,
        repeatsEnv: 1,
        chunks: { d: [chunk('d', 'c')] },
        invoke: jest.fn(async () => faithfulJson(true, 'supported')),
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        sources: source,
      });

      expect(structuredInvoke).toHaveBeenCalledTimes(1);
      expect(chainInvoke).toHaveBeenCalledTimes(1);
      expect(result.faithful).toBe(true);
      expect(result.reason).toBe('supported');
    });

    it('结构化与文本都失败：仍记输出格式', async () => {
      const structuredInvoke = jest.fn(async () => {
        throw Object.assign(new Error('400 bad request'), { status: 400 });
      });
      const { service, chainInvoke } = makeService({
        structuredEnv: 'true',
        structuredInvoke,
        repeatsEnv: 1,
        chunks: { d: [chunk('d', 'c')] },
        invoke: jest.fn(async () => 'not json'),
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        sources: source,
      });

      expect(chainInvoke).toHaveBeenCalledTimes(1);
      expect(result.faithful).toBeNull();
      expect(result.errorKind).toBe('output_format');
      expect(result.rawOutput).toBe('not json');
    });

    it('只返回未知 verdict 时把原因写入 error 与 verdictWarning', async () => {
      const { service } = makeService({
        structuredEnv: 'false',
        repeatsEnv: 1,
        chunks: { d: [chunk('d', 'c')] },
        invoke: jest.fn(async () => '{"verdict":"mostly","reason":"unclear"}'),
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        sources: source,
      });

      expect(result.faithful).toBeNull();
      expect(result.errorKind).toBe('output_format');
      expect(result.verdictWarning).toBe('unknown_verdict:mostly');
      expect(result.error).toBe('unknown_verdict:mostly');
      expect(result.judgeAttempts?.[0].verdictWarning).toBe(
        'unknown_verdict:mostly',
      );
    });

    it('开关关闭时完全不请求结构化输出', async () => {
      const structuredInvoke = structuredOk({ faithful: true, score: 1 });
      const { service, chainInvoke } = makeService({
        structuredEnv: 'false',
        structuredInvoke,
        repeatsEnv: 1,
        chunks: { d: [chunk('d', 'c')] },
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        sources: source,
      });

      expect(structuredInvoke).not.toHaveBeenCalled();
      expect(chainInvoke).toHaveBeenCalledTimes(1);
      expect(result.faithful).toBe(true);
    });
  });

  describe('judge 用量采集', () => {
    it('三次尝试两成一败：调用数 3，token 只来自成功两次', async () => {
      let attempt = 0;
      const structuredInvoke = jest.fn(async (_input: any, config: any) => {
        attempt += 1;
        const collector = config?.callbacks?.[0];
        if (attempt === 3) {
          // 失败尝试：provider 没有回传用量，输出也解析不了。
          collector?.handleLLMEnd({ generations: [[{ text: 'not json' }]] });
          return { raw: 'not json', parsed: null };
        }
        collector?.handleLLMEnd({
          generations: [
            [
              {
                message: {
                  usage_metadata: {
                    input_tokens: 10,
                    output_tokens: 5,
                    total_tokens: 15,
                  },
                },
              },
            ],
          ],
        });
        return {
          raw: '{"faithful":true,"score":1,"reason":"ok"}',
          parsed: {
            faithful: true,
            score: 1,
            unsupportedClaims: [],
            reason: 'ok',
          },
        };
      });
      const { service } = makeService({
        structuredEnv: 'true',
        structuredInvoke,
        repeatsEnv: 3,
        chunks: { d: [chunk('d', 'c')] },
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        sources: source,
      });

      expect(result.usage).toEqual({
        role: 'judge',
        calls: 3,
        measuredCalls: 2,
        unavailableCalls: 1,
        promptTokens: 20,
        completionTokens: 10,
        totalTokens: 30,
      });
      expect(result.judgeSuccessfulAttempts).toBe(2);
    });

    it('缺预期答案：直接 missing_reference，不调判官也不产生用量', async () => {
      const { service, chainInvoke } = makeService({
        spec: 'v5',
        repeatsEnv: 1,
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        expectedDocIds: ['missing'],
      });

      expect(chainInvoke).not.toHaveBeenCalled();
      expect(result.faithful).toBeNull();
      expect(result.reason).toBe('missing_reference');
      expect(result.errorKind).toBe('not_applicable');
      expect(result.referenceKind).toBe('missing');
      expect(result.sourceCount).toBe(0);
      expect(result.usage).toBeUndefined();
    });

    it('v8 缺 requiredFacts / 空数组：missing_reference，零判官调用', async () => {
      for (const requiredFacts of [undefined, null, []]) {
        const { service, chainInvoke } = makeService({
          spec: 'v8',
          repeatsEnv: 1,
        });
        const result = await service.judge({
          question: 'q',
          answer: 'a',
          expectedAnswer: 'expected',
          requiredFacts: requiredFacts as any,
        });
        expect(chainInvoke).not.toHaveBeenCalled();
        expect(result.faithful).toBeNull();
        expect(result.reason).toBe('missing_reference');
        expect(result.errorKind).toBe('not_applicable');
        expect(result.referenceKind).toBe('missing');
        expect(result.judgeSpecVersion).toBe('v8');
        expect(result.judgePromptVersion).toBe('correctness-v4');
      }
    });

    it('v8 requiredFacts 走 correctness-v4：只按 REQUIRED_FACTS 判，referenceKind=required_facts', async () => {
      const { service, chainInvoke } = makeService({
        spec: 'v8',
        repeatsEnv: 1,
        chunks: {
          golden: [chunk('golden', '黄金正文')],
          cited: [chunk('cited', '引用正文')],
        },
        invoke: jest.fn(async () =>
          JSON.stringify({
            verdict: 'incomplete',
            score: 0.5,
            missingFactIds: ['refund_timing'],
            reason: '漏了到账时效',
          }),
        ),
      });

      const result = await service.judge({
        question: '退款多久到账？',
        answer: '会尽快处理。',
        requiredFacts: [
          {
            factId: 'refund_timing',
            factText: '退款审核通过后 3–5 个工作日到账',
            sourceRefs: [{ docKey: 'refund-policy' }],
          },
        ],
        expectedDocIds: ['golden'],
        citedDocIds: ['cited'],
      });

      expect(chainInvoke).toHaveBeenCalledTimes(1);
      const input = chainInvoke.mock.calls[0][0] as { input: string };
      expect(input.input).toContain('REQUIRED_FACTS:');
      expect(input.input).toContain('refund_timing');
      expect(input.input).not.toContain('EXPECTED_ANSWER:');
      expect(input.input).toContain('REFERENCE_SOURCES:');
      expect(input.input).toContain('CITED_SOURCES:');
      expect(result.judgeSpecVersion).toBe('v8');
      expect(result.judgePromptVersion).toBe('correctness-v4');
      expect(result.referenceKind).toBe('required_facts');
      expect(result.verdict).toBe('incomplete');
      expect(result.faithful).toBeNull();
      expect(result.missingFactIds).toEqual(['refund_timing']);
      expect(result.judgeSuccessfulAttempts).toBe(1);
    });

    it('v8 契约事实 + KB 证据装配：golden 不可用仍 evidence_unavailable，零模型调用', async () => {
      const { service, chainInvoke } = makeService({
        spec: 'v8',
        repeatsEnv: 1,
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        requiredFacts: [
          { factId: 'refund_timing', factText: '3–5 个工作日', sourceRefs: [] },
        ],
        expectedDocIds: ['missing-golden'],
        citedDocIds: ['some-cited'],
      });

      expect(chainInvoke).not.toHaveBeenCalled();
      expect(result.faithful).toBeNull();
      expect(result.errorKind).toBe('evidence_unavailable');
      expect(result.error).toBe('golden_evidence_unavailable');
      expect(result.judgeSpecVersion).toBe('v8');
      expect(result.judgePromptVersion).toBe('correctness-v4');
      expect(result.referenceKind).toBe('required_facts');
      expect(result.evidenceRoles).toEqual({ golden: 0, cited: 0 });
    });

    it('v8 无 golden 请求时只送 cited 精确 chunk，缺失只计数不阻断', async () => {
      const { service, chainInvoke } = makeService({
        spec: 'v8',
        repeatsEnv: 1,
        chunksById: {
          c1: [{ docId: 'refund', chunkId: 'c1', content: '精确 chunk' }],
        },
      });

      const result = await service.judge({
        question: 'q',
        answer: 'a',
        requiredFacts: [
          { factId: 'refund_timing', factText: '3–5 个工作日', sourceRefs: [] },
        ],
        citedChunkIds: ['c1', 'c-missing'],
      });

      expect(chainInvoke).toHaveBeenCalledTimes(1);
      const input = chainInvoke.mock.calls[0][0] as { input: string };
      expect(input.input).toContain('REQUIRED_FACTS:');
      expect(input.input).not.toContain('EXPECTED_ANSWER:');
      expect(input.input).not.toContain('REFERENCE_SOURCES:');
      expect(input.input).toContain('CITED_SOURCES:');
      expect(input.input).toContain('[CITED docId=refund chunkId=c1]');
      expect(result.evidenceRoles).toEqual({ golden: 0, cited: 1 });
      expect(result.missingCitedSources).toBe(1);
      expect(result.referenceKind).toBe('required_facts');
      expect(result.judgePromptVersion).toBe('correctness-v4');
    });

    it('v8 reference_gap 保留 gapFactIds，不算回答错误', async () => {
      const { service } = makeService({
        spec: 'v8',
        repeatsEnv: 1,
        invoke: jest.fn(async () =>
          JSON.stringify({
            verdict: 'reference_gap',
            gapFactIds: ['return_path'],
            reason: 'KB 无出处',
          }),
        ),
      });
      const result = await service.judge({
        question: 'q',
        answer: 'a',
        requiredFacts: [
          { factId: 'return_path', factText: '退货路径', sourceRefs: [] },
        ],
      });
      expect(result.verdict).toBe('reference_gap');
      expect(result.faithful).toBeNull();
      expect(result.gapFactIds).toEqual(['return_path']);
      expect(result.referenceKind).toBe('required_facts');
      expect(result.errorKind).toBeUndefined();
    });
  });

  describe('v9 correctness（契约 v2 事实分级）', () => {
    it('v9 按 must_have/supporting 装配输入并保留 omittedSupportingFactIds', async () => {
      const { service, chainInvoke } = makeService({
        spec: 'v9',
        repeatsEnv: 1,
        invoke: jest.fn(async () =>
          JSON.stringify({
            verdict: 'complete',
            score: 1,
            missingFactIds: [],
            gapFactIds: [],
            omittedSupportingFactIds: ['refund_note'],
            unsupportedClaims: [],
            reason: 'must_have 全部覆盖，supporting 未提仅记诊断',
          }),
        ),
      });

      const result = await service.judge({
        question: '退款多久到账？',
        answer: '3–5 个工作日到账。',
        requiredFacts: [
          {
            factId: 'refund_timing',
            factText: '退款审核通过后 3–5 个工作日到账',
            essentiality: 'must_have',
            sourceRefs: [{ docKey: 'refund-policy' }],
          },
          {
            factId: 'refund_note',
            factText: '节假日顺延',
            essentiality: 'supporting',
            sourceRefs: [{ docKey: 'refund-policy' }],
          },
        ],
      });

      expect(chainInvoke).toHaveBeenCalledTimes(1);
      const input = (chainInvoke.mock.calls[0][0] as { input: string }).input;
      expect(input).toContain('MUST_HAVE:');
      expect(input).toContain('SUPPORTING:');
      expect(input).toContain('[refund_timing] essentiality=must_have');
      expect(input).toContain('[refund_note] essentiality=supporting');
      expect(input.indexOf('MUST_HAVE:')).toBeLessThan(
        input.indexOf('SUPPORTING:'),
      );
      expect(result.judgeSpecVersion).toBe('v9');
      expect(result.judgePromptVersion).toBe(CORRECTNESS_V5_PROMPT_VERSION);
      expect(result.referenceKind).toBe('required_facts');
      expect(result.verdict).toBe('complete');
      expect(result.faithful).toBe(true);
      expect(result.omittedSupportingFactIds).toEqual(['refund_note']);
      expect(result.missingFactIds).toEqual([]);
    });

    it('v9 只有 supporting 或无 essentiality：missing_reference，零调用', async () => {
      for (const requiredFacts of [
        [
          {
            factId: 'refund_note',
            factText: '节假日顺延',
            essentiality: 'supporting',
          },
        ],
        [{ factId: 'refund_timing', factText: '3–5 个工作日' }],
        [{ factId: 'refund_timing', factText: '3–5 个工作日', essentiality: 'required' }],
      ]) {
        const { service, chainInvoke } = makeService({
          spec: 'v9',
          repeatsEnv: 1,
        });
        const result = await service.judge({
          question: 'q',
          answer: 'a',
          requiredFacts: requiredFacts as any,
        });
        expect(chainInvoke).not.toHaveBeenCalled();
        expect(result.reason).toBe('missing_reference');
        expect(result.judgeSpecVersion).toBe('v9');
        expect(result.judgePromptVersion).toBe('correctness-v5');
      }
    });

    it('v9 非法输出降级为 judge_error/output_format，不记回答错误', async () => {
      const { service } = makeService({
        spec: 'v9',
        repeatsEnv: 1,
        invoke: jest.fn(async () => 'not json'),
      });
      const result = await service.judge({
        question: 'q',
        answer: 'a',
        requiredFacts: [
          {
            factId: 'refund_timing',
            factText: '3–5 个工作日',
            essentiality: 'must_have',
          },
        ],
      });
      expect(result.faithful).toBeNull();
      expect(result.reason).toBe('judge_error');
      expect(result.errorKind).toBe('output_format');
      expect(result.judgeSpecVersion).toBe('v9');
      expect(result.judgePromptVersion).toBe('correctness-v5');
    });

    it('显式 v8 在开关开启时仍可按 correctness-v4 回放 legacy 事实', async () => {
      setAiConfigRuntime({
        getEntrySync: () => undefined,
      } as any);
      const { service, chainInvoke } = makeService({
        repeatsEnv: 1,
        invoke: jest.fn(async () =>
          JSON.stringify({
            verdict: 'complete',
            score: 1,
            missingFactIds: [],
            gapFactIds: [],
            reason: 'ok',
          }),
        ),
      });
      const result = await service.judge({
        question: 'q',
        answer: 'a',
        judgeSpecVersion: 'v8',
        requiredFacts: [{ factId: 'refund_timing', factText: '3–5 个工作日' }],
      });
      expect(chainInvoke).toHaveBeenCalledTimes(1);
      expect(result.judgeSpecVersion).toBe('v8');
      expect(result.judgePromptVersion).toBe('correctness-v4');
      const input = (chainInvoke.mock.calls[0][0] as { input: string }).input;
      expect(input).toContain('REQUIRED_FACTS:');
      expect(input).not.toContain('essentiality=');
    });
  });
});
