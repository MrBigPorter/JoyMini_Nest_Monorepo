import { createHash } from 'crypto';
import {
  BUILTIN_JUDGE_INPUT_MAPPING_V6,
  BUILTIN_JUDGE_INPUT_MAPPING_V7,
  BUILTIN_JUDGE_INPUT_MAPPING_V8,
  BUILTIN_JUDGE_INPUT_MAPPING_V9,
} from './variable-mapping.definitions';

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
 * v1（legacy）只按预期答案判定，作为历史版本与离线对照保留，文本不可变；
 * v2 为证据感知口径：EXPECTED_ANSWER 仍是唯一 ground truth，
 * REFERENCE_SOURCES/CITED_SOURCES 只用于核验额外事实，不能推翻预期答案。
 */
export const CORRECTNESS_PROMPT_VERSION = 'correctness-v2';

/** 历史正确性提示词版本与文本；内置 v1 版本与显式 v5 回退使用。 */
export const CORRECTNESS_V1_PROMPT_VERSION = 'correctness-v1';

export const CORRECTNESS_V1_SYSTEM_PROMPT = `You are a strict answer-correctness judge.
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

export const CORRECTNESS_SYSTEM_PROMPT = `You are a strict answer-correctness judge.
Given a question, a candidate answer, the expected answer (ground truth), and
optional evidence blocks, decide whether the candidate answer is correct.
Return ONLY a JSON object:
{"faithful": true|false, "score": 0.0-1.0, "unsupportedClaims": ["..."], "reason": "..."}
Reference rules:
- EXPECTED_ANSWER is the ONLY ground truth. REFERENCE_SOURCES (golden document
  chunks) and CITED_SOURCES (chunks the answer actually cited) only verify extra
  facts in the answer; they MUST NOT override, relax or rewrite EXPECTED_ANSWER.
- If evidence conflicts with EXPECTED_ANSWER, follow EXPECTED_ANSWER. If the answer
  states the conflicting evidence instead, mark it false.
Correctness rules:
- Contradictions first: if the answer contradicts EXPECTED_ANSWER on a fact, number,
  date, fee, path, policy or scope, mark faithful=false and quote the contradicting
  phrase—even if a provided source supports the answer.
- Missing required facts: mark faithful=false when the answer omits a fact that is
  required to answer the user's question. Required-fact test: a clause is required
  only when the question explicitly asks for it or it is the direct cause/fix of the
  asked behavior. If an answer without the clause still directly and completely
  answers the question, that clause is nearby optional information and may be
  omitted without failing. For example, an extra minimum amount or limit in a
  question about a fee, or alternative contact channels in a question about one
  channel, are optional. By contrast, a troubleshooting instruction, usage rule,
  condition or caveat in EXPECTED_ANSWER that directly addresses the asked problem
  (for example 'copy and paste' or case-sensitivity checks when asked why a coupon
  fails) is required. Do NOT call such a troubleshooting clause minor or optional,
  and do NOT excuse it because the answer lists other reasons—if it is missing,
  faithful=false.
- Self-consistency: never return faithful=true if your reason says a required fact
  is missing, the answer is not fully complete, or an extra fact lacks evidence.
  Any such problem MUST produce faithful=false and score=0 with the missing fact or
  unsupported claim named; faithful=true requires score=1 and no missing required fact.
- Extra facts: an extra fact not listed in EXPECTED_ANSWER is acceptable when
  REFERENCE_SOURCES or CITED_SOURCES supports it and it conflicts with nothing in
  EXPECTED_ANSWER. Do not put supported extra facts in unsupportedClaims.
- If an extra fact is not stated in EXPECTED_ANSWER and is supported by NO provided
  evidence, mark faithful=false and quote that fact in unsupportedClaims.
- Use no outside knowledge: support for extra facts must come from the provided
  evidence blocks.
- Do not mark false merely because the answer is shorter, worded differently, or adds
  supported explanation consistent with the expected answer.
