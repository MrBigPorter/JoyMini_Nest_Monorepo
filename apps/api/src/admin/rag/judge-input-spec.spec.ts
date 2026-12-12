import {
  buildJudgeInput,
  buildJudgeInputFromMapping,
  chunkRelevance,
  classifyJudgeError,
  JudgeMappingError,
  JUDGE_INPUT_SPEC_VERSION,
  JUDGE_MAX_SOURCE_CHARS,
  JUDGE_MAX_TOTAL_SOURCE_CHARS,
  redactForJudge,
  resolveJudgeChunkIds,
  resolveJudgeDocIds,
  resolveJudgeSpecVersion,
  selectJudgeSources,
} from './judge-input-spec';
import { BUILTIN_JUDGE_INPUT_MAPPING } from './variable-mapping.definitions';

describe('judge-input-spec', () => {
  it('版本号：默认 v5，非法值回落 v5，显式 v1–v4 保留', () => {
    expect(JUDGE_INPUT_SPEC_VERSION).toBe('v5');
    expect(resolveJudgeSpecVersion(undefined)).toBe('v5');
    expect(resolveJudgeSpecVersion('garbage')).toBe('v5');
    expect(resolveJudgeSpecVersion('v1')).toBe('v1');
    expect(resolveJudgeSpecVersion('v2')).toBe('v2');
    expect(resolveJudgeSpecVersion('v3')).toBe('v3');
    expect(resolveJudgeSpecVersion('v4')).toBe('v4');
    expect(resolveJudgeSpecVersion('v5')).toBe('v5');
  });

  it('resolveJudgeChunkIds：去重、忽略空值、按上限截断', () => {
    expect(
      resolveJudgeChunkIds(['c1', 'c1', '', 'c2', null as never]),
    ).toEqual(['c1', 'c2']);
    expect(resolveJudgeChunkIds(['c1', 'c2', 'c3'], 2)).toEqual(['c1', 'c2']);
  });

  it('answer 与 sources 用同一脱敏：同一邮箱两处形态一致', () => {
    const email = 'customer.porter@example.com';
    const judgeInput = buildJudgeInput({
      question: '怎么改邮箱？',
      answer: `已为 ${email} 提交修改`,
      sources: [
        {
          title: 'Profile',
          docId: 'profile',
          content: `修改邮箱需验证 ${email}`,
        },
      ],
    });

    const masked = redactForJudge(email);
    expect(masked).not.toBe(email);
    expect(judgeInput.input).toContain(masked);
    expect(judgeInput.input).not.toContain(email);
    // 两处出现的是同一个形态
    expect(judgeInput.input.split(masked).length - 1).toBe(2);
  });

  it('v1 保留旧行为：不脱敏', () => {
    const email = 'customer.porter@example.com';
    const judgeInput = buildJudgeInput({
      question: 'q',
      answer: email,
      sources: [{ docId: 'd', content: email }],
      specVersion: 'v1',
    });
    expect(judgeInput.input).toContain(email);
    expect(judgeInput.specVersion).toBe('v1');
  });

  it('截断：单来源 2000、合计 8000，超出的来源被丢弃', () => {
    const sources = Array.from({ length: 6 }, (_, i) => ({
      docId: `doc-${i}`,
      title: `Doc ${i}`,
      content: 'x'.repeat(3000),
    }));
    const { input } = buildJudgeInput({ question: 'q', answer: 'a', sources });

    expect(input.match(/x{2000}/g)).toHaveLength(4);
    expect(input).not.toContain('x'.repeat(2001));
    expect(input.match(/x/g)!.length).toBe(JUDGE_MAX_TOTAL_SOURCE_CHARS);
    expect(JUDGE_MAX_SOURCE_CHARS).toBe(2000);
  });

  it('截断标记：记录被截短来源、被丢弃来源与被截断的回答', () => {
    const sources = Array.from({ length: 6 }, (_, i) => ({
      docId: `doc-${i}`,
      title: `Doc ${i}`,
      content: 'x'.repeat(3000),
    }));
    const { truncation } = buildJudgeInput({
      question: 'q',
      answer: 'a'.repeat(5000),
      sources,
    });

    // 单条 2000 × 4 条填满 8000；剩下 2 条整条丢弃
    expect(truncation.truncatedSources).toBe(4);
    expect(truncation.droppedSources).toBe(2);
    expect(truncation.answerTruncated).toBe(true);
  });

  it('截断标记：预算内的小输入不做任何标记', () => {
    const { truncation } = buildJudgeInput({
      question: 'q',
      answer: 'a',
      sources: [{ docId: 'd', content: 'c' }],
    });

    expect(truncation).toEqual({
      truncatedSources: 0,
      droppedSources: 0,
      answerTruncated: false,
    });
  });

  it('v5：有预期答案时只送问题、回答、预期答案，不拼任何文档', () => {
    const judgeInput = buildJudgeInput({
      question: '退款多久到账？',
      answer: '一般 3–5 个工作日。',
      expectedAnswer: '退款审核通过后 3–5 个工作日到账。',
      sources: [{ docId: 'refund', title: 'Refund', content: '文档正文不应出现' }],
    });

    expect(judgeInput.specVersion).toBe('v5');
    expect(judgeInput.input).toContain('QUESTION:\n退款多久到账？');
    expect(judgeInput.input).toContain('ANSWER:\n一般 3–5 个工作日。');
    expect(judgeInput.input).toContain(
      'EXPECTED_ANSWER:\n退款审核通过后 3–5 个工作日到账。',
    );
    expect(judgeInput.input).not.toContain('SOURCES:');
    expect(judgeInput.input).not.toContain('文档正文不应出现');
    expect(judgeInput.sourceCount).toBe(0);
    expect(judgeInput.sourceDocIds).toEqual([]);
    expect(judgeInput.truncation).toEqual({
      truncatedSources: 0,
      droppedSources: 0,
      answerTruncated: false,
      expectedAnswerTruncated: false,
    });
  });

  it('v5：预期答案超预算时截断并留标记', () => {
    const { input, truncation } = buildJudgeInput({
      question: 'q',
      answer: 'a',
      expectedAnswer: 'x'.repeat(4001),
    });

    expect(input).not.toContain('x'.repeat(4001));
    expect(input).toContain('x'.repeat(4000));
    expect(truncation.expectedAnswerTruncated).toBe(true);
  });

  it('v4 显式口径忽略 expectedAnswer：仍按文档正文判', () => {
    const judgeInput = buildJudgeInput({
      question: 'q',
      answer: 'a',
      expectedAnswer: '预期答案',
      sources: [{ docId: 'd', content: '文档正文' }],
      specVersion: 'v4',
    });

    expect(judgeInput.specVersion).toBe('v4');
    expect(judgeInput.input).toContain('SOURCES:');
    expect(judgeInput.input).not.toContain('EXPECTED_ANSWER:');
    expect(judgeInput.sourceCount).toBe(1);
  });

  it('v5 没有预期答案时保持来源口径（向后兼容）', () => {
    const judgeInput = buildJudgeInput({
      question: 'q',
      answer: 'a',
      expectedAnswer: '   ',
      sources: [{ docId: 'd', content: '文档正文' }],
    });

    expect(judgeInput.input).toContain('SOURCES:');
    expect(judgeInput.input).not.toContain('EXPECTED_ANSWER:');
    expect(judgeInput.sourceCount).toBe(1);
  });

  it('按相关度挑选：问题命中的 chunk 排在前面，同分保持原始顺序', () => {
    const selected = selectJudgeSources(
      [
        { docId: 'a', content: 'unrelated text' },
        { docId: 'a', content: 'refund policy details' },
        { docId: 'b', content: 'refund timing' },
      ],
      { question: 'refund policy', answer: '' },
    );
    // 第一轮每组保一条覆盖；第二轮再补齐组内其余来源
    expect(selected.map((item) => item.docId)).toEqual(['a', 'b', 'a']);
    expect(selected[0].content).toBe('refund policy details');
    expect(chunkRelevance('refund policy', '', 'refund policy details')).toBe(
      4,
    );
  });

  it('hash 覆盖送审文本：同输入稳定，内容变则变', () => {
    const first = buildJudgeInput({
      question: 'q',
      answer: 'a',
      sources: [{ docId: 'd', content: 'c' }],
    });
    const second = buildJudgeInput({
      question: 'q',
      answer: 'a',
      sources: [{ docId: 'd', content: 'c' }],
    });
    const changed = buildJudgeInput({
      question: 'q',
      answer: 'a',
      sources: [{ docId: 'd', content: 'different' }],
    });

    expect(first.judgeInputHash).toMatch(/^[a-f0-9]{64}$/);
    expect(second.judgeInputHash).toBe(first.judgeInputHash);
    expect(changed.judgeInputHash).not.toBe(first.judgeInputHash);
  });

  it('docId 解析：expected 优先、去重、按上限截断', () => {
    expect(
      resolveJudgeDocIds(['golden', 'shared'], ['shared', 'cited'], 10),
    ).toEqual(['golden', 'shared', 'cited']);
    expect(resolveJudgeDocIds(['a', 'b', 'c'], [], 2)).toEqual(['a', 'b']);
    expect(resolveJudgeDocIds(undefined, undefined)).toEqual([]);
  });

  it('判官错误六类归档', () => {
    expect(classifyJudgeError('429 Too Many Requests')).toBe('rate_limit');
    expect(classifyJudgeError(new Error('judge timed out after 30s'))).toBe(
      'timeout',
    );
    expect(classifyJudgeError({ response: { status: 401 } })).toBe('auth');
    expect(classifyJudgeError('blocked by content policy')).toBe('policy');
    expect(
      classifyJudgeError(new Error('connect ECONNREFUSED 127.0.0.1:443')),
    ).toBe('network');
    expect(classifyJudgeError({ response: { status: 503 } })).toBe('network');
    expect(classifyJudgeError('unparseable output')).toBe('output_format');
  });
});

