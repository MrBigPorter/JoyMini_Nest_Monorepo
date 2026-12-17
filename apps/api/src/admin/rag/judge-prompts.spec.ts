import {
  BUILTIN_EVALUATORS,
  CORRECTNESS_PROMPT_VERSION,
  CORRECTNESS_SYSTEM_PROMPT,
  CORRECTNESS_V1_PROMPT_VERSION,
  CORRECTNESS_V1_SYSTEM_PROMPT,
  CORRECTNESS_V3_PROMPT_VERSION,
  CORRECTNESS_V3_SYSTEM_PROMPT,
  JUDGE_PROMPT_VERSION,
  JUDGE_SYSTEM_PROMPT,
  correctnessPromptForSpecVersion,
  hashPrompt,
} from './judge-prompts';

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

  it('输入口径与提示词版本配对：v7→v3、v6→v2、v5→v1', () => {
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
  });

  it('内置 evaluator：正确性保留 v1 并新增 v2，输出定义与模型一致', () => {
    const v1 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 1,
    );
    const v2 = BUILTIN_EVALUATORS.find(
      (e) => e.key === 'rag-answer-correctness' && e.version === 2,
    );
    expect(v1?.promptTemplate).toBe(CORRECTNESS_V1_SYSTEM_PROMPT);
    expect(v1?.promptHash).toBe(hashPrompt(CORRECTNESS_V1_SYSTEM_PROMPT));
    expect(v2?.promptTemplate).toBe(CORRECTNESS_SYSTEM_PROMPT);
    expect(v2?.promptHash).toBe(hashPrompt(CORRECTNESS_SYSTEM_PROMPT));
    expect(v2?.outputDefinition).toEqual(v1?.outputDefinition);
    expect(v2?.model).toBe(v1?.model);
    expect(v2?.vendor).toBe(v1?.vendor);
    expect(v2?.modelParams).toEqual(v1?.modelParams);
  });
});