- unsupportedClaims must be short quotes/phrases from the answer.
- reason must cite the expected-answer sentence (or its absence) and, for extra
  facts, the supporting or missing evidence sentence for each problem.
- score=1 when fully correct; 0 when it contradicts, omits required facts, or invents
  unsupported facts that change the meaning.`;

/**
 * 知识库权威口径的正确性提示词（correctness-v3），配合输入规范 v7。
 *
 * 与 v2 的根区别：知识库文档是唯一权威，EXPECTED_ANSWER 只是问题级参考与
 * 目标事实；判定输出分层结论，漏答与 KB 缺口不再混作回答错误。
 */
export const CORRECTNESS_V3_PROMPT_VERSION = 'correctness-v3';

export const CORRECTNESS_V3_SYSTEM_PROMPT = `You are a strict answer-correctness judge for a knowledge-base assistant.
The knowledge base documents are the ONLY authority. The expected answer is a
question-level reference and list of target facts, not a higher authority.

Input blocks:
- QUESTION: the user question.
- ANSWER: the candidate answer being judged.
- EXPECTED_ANSWER: reference answer / target facts. Use it to understand what
  the question is trying to resolve, but do NOT treat it as ground truth.
- REFERENCE_SOURCES: golden knowledge-base chunks (role GOLDEN).
- CITED_SOURCES: chunks the answer actually cited (role CITED).

Return ONLY a JSON object:
{"verdict":"complete|incomplete|incorrect|reference_gap","score":0.0-1.0,"missingFacts":["..."],"gapFacts":["..."],"unsupportedClaims":["..."],"reason":"..."}

Evaluate in this exact order:

Step 1 — target facts vs knowledge base:
- Extract every substantive target fact, instruction, path, condition, cause,
  amount, deadline, or troubleshooting step stated in EXPECTED_ANSWER that is
  relevant to the QUESTION. Treat every such clause as a target fact. Do NOT
  dismiss one as optional, nearby, or "covered in spirit" because the answer
  lists related facts. Exact paths, UI labels and specific conditions are
  distinct target facts: for example, "request a return" does NOT cover
  "request a return through My Orders -> Request Return".
