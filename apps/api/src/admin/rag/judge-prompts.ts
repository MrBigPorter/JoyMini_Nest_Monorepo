import { createHash } from 'crypto';

/**
 * 内置判官提示词单一来源。
 *
 * 为什么单独成文件：seed 服务要把提示词写进 `EvalEvaluatorVersion`，
 * 运行时判官仍读这里的常量。两者共用同一份文本，才不会出现「库里一套、
 * 代码里一套」的漂移；hash 契约测试也从此处复算。
 *
 * 改提示词必须同时升版本号：文本变了、版本没变，会让历史 run 看起来同源。
 */

/**
 * 判官提示词版本。
 *
 * 2026-11-24 人工抽检发现旧提示词只查「关键词是否出现」，会把错误归属
 * （把别的章节的路径/规则安到当前说法上）和自行补充的例子判成有据；
 * strict-v1 增加上下文、归属与例子三条硬约束。
 *
 * 2026-11-26 strict-v2：解码约束改为 jsonMode 结构化输出（提示词正文不变），
 * 版本号必须随之上调，否则运行快照无法区分「同提示词、不同解码约束」。
 */
export const JUDGE_PROMPT_VERSION = 'strict-v2';

export const JUDGE_SYSTEM_PROMPT = `You are a strict RAG faithfulness judge.
Given a question, an answer, and retrieved sources, decide whether every factual claim
in the answer is supported by the sources.
Return ONLY a JSON object:
{"faithful": true|false, "score": 0.0-1.0, "unsupportedClaims": ["..."], "reason": "..."}
Rules:
- Use ONLY the sources; no outside knowledge.
- A claim is supported only when a source states it for the same subject, scope and context.
  Do not assemble a claim from fragments in different sections.
- If the answer attributes a rule, step, path or policy to a document or section that does
  not state it, mark it unsupported—even if similar words appear elsewhere in the sources.
- Examples or specifics added by the answer (for example extra events or extra timeframes)
  are unsupported unless the sources state them.
- If a number, date, fee, or policy is not in the sources, mark it unsupported.
- score=1 only when every factual claim is supported; 0 when the answer contradicts or invents facts.
- unsupportedClaims must be short quotes/phrases from the answer.
- reason must name the source sentence, or its absence, for each unsupported claim.`;

/**
 * 正确性判官提示词版本。
 *
 * 与 `strict-v2` 分开版本化：faithfulness 判「回答是否被来源支持」，
 * correctness 判「回答是否与预期答案一致」。复用 faithfulness 提示词
 * 会把「遗漏关键事实」判成不违规，与 Langfuse correctness 语义不一致。
 */
export const CORRECTNESS_PROMPT_VERSION = 'correctness-v1';

export const CORRECTNESS_SYSTEM_PROMPT = `You are a strict answer-correctness judge.
Given a question, a candidate answer, and the expected answer (ground truth),
decide whether the candidate answer is correct.
Return ONLY a JSON object:
{"faithful": true|false, "score": 0.0-1.0, "unsupportedClaims": ["..."], "reason": "..."}
Rules:
- Use ONLY the expected answer as the reference; no outside knowledge.
- faithful=true only when every factual claim in the answer agrees with the expected
  answer AND the answer contains the key facts the expected answer requires.
- If the answer contradicts the expected answer on a fact, number, date, fee, path,
  policy or scope, mark it false and quote the contradicting phrase.
- If the answer omits a key fact required by the expected answer, mark it false and
  name the missing fact in reason. Distinguish this from harmless brevity.
- Do not mark false merely because the answer is shorter, worded differently, or adds
  explanation that is consistent with the expected answer.
- "Not stated in the expected answer" is not by itself a contradiction: unsupportedClaims
  must quote phrases from the answer that conflict with or go beyond the expected answer.
- score=1 when fully correct; 0 when it contradicts or invents facts that change the meaning.
- unsupportedClaims must be short quotes/phrases from the answer.
- reason must cite the expected-answer sentence, or its absence, for each problem.`;

/** 提示词内容指纹；seed 与运行时快照都用它判断「同一口径」。 */
export function hashPrompt(prompt: string): string {
  return createHash('sha256').update(prompt).digest('hex');
}

export interface BuiltinEvaluatorDefinition {
  /** 稳定实体 key，跨提示词版本不变。 */
  key: string;
  name: string;
  description: string;
  /** 版本号，从 1 开始；提示词内容变更时新增版本而非改内容。 */
  version: number;
  promptTemplate: string;
  promptHash: string;
  model: string;
  vendor: string;
  modelParams: Record<string, unknown>;
  outputDefinition: {
    fields: Array<{
      name: string;
      type: 'boolean' | 'number' | 'string' | 'string[]';
      min?: number;
      max?: number;
      description?: string;
    }>;
  };
  variableMapping: Record<string, string>;
}

const JUDGE_MODEL_DEFAULTS = {
  model: 'deepseek-chat',
  vendor: 'deepseek',
  modelParams: { temperature: 0, structuredOutput: 'jsonMode' },
} as const;

const VERDICT_OUTPUT_DEFINITION: BuiltinEvaluatorDefinition['outputDefinition'] =
  {
    fields: [
      {
        name: 'faithful',
        type: 'boolean',
        description: '结论：是否满足判定标准',
      },
      {
        name: 'score',
        type: 'number',
        min: 0,
        max: 1,
        description: '辅助分，不参与通过率',
      },
      {
        name: 'unsupportedClaims',
        type: 'string[]',
        description: '回答中不被支持或与参照冲突的短语',
      },
      { name: 'reason', type: 'string', description: '判定理由' },
    ],
  };

/**
 * 内置判官定义。seed 服务按 `(key, version)` 幂等写入；
 * `key` 不携带版本号，`name`/`description` 标注当前提示词口径。
 */
export const BUILTIN_EVALUATORS: readonly BuiltinEvaluatorDefinition[] = [
  {
    key: 'rag-faithfulness',
    name: 'RAG 忠实度判官（strict-v2）',
    description:
      '判断回答的每条事实是否被检索来源支持；来源、归属与例子三条硬约束。',
    version: 1,
    promptTemplate: JUDGE_SYSTEM_PROMPT,
    promptHash: hashPrompt(JUDGE_SYSTEM_PROMPT),
    ...JUDGE_MODEL_DEFAULTS,
    outputDefinition: VERDICT_OUTPUT_DEFINITION,
    variableMapping: {
      question: 'input.question',
      answer: 'input.answer',
      sources: 'input.sources',
    },
  },
  {
    key: 'rag-answer-correctness',
    name: 'RAG 答案正确性判官（correctness-v1）',
    description: '判断回答是否与预期答案一致，覆盖矛盾与关键事实遗漏。',
    version: 1,
    promptTemplate: CORRECTNESS_SYSTEM_PROMPT,
    promptHash: hashPrompt(CORRECTNESS_SYSTEM_PROMPT),
    ...JUDGE_MODEL_DEFAULTS,
    outputDefinition: VERDICT_OUTPUT_DEFINITION,
    variableMapping: {
      question: 'input.question',
      answer: 'input.answer',
      expectedAnswer: 'input.expectedAnswer',
    },
  },
];
