import {
  BUILTIN_EVALUATORS,
  CORRECTNESS_PROMPT_VERSION,
  CORRECTNESS_SYSTEM_PROMPT,
  CORRECTNESS_V1_PROMPT_VERSION,
  CORRECTNESS_V1_SYSTEM_PROMPT,
  CORRECTNESS_V3_PROMPT_VERSION,
  CORRECTNESS_V3_SYSTEM_PROMPT,
  CORRECTNESS_V4_PROMPT_VERSION,
  CORRECTNESS_V4_SYSTEM_PROMPT,
  CORRECTNESS_V5_PROMPT_VERSION,
  CORRECTNESS_V5_SYSTEM_PROMPT,
  JUDGE_PROMPT_VERSION,
  JUDGE_SYSTEM_PROMPT,
  assertCorrectnessPromptPairing,
  correctnessPromptForSpecVersion,
  hashPrompt,
} from './judge-prompts';
import {
  BUILTIN_JUDGE_INPUT_MAPPING_V8,
  BUILTIN_JUDGE_INPUT_MAPPING_V9,
} from './variable-mapping.definitions';

/**
 * 提示词版本/文本契约：文本变更必须升版本号。
 * 锁死当前版本的 SHA-256；若有意修改文本，先新增版本再更新这里。
 */