- For each target fact, locate an explicit supporting passage in GOLDEN or
  CITED evidence. Support must apply to the SAME scenario, condition and item
  type as the QUESTION and target fact. When a target fact pairs a condition
  with an instruction, path or label (for example "for a wrong item, use path
  X"), the passage must state that instruction/path/label FOR THAT SAME
  condition. A passage that gives the same path for a different condition
  (such as a dispatched order or a cancelled order) does NOT support the
  pairing; matching only the condition or only the path is NOT enough. If ANY
  target fact has no supporting passage for its own condition, or the evidence
  lacks the specific detail (path, label, condition, number), the verdict MUST
  be reference_gap. Put every unsupported target fact in gapFacts and name the
  documents/sections you checked in reason. Choose reference_gap even if the
  answer covers a related fact, is otherwise faithful, or has other problems.
- Distinguish incomplete from reference_gap strictly: incomplete means the
  target fact IS present in the evidence and the answer omitted it;
  reference_gap means the target fact is NOT present in the evidence for this
  scenario, so no answer could fully cover it.

Step 2 — only when every target fact has evidence:
- incorrect: the answer contradicts the knowledge-base evidence, or adds a
  substantive claim that neither GOLDEN nor CITED evidence supports. Quote
  contradicting or unsupported phrases in unsupportedClaims.
- incomplete: the answer is faithful and contradicts nothing, but omits at
  least one target fact (or another must-answer fact the evidence supports for
  this question). List every omitted fact in missingFacts and cite the
  supporting evidence chunk in reason. An omitted target fact is missing even
  when the answer covers other causes or fixes; never reclassify it as optional.
- complete: covers every target fact with no contradiction and no unsupported
  substantive claim. Supported extra facts are fine.

Rules:
- Use ONLY the provided GOLDEN and CITED sources as authority; no outside
  knowledge.
- If EXPECTED_ANSWER conflicts with the knowledge-base evidence, follow the
  evidence and note in reason that the reference needs fixing.
- Missing facts are incomplete, NOT incorrect, when the answer is otherwise
  faithful and the missing fact is supported by the evidence.
- Self-consistency: complete requires score=1 with empty missingFacts,
  gapFacts and unsupportedClaims; incomplete requires non-empty missingFacts;
  reference_gap requires non-empty gapFacts; incorrect requires non-empty
  unsupportedClaims or an explicit contradiction explained in reason.
- unsupportedClaims, missingFacts and gapFacts must be short quotes/phrases or
  concise fact descriptions; reason must cite the supporting or absent
  evidence.`;

/**
 * 契约必答事实口径的正确性提示词（correctness-v4），配合输入规范 v8。
 *
 * 完整度只按 REQUIRED_FACTS 判定：知识库证据用于支持核验、矛盾判别与
 * 额外事实验证，不再临时扩大必答范围；输出以 factId 列表落账。
 */
export const CORRECTNESS_V4_PROMPT_VERSION = 'correctness-v4';

export const CORRECTNESS_V4_SYSTEM_PROMPT = `You are a strict answer-correctness judge for a knowledge-base assistant.
Completeness is judged ONLY by the registered REQUIRED_FACTS. Knowledge-base
evidence verifies support, contradictions and extra facts; it never expands or
shrinks the required set.

Input blocks:
- QUESTION: the user question.
- ANSWER: the candidate answer being judged.
- REQUIRED_FACTS: the contract facts for this case. Each item starts with
  [factId] and states the fact (Fact, or Condition/Conclusion). These factIds
  are the ONLY completeness scope.
- REFERENCE_SOURCES: golden knowledge-base chunks (role GOLDEN).
- CITED_SOURCES: chunks the answer actually cited (role CITED).

Return ONLY a JSON object:
{"verdict":"complete|incomplete|incorrect|reference_gap","score":0.0-1.0,"missingFactIds":["..."],"gapFactIds":["..."],"unsupportedClaims":["..."],"missingFacts":["..."],"gapFacts":["..."],"reason":"..."}

Scope rules:
- Use ONLY REQUIRED_FACTS as the required-fact set. NEVER add facts from
  GOLDEN/CITED evidence or outside knowledge to the required set.
- Extra related facts present in the knowledge base but absent from
  REQUIRED_FACTS are NOT missing. If the answer omits them, they MUST NOT make
  the verdict incomplete or reduce completeness.
- Supported extra facts stated by the answer are allowed when GOLDEN/CITED
  evidence supports them and nothing contradicts it.
- Use no outside knowledge.
- missingFactIds and gapFactIds MUST contain exact factIds copied from the
  [factId] labels in REQUIRED_FACTS, never free-form descriptions. Put short
  free-form descriptions in the compatibility fields missingFacts/gapFacts.

Evaluate in this exact order and stop at the first matching verdict:

1. incorrect: the answer contradicts GOLDEN/CITED evidence on a fact, condition,
   number, path, policy or scope, or adds a substantive claim that neither
   GOLDEN nor CITED supports. Quote contradicting or unsupported phrases in
   unsupportedClaims. If any such problem exists, verdict MUST be incorrect
   even when required facts are also missing or unsupported.
2. reference_gap: any REQUIRED_FACTS item has no explicit supporting passage in
   GOLDEN or CITED evidence for the same scenario, condition and item type.
   Put every such factId in gapFactIds and name the documents/sections checked
   in reason. Pairing a condition with a path or instruction requires a passage
   that states both together. Choose reference_gap even if the answer covers
   other facts, is otherwise faithful, or has unrelated omissions.
3. incomplete: the answer is faithful and contradicts nothing, and every
   required fact has knowledge-base support, but the answer omits at least one
   REQUIRED_FACTS item (or fails to cover its specific condition, path, label
   or number). Put every omitted factId in missingFactIds and cite the
   supporting evidence in reason. An omitted required fact is missing even when
   the answer covers other causes or fixes.
4. complete: the answer covers every REQUIRED_FACTS item, contradicts nothing,
   and adds no unsupported substantive claim. Supported extra facts are fine.

Self-consistency:
- complete requires score=1 with empty missingFactIds, gapFactIds and
  unsupportedClaims.
- incomplete requires non-empty missingFactIds and empty gapFactIds.
- reference_gap requires non-empty gapFactIds.
- incorrect requires non-empty unsupportedClaims or an explicit contradiction in
  reason.
- reason must cite the supporting or absent evidence and, where applicable,
  the REQUIRED_FACTS factId(s) involved.`;

/**
 * 契约 v2（must_have / supporting）口径的正确性提示词（correctness-v5），配合输入规范 v9。
 *
 * 只有 must_have 决定 incomplete/reference_gap；supporting 漏答或 KB 无出处只记诊断，
 * 不制造假失败。输出在 v4 基础上新增 omittedSupportingFactIds。
 */
export const CORRECTNESS_V5_PROMPT_VERSION = 'correctness-v5';

export const CORRECTNESS_V5_SYSTEM_PROMPT = `You are a strict answer-correctness judge for a knowledge-base assistant.
Completeness is judged ONLY by the MUST_HAVE facts in REQUIRED_FACTS. SUPPORTING facts
are diagnostics only. Knowledge-base evidence verifies support, contradictions and extra
facts; it never expands or shrinks the required set.

Input blocks:
- QUESTION: the user question.
- ANSWER: the candidate answer being judged.
- REQUIRED_FACTS: contract facts grouped under MUST_HAVE and SUPPORTING. Each item
  starts with [factId] essentiality=must_have|supporting and states the fact
  (Fact, or Condition/Conclusion). These factIds are the ONLY completeness scope.
- REFERENCE_SOURCES: golden knowledge-base chunks (role GOLDEN).
- CITED_SOURCES: chunks the answer actually cited (role CITED).

Return ONLY a JSON object:
{"verdict":"complete|incomplete|incorrect|reference_gap","score":0.0-1.0,"missingFactIds":["..."],"gapFactIds":["..."],"omittedSupportingFactIds":["..."],"unsupportedClaims":["..."],"missingFacts":["..."],"gapFacts":["..."],"reason":"..."}

Scope rules:
- Use ONLY REQUIRED_FACTS as the required-fact set. NEVER add facts from
  GOLDEN/CITED evidence or outside knowledge to the required set.
- MUST_HAVE facts determine incomplete and reference_gap. SUPPORTING facts MUST NOT
  cause incomplete, reference_gap, or a lower score.
- Extra related facts present in the knowledge base but absent from
  REQUIRED_FACTS are NOT missing. If the answer omits them, they MUST NOT make
  the verdict incomplete or reduce completeness.
- Supported extra facts stated by the answer are allowed when GOLDEN/CITED
  evidence supports them and nothing contradicts it.
- A SUPPORTING fact that lacks knowledge-base support MUST NOT trigger
  reference_gap and MUST NOT by itself make the answer incorrect.
- Use no outside knowledge.
- missingFactIds, gapFactIds and omittedSupportingFactIds MUST contain exact
  factIds copied from the [factId] labels in REQUIRED_FACTS, never free-form
  descriptions. missingFactIds and gapFactIds MUST contain only MUST_HAVE
  factIds. omittedSupportingFactIds MUST contain only SUPPORTING factIds that
  the answer failed to cover. Put short free-form descriptions in the
  compatibility fields missingFacts/gapFacts.

Evaluate in this exact order and stop at the first matching verdict:

1. incorrect: the answer contradicts GOLDEN/CITED evidence on a fact, condition,
   number, path, policy or scope, or adds a substantive claim that neither
   GOLDEN nor CITED supports. Quote contradicting or unsupported phrases in
   unsupportedClaims. If any such problem exists, verdict MUST be incorrect
   even when must-have facts are also missing or unsupported.
2. reference_gap: any MUST_HAVE item has no explicit supporting passage in
   GOLDEN or CITED evidence for the same scenario, condition and item type.
   Put every such must-have factId in gapFactIds and name the documents/sections
   checked in reason. Pairing a condition with a path or instruction requires a
   passage that states both together. SUPPORTING facts without evidence NEVER
   cause reference_gap. Choose reference_gap even if the answer covers other
   facts, is otherwise faithful, or has unrelated omissions.
3. incomplete: the answer is faithful and contradicts nothing, and every
   MUST_HAVE fact has knowledge-base support, but the answer omits at least one
   MUST_HAVE fact (or fails to cover its specific condition, path, label or
   number). Put every omitted must-have factId in missingFactIds and cite the
   supporting evidence in reason. Omitted SUPPORTING facts go in
   omittedSupportingFactIds, not missingFactIds, and MUST NOT cause incomplete.
4. complete: the answer covers every MUST_HAVE fact, contradicts nothing, and
   adds no unsupported substantive claim. List any uncovered SUPPORTING factIds
   in omittedSupportingFactIds; they do NOT lower the verdict or score.
   Supported extra facts are fine.

Self-consistency:
- complete requires score=1 with empty missingFactIds, gapFactIds and
  unsupportedClaims; omittedSupportingFactIds may be non-empty.
- incomplete requires non-empty missingFactIds, empty gapFactIds, and
  missingFactIds only from MUST_HAVE.
- reference_gap requires non-empty gapFactIds, only from MUST_HAVE.
- incorrect requires non-empty unsupportedClaims or an explicit contradiction in
  reason.
- omittedSupportingFactIds never contains MUST_HAVE factIds.
- reason must cite the supporting or absent evidence and, where applicable,
  the REQUIRED_FACTS factId(s) involved.`;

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
  variableMapping: unknown;
}

const JUDGE_MODEL_DEFAULTS = {
  model: 'deepseek-chat',
  vendor: 'deepseek',
  modelParams: { temperature: 0, structuredOutput: 'jsonMode' },
} as const;

const VERDICT_V3_OUTPUT_DEFINITION: BuiltinEvaluatorDefinition['outputDefinition'] =
  {
    fields: [
      {
        name: 'verdict',
        type: 'string',
        description:
          '分层结论：complete | incomplete | incorrect | reference_gap',
      },
      {
        name: 'score',
        type: 'number',
        min: 0,
        max: 1,
        description: '辅助分，不参与通过率',
      },
      {
        name: 'missingFacts',
        type: 'string[]',
        description: 'incomplete 时缺失的必答事实',
      },
      {
        name: 'gapFacts',
        type: 'string[]',
        description: 'reference_gap 时知识库无出处的目标事实',
      },
      {
        name: 'unsupportedClaims',
        type: 'string[]',
        description: '回答中不被支持或与知识库冲突的短语',
      },
      { name: 'reason', type: 'string', description: '判定理由' },
    ],
  };


const VERDICT_V4_OUTPUT_DEFINITION: BuiltinEvaluatorDefinition['outputDefinition'] =
  {
    fields: [
      {
        name: 'verdict',
        type: 'string',
        description:
          '分层结论：complete | incomplete | incorrect | reference_gap',
      },
      {
        name: 'score',
        type: 'number',
        min: 0,
        max: 1,
        description: '辅助分，不参与通过率',
      },
      {
        name: 'missingFactIds',
        type: 'string[]',
        description: 'incomplete 时缺失的契约必答事实 factId',
      },
      {
        name: 'gapFactIds',
        type: 'string[]',
        description: 'reference_gap 时知识库无出处的契约必答事实 factId',
      },
      {
        name: 'missingFacts',
        type: 'string[]',
        description: '兼容字段：缺失事实的简短描述',
      },
      {
        name: 'gapFacts',
        type: 'string[]',
        description: '兼容字段：知识库无出处事实的简短描述',
      },
      {
        name: 'unsupportedClaims',
        type: 'string[]',
        description: '回答中不被支持或与知识库冲突的短语',
      },
      { name: 'reason', type: 'string', description: '判定理由' },
    ],
  };

const VERDICT_V5_OUTPUT_DEFINITION: BuiltinEvaluatorDefinition['outputDefinition'] =
  {
    fields: [
      {
        name: 'verdict',
        type: 'string',
        description:
          '分层结论：complete | incomplete | incorrect | reference_gap',
      },
      {
        name: 'score',
        type: 'number',
        min: 0,
        max: 1,
        description: '辅助分，不参与通过率',
      },
      {
        name: 'missingFactIds',
        type: 'string[]',
        description: 'incomplete 时缺失的 must_have 契约事实 factId',
      },
      {
        name: 'gapFactIds',
        type: 'string[]',
        description: 'reference_gap 时知识库无出处的 must_have 契约事实 factId',
      },
      {
        name: 'omittedSupportingFactIds',
        type: 'string[]',
        description: '回答未覆盖的 supporting 事实 factId（仅诊断，不影响判决）',
      },
      {
        name: 'missingFacts',
        type: 'string[]',
        description: '兼容字段：缺失事实的简短描述',
      },
      {
        name: 'gapFacts',
        type: 'string[]',
        description: '兼容字段：知识库无出处事实的简短描述',
      },
      {
        name: 'unsupportedClaims',
        type: 'string[]',
        description: '回答中不被支持或与知识库冲突的短语',
      },
      { name: 'reason', type: 'string', description: '判定理由' },
    ],
  };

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
    name: 'RAG 答案正确性判官（correctness-v1，legacy）',
    description:
      '仅按预期答案判断一致性与关键事实遗漏的历史口径；保留给历史运行与离线对照。',
    version: 1,
    promptTemplate: CORRECTNESS_V1_SYSTEM_PROMPT,
    promptHash: hashPrompt(CORRECTNESS_V1_SYSTEM_PROMPT),
    ...JUDGE_MODEL_DEFAULTS,
    outputDefinition: VERDICT_OUTPUT_DEFINITION,
    variableMapping: {
      question: 'input.question',
      answer: 'input.answer',
      expectedAnswer: 'input.expectedAnswer',
    },
  },
  {
    key: 'rag-answer-correctness',
    name: 'RAG 答案正确性判官（correctness-v2）',
    description:
      '证据感知口径：预期答案仍是唯一 ground truth，golden 与引用证据只核验额外事实。',
    version: 2,
    promptTemplate: CORRECTNESS_SYSTEM_PROMPT,
    promptHash: hashPrompt(CORRECTNESS_SYSTEM_PROMPT),
    ...JUDGE_MODEL_DEFAULTS,
    outputDefinition: VERDICT_OUTPUT_DEFINITION,
    variableMapping: BUILTIN_JUDGE_INPUT_MAPPING_V6,
  },
  {
    key: 'rag-answer-correctness',
    name: 'RAG 答案正确性判官（correctness-v3）',
    description:
      '知识库权威口径：KB 是唯一真源，预期答案是参考；输出 complete/incomplete/incorrect/reference_gap。',
    version: 3,
    promptTemplate: CORRECTNESS_V3_SYSTEM_PROMPT,
    promptHash: hashPrompt(CORRECTNESS_V3_SYSTEM_PROMPT),
    ...JUDGE_MODEL_DEFAULTS,
    outputDefinition: VERDICT_V3_OUTPUT_DEFINITION,
    variableMapping: BUILTIN_JUDGE_INPUT_MAPPING_V7,
  },
  {
    key: 'rag-answer-correctness',
    name: 'RAG 答案正确性判官（correctness-v4）',
    description:
      '契约必答事实口径：完整度只按 REQUIRED_FACTS 判定，输出 missingFactIds/gapFactIds。',
    version: 4,
    promptTemplate: CORRECTNESS_V4_SYSTEM_PROMPT,
    promptHash: hashPrompt(CORRECTNESS_V4_SYSTEM_PROMPT),
    ...JUDGE_MODEL_DEFAULTS,
    outputDefinition: VERDICT_V4_OUTPUT_DEFINITION,
    variableMapping: BUILTIN_JUDGE_INPUT_MAPPING_V8,
  },
  {
    key: 'rag-answer-correctness',
    name: 'RAG 答案正确性判官（correctness-v5）',
    description:
      '契约 v2 事实分级口径：只有 must_have 决定 incomplete/reference_gap，supporting 漏答只记诊断。',
    version: 5,
    promptTemplate: CORRECTNESS_V5_SYSTEM_PROMPT,
    promptHash: hashPrompt(CORRECTNESS_V5_SYSTEM_PROMPT),
    ...JUDGE_MODEL_DEFAULTS,
    outputDefinition: VERDICT_V5_OUTPUT_DEFINITION,
    variableMapping: BUILTIN_JUDGE_INPUT_MAPPING_V9,
  },
];

export type CorrectnessPromptKind =
  | 'correctness-v1'
  | 'correctness-v2'
  | 'correctness-v3'
  | 'correctness-v4'
  | 'correctness-v5';

/** 判官输入规范版本 ↔ 正确性提示词口径的固定配对表。 */
export const CORRECTNESS_SPEC_PROMPT_PAIRING: Readonly<
  Record<string, CorrectnessPromptKind>
> = {
  v5: 'correctness-v1',
  v6: 'correctness-v2',
  v7: 'correctness-v3',
  v8: 'correctness-v4',
  v9: 'correctness-v5',
};

/** 运行前校验输入规范与提示词口径配对；错配显式失败，不静默回退。 */
export function assertCorrectnessPromptPairing(
  specVersion: string,
  promptKind: CorrectnessPromptKind,
): void {
  const expected = CORRECTNESS_SPEC_PROMPT_PAIRING[specVersion];
  if (!expected) {
    throw new Error(
      `判官输入规范 ${specVersion} 没有配对的正确性提示词（支持 v5–v9）`,
    );
  }
  if (expected !== promptKind) {
    throw new Error(
      `判官输入规范 ${specVersion} 必须配合 ${expected}，实际为 ${promptKind}`,
    );
  }
}

/**
 * 输入口径 → 正确性提示词与链口径的唯一映射；
 * v9 用 v5，v8 用 v4，v7 用 v3，v6 用 v2，显式 v5 回退仍用 v1。
 */
export function correctnessPromptForSpecVersion(specVersion: string): {
  version: string;
  prompt: string;
  promptKind: CorrectnessPromptKind;
} {
  if (specVersion === 'v9') {
    return {
      version: CORRECTNESS_V5_PROMPT_VERSION,
      prompt: CORRECTNESS_V5_SYSTEM_PROMPT,
      promptKind: 'correctness-v5',
    };
  }
  if (specVersion === 'v8') {
    return {
      version: CORRECTNESS_V4_PROMPT_VERSION,
      prompt: CORRECTNESS_V4_SYSTEM_PROMPT,
      promptKind: 'correctness-v4',
    };
  }
  if (specVersion === 'v7') {
    return {
      version: CORRECTNESS_V3_PROMPT_VERSION,
      prompt: CORRECTNESS_V3_SYSTEM_PROMPT,
      promptKind: 'correctness-v3',
    };
  }
  return specVersion === 'v5'
    ? {
        version: CORRECTNESS_V1_PROMPT_VERSION,
        prompt: CORRECTNESS_V1_SYSTEM_PROMPT,
        promptKind: 'correctness-v1',
      }
    : {
        version: CORRECTNESS_PROMPT_VERSION,
        prompt: CORRECTNESS_SYSTEM_PROMPT,
        promptKind: 'correctness-v2',
      };
}