describe('judge-input-spec 变量映射', () => {
  it('内置 v5 映射与 buildJudgeInput 的 judgeInputHash 195/195 一致', () => {
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    const goldenDir = path.resolve(
      __dirname,
      '../../../../../tools/eval/rag',
    );
    const rows = [
      ...readFileSync(path.join(goldenDir, 'golden.jsonl'), 'utf8').split('\n'),
      ...readFileSync(
        path.join(goldenDir, 'golden.realistic.jsonl'),
        'utf8',
      ).split('\n'),
    ]
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, any>);

    expect(rows).toHaveLength(195);

    let matched = 0;
    const mismatched: string[] = [];
    for (const row of rows) {
      const question = String(row.query ?? '');
      const expectedAnswer = String(row.expectedAnswer ?? '');
      const answer = `answer-${row.id}`;

      const legacy = buildJudgeInput({
        question,
        answer,
        expectedAnswer,
        specVersion: 'v5',
      });
      const mapped = buildJudgeInputFromMapping(
        BUILTIN_JUDGE_INPUT_MAPPING,
        {
          case: { question, expectedAnswer },
          result: { answer },
        },
      );
      if (mapped.judgeInputHash === legacy.judgeInputHash) matched += 1;
      else mismatched.push(String(row.id));
    }

    expect(mismatched).toEqual([]);
    expect(matched).toBe(195);
  });

  it('必填变量缺失时显式失败并指出变量名', () => {
    const mapping = {
      variables: [
        {
          templateVariable: 'QUESTION',
          source: 'case',
          column: 'question',
          required: true,
        },
      ],
    };

    expect(() =>
      buildJudgeInputFromMapping(mapping, {
        case: {},
        result: { answer: 'x' },
      }),
    ).toThrow(/QUESTION/);
    expect(() =>
      buildJudgeInputFromMapping(mapping, {
        case: {},
        result: { answer: 'x' },
      }),
    ).toThrow(JudgeMappingError);
  });

  it('可选变量缺失不失败，jsonSelector 从 JSON 字段取值', () => {
    const mapping = {
      variables: [
        {
          templateVariable: 'QUESTION',
          source: 'case',
          column: 'question',
          required: true,
        },
        {
          templateVariable: 'ANSWER',
          source: 'result',
          column: 'payload',
          jsonSelector: 'data.answer',
          required: false,
        },
      ],
    };

    const judgeInput = buildJudgeInputFromMapping(mapping, {
      case: { question: '怎么退货？' },
      result: { payload: JSON.stringify({ data: { answer: '7 天无理由' } }) },
    });

    expect(judgeInput.input).toContain('QUESTION:\n怎么退货？');
    expect(judgeInput.input).toContain('ANSWER:\n7 天无理由');
  });

  it('改映射只影响新输入，旧 hash 不变', () => {
    const question = '多久发货？';
    const answer = '2-4 天';
    const expectedAnswer = '2~4 个工作日';

    const before = buildJudgeInput({
      question,
      answer,
      expectedAnswer,
    });
    const changed = buildJudgeInputFromMapping(
      {
        variables: [
          {
            templateVariable: 'QUESTION',
            source: 'case',
            column: 'question',
            required: true,
          },
          {
            templateVariable: 'ANSWER',
            source: 'result',
            column: 'answer',
            required: true,
          },
        ],
      },
      { case: { question }, result: { answer } },
    );

    expect(changed.judgeInputHash).not.toBe(before.judgeInputHash);
    expect(before.judgeInputHash).toBe(
      buildJudgeInput({ question, answer, expectedAnswer }).judgeInputHash,
    );
  });
});