describe('judge-prompts 版本与文本契约', () => {
  it('strict-v2 / correctness-v1 文本 hash 保持不变', () => {
    expect(JUDGE_PROMPT_VERSION).toBe('strict-v2');
    expect(hashPrompt(JUDGE_SYSTEM_PROMPT)).toBe(
      '31f54b68d0adef16f0da3b560d191c2109c6506caf9dd7f9590304401230af27',
    );
    expect(CORRECTNESS_V1_PROMPT_VERSION).toBe('correctness-v1');
    expect(hashPrompt(CORRECTNESS_V1_SYSTEM_PROMPT)).toBe(
      'f75fc5d3f44d54895cad338b3731b551479c9ed4ecaf0e3a705d4ff5d928d753',
    );
  });

  it('correctness-v2 文本 hash 与版本号匹配', () => {
    expect(CORRECTNESS_PROMPT_VERSION).toBe('correctness-v2');
    expect(hashPrompt(CORRECTNESS_SYSTEM_PROMPT)).toBe(
      '280d1e74cc781cc018842204738447da55ada2a47f9679cf3e1d548ab44804fd',
    );
    expect(CORRECTNESS_SYSTEM_PROMPT).not.toBe(CORRECTNESS_V1_SYSTEM_PROMPT);
  });

  it('correctness-v2 覆盖五条关键判定规则', () => {
    const prompt = CORRECTNESS_SYSTEM_PROMPT;
    expect(prompt).toMatch(/EXPECTED_ANSWER is the ONLY ground truth/);
    expect(prompt).toMatch(
      /MUST NOT override, relax or rewrite EXPECTED_ANSWER/,
    );
    expect(prompt).toMatch(/follow EXPECTED_ANSWER/i);
    expect(prompt).toMatch(/Contradictions first/i);
    expect(prompt).toMatch(/required to answer the user's question/i);
    expect(prompt).toMatch(/may be\s+omitted without failing/i);
    expect(prompt).toMatch(
      /troubleshooting instruction, usage rule,\s+condition or caveat/i,
    );
    expect(prompt).toMatch(/Required-fact test/i);
    expect(prompt).toMatch(
      /Do NOT call such a troubleshooting clause minor or optional/i,
    );
    expect(prompt).toMatch(/Self-consistency/i);
    expect(prompt).toMatch(/never return faithful=true if your reason says/i);
    expect(prompt).toMatch(/REFERENCE_SOURCES or CITED_SOURCES supports it/i);
    expect(prompt).toMatch(/supported by NO[\s\S]*evidence/i);
    expect(prompt).toMatch(/Use no outside knowledge/i);
  });

  it('correctness-v4 文本 hash 锁定，且按 incorrect→reference_gap→incomplete→complete 判定', () => {
    expect(CORRECTNESS_V4_PROMPT_VERSION).toBe('correctness-v4');
    expect(hashPrompt(CORRECTNESS_V4_SYSTEM_PROMPT)).toBe(
      'f054bc5fa7c0db11e06fe12fffcbf9dcc9356c8bb136ba759f6a163584b34522',
    );
    const prompt = CORRECTNESS_V4_SYSTEM_PROMPT;
    expect(prompt).toMatch(/Completeness is judged ONLY by the registered REQUIRED_FACTS/i);
    expect(prompt).toMatch(/NEVER add facts from[\s\S]*REQUIRED_FACTS/i);
    expect(prompt).toMatch(/Extra related facts[\s\S]*are NOT missing/i);
    expect(prompt).toMatch(/MUST NOT make\s+the verdict incomplete/i);
    expect(prompt).toMatch(/missingFactIds and gapFactIds MUST contain exact factIds/i);
    expect(prompt).toMatch(/put every such factId in gapFactIds/i);
    expect(prompt).toMatch(/Put every omitted factId in missingFactIds/i);
    const iIncorrect = prompt.indexOf('1. incorrect');
    const iGap = prompt.indexOf('2. reference_gap');
    const iIncomplete = prompt.indexOf('3. incomplete');
    const iComplete = prompt.indexOf('4. complete');
    expect(iIncorrect).toBeGreaterThanOrEqual(0);
    expect(iIncorrect).toBeLessThan(iGap);
    expect(iGap).toBeLessThan(iIncomplete);
    expect(iIncomplete).toBeLessThan(iComplete);
    expect(prompt).not.toContain('EXPECTED_ANSWER');
  });

  it('correctness-v5 文本 hash 锁定，覆盖 must_have/supporting 分级与四类判决', () => {
    expect(CORRECTNESS_V5_PROMPT_VERSION).toBe('correctness-v5');
    expect(hashPrompt(CORRECTNESS_V5_SYSTEM_PROMPT)).toBe(
      'dcc33e3201a9bc60f1cae2de418af8fe545649abeb6b16f1b42a8d335f209add',
    );
    const prompt = CORRECTNESS_V5_SYSTEM_PROMPT;
    expect(prompt).toMatch(/Completeness is judged ONLY by the MUST_HAVE facts/i);
    expect(prompt).toMatch(/SUPPORTING facts\s+are diagnostics only/i);
    expect(prompt).toMatch(/SUPPORTING facts MUST NOT\s+cause incomplete, reference_gap/i);
    expect(prompt).toMatch(/SUPPORTING fact that lacks knowledge-base support MUST NOT trigger\s+reference_gap/i);
    expect(prompt).toMatch(/omittedSupportingFactIds MUST contain only SUPPORTING factIds/i);
    expect(prompt).toMatch(/missingFactIds and gapFactIds MUST contain only MUST_HAVE/i);
    expect(prompt).toMatch(/List any uncovered SUPPORTING factIds\s+in omittedSupportingFactIds/i);
    expect(prompt).toMatch(/omittedSupportingFactIds may be non-empty/i);
    expect(prompt).toContain('"omittedSupportingFactIds":["..."]');
    const iIncorrect = prompt.indexOf('1. incorrect');
    const iGap = prompt.indexOf('2. reference_gap');
    const iIncomplete = prompt.indexOf('3. incomplete');
    const iComplete = prompt.indexOf('4. complete');
    expect(iIncorrect).toBeGreaterThanOrEqual(0);
    expect(iIncorrect).toBeLessThan(iGap);
    expect(iGap).toBeLessThan(iIncomplete);
    expect(iIncomplete).toBeLessThan(iComplete);
    expect(prompt).not.toContain('EXPECTED_ANSWER');
  });

  it('输入口径与提示词版本配对：v8→v4、v7→v3、v6→v2、v5→v1，错配显式失败', () => {
    expect(correctnessPromptForSpecVersion('v9')).toEqual({
      version: CORRECTNESS_V5_PROMPT_VERSION,
      prompt: CORRECTNESS_V5_SYSTEM_PROMPT,
      promptKind: 'correctness-v5',
    });
    expect(correctnessPromptForSpecVersion('v8')).toEqual({
      version: CORRECTNESS_V4_PROMPT_VERSION,
      prompt: CORRECTNESS_V4_SYSTEM_PROMPT,
      promptKind: 'correctness-v4',
    });
    expect(correctnessPromptForSpecVersion('v7')).toEqual({
      version: CORRECTNESS_V3_PROMPT_VERSION,
      prompt: CORRECTNESS_V3_SYSTEM_PROMPT,
      promptKind: 'correctness-v3',
    });
    expect(correctnessPromptForSpecVersion('v6')).toEqual({
      version: CORRECTNESS_PROMPT_VERSION,
      prompt: CORRECTNESS_SYSTEM_PROMPT,
      promptKind: 'correctness-v2',
    });
    expect(correctnessPromptForSpecVersion('v5')).toEqual({
      version: CORRECTNESS_V1_PROMPT_VERSION,
      prompt: CORRECTNESS_V1_SYSTEM_PROMPT,
      promptKind: 'correctness-v1',
    });
    expect(() =>
      assertCorrectnessPromptPairing('v9', 'correctness-v5'),
    ).not.toThrow();
    expect(() =>
      assertCorrectnessPromptPairing('v9', 'correctness-v4'),
    ).toThrow(/v9.*correctness-v5.*correctness-v4/);
    expect(() =>
      assertCorrectnessPromptPairing('v8', 'correctness-v5'),
    ).toThrow(/v8.*correctness-v4.*correctness-v5/);
    expect(() =>
      assertCorrectnessPromptPairing('v8', 'correctness-v4'),
    ).not.toThrow();
    expect(() =>
      assertCorrectnessPromptPairing('v8', 'correctness-v3'),
    ).toThrow(/v8.*correctness-v4.*correctness-v3/);
    expect(() =>
      assertCorrectnessPromptPairing('v7', 'correctness-v4'),
    ).toThrow(/v7.*correctness-v3.*correctness-v4/);
    expect(() =>
      assertCorrectnessPromptPairing('v4', 'correctness-v1'),
    ).toThrow(/没有配对/);
  });

  it('内置 evaluator：正确性保留 v1–v3 并新增 v4，输出定义与模型一致', () => {
    const v1 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 1,
    );
    const v2 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 2,
    );
    const v3 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 3,
    );
    const v4 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 4,
    );
    const v5 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 5,
    );
    expect(v1?.promptTemplate).toBe(CORRECTNESS_V1_SYSTEM_PROMPT);
    expect(v1?.promptHash).toBe(hashPrompt(CORRECTNESS_V1_SYSTEM_PROMPT));
    expect(v2?.promptTemplate).toBe(CORRECTNESS_SYSTEM_PROMPT);
    expect(v2?.promptHash).toBe(hashPrompt(CORRECTNESS_SYSTEM_PROMPT));
    expect(v3?.promptTemplate).toBe(CORRECTNESS_V3_SYSTEM_PROMPT);
    expect(v3?.promptHash).toBe(hashPrompt(CORRECTNESS_V3_SYSTEM_PROMPT));
    expect(v4?.promptTemplate).toBe(CORRECTNESS_V4_SYSTEM_PROMPT);
    expect(v4?.promptHash).toBe(hashPrompt(CORRECTNESS_V4_SYSTEM_PROMPT));
    expect(v4?.variableMapping).toEqual(BUILTIN_JUDGE_INPUT_MAPPING_V8);
    expect(v5?.promptTemplate).toBe(CORRECTNESS_V5_SYSTEM_PROMPT);
    expect(v5?.promptHash).toBe(hashPrompt(CORRECTNESS_V5_SYSTEM_PROMPT));
    expect(v5?.variableMapping).toEqual(BUILTIN_JUDGE_INPUT_MAPPING_V9);
    expect(v5?.outputDefinition.fields.map((f) => f.name)).toEqual([
      'verdict',
      'score',
      'missingFactIds',
      'gapFactIds',
      'omittedSupportingFactIds',
      'missingFacts',
      'gapFacts',
      'unsupportedClaims',
      'reason',
    ]);
    expect(v5?.model).toBe(v1?.model);
    expect(v5?.vendor).toBe(v1?.vendor);
    expect(v5?.modelParams).toEqual(v1?.modelParams);
    expect(v4?.outputDefinition.fields.map((f) => f.name)).toEqual([
      'verdict',
      'score',
      'missingFactIds',
      'gapFactIds',
      'missingFacts',
      'gapFacts',
      'unsupportedClaims',
      'reason',
    ]);
    expect(v2?.outputDefinition).toEqual(v1?.outputDefinition);
    expect(v4?.model).toBe(v1?.model);
    expect(v4?.vendor).toBe(v1?.vendor);
    expect(v4?.modelParams).toEqual(v1?.modelParams);
  });
});
