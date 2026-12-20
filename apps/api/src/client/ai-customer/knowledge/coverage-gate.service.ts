import { Logger } from '@nestjs/common';
import { StringOutputParser } from '@langchain/core/output_parsers';
import { ChatPromptTemplate } from '@langchain/core/prompts';
import {
  classifyProviderFailure,
  createLlmFromConfig,
} from '@api/client/ai-customer/graph/llm-factory';
import type { LlmProviderConfig } from '@api/client/ai-customer/graph/llm-factory';
import { replyLanguageInstruction } from '@api/common/utils/language';
import type { AnswerPlan, AnswerPlanFact } from './answer-plan.service';

/**
 * 覆盖闸门校验器（D2）。
 *
 * 发布前逐 factId 判定草稿回答是否覆盖必答事实。只负责校验与解析；
 * 补写、降级状态机与依赖失败分账由上层调用方处理。
 */
export const COVERAGE_CHECKER_VERSION = 'coverage-check-v1';
export const COVERAGE_MAX_REPAIR_ATTEMPTS = 2;

export type CoverageFactStatus = 'covered' | 'not_covered';

export interface CoverageFactVerdict {
  factId: string;
  status: CoverageFactStatus;
}

export interface CoverageCheckResult {
  checkerVersion: string;
  verdicts: CoverageFactVerdict[];
  missingFactIds: string[];
}

export type CoverageCheckErrorCode = 'malformed_output';

export class CoverageCheckError extends Error {
  constructor(
    public readonly code: CoverageCheckErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CoverageCheckError';
  }
}

export type CoverageCheckParseResult =
  | { ok: true; result: CoverageCheckResult }
  | { ok: false; reason: string };

export const COVERAGE_CHECK_SYSTEM_PROMPT = [
  'You verify whether a customer-support draft answer covers a required fact plan.',
  'For EVERY fact in the Required Facts Plan, decide:',
  '- "covered": the draft answer states the fact\'s condition and conclusion with the same meaning, even if worded differently, rephrased, translated, or expressed using an equivalent status/outcome label. Do not require exact wording.',
  '- "not_covered": the draft answer omits a distinct required condition or conclusion, contradicts it, or only vaguely hints at it.',
  'Evaluate each fact independently.',
  'If two required facts express the same or overlapping rule in different words (for example, duplicate definitions in different sections or documents), covering either one satisfies both; do not mark one not_covered solely because the draft used the other wording. Still mark a fact not_covered if its distinct condition or outcome is genuinely missing.',
  'The draft answer may include additional facts supported by the knowledge base; extra facts are allowed and MUST NOT affect coverage.',
  'Output ONLY valid JSON with this exact shape, and include every short fact label exactly once:',
  '{{"verdicts":[{{"factId":"F1","status":"covered"|"not_covered"}}]}}',
  'Use the bracketed short label (e.g. F1, F2) from the Required Facts Plan as factId; do NOT copy any long identifier.',
  'No markdown, no code fences, no explanation.',
].join('\n');

/** 提示词中的 JSON 示例必须转义大括号，避免被当作模板变量。 */
const COVERAGE_CHECK_PROMPT = ChatPromptTemplate.fromMessages([
  ['system', COVERAGE_CHECK_SYSTEM_PROMPT],
  [
    'human',
    [
      '## Required Facts Plan',
      '{requiredFacts}',
      '',
      '## Customer Question',
      '{question}',
      '',
      '## Draft Answer',
      '{answer}',
      '{retryDirective}',
    ].join('\n'),
  ],
]);

export function renderCoverageFacts(plan: Pick<AnswerPlan, 'facts'>): string {
  return plan.facts
    .map(
      (fact) =>
        `- [${fact.factId}] Condition: ${fact.condition} | Conclusion: ${fact.conclusion}` +
        (fact.sourceSectionPath ? ` | section: ${fact.sourceSectionPath}` : ''),
    )
    .join('\n');
}

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function expectedFactIds(
  plan: Pick<AnswerPlan, 'factIds' | 'facts'>,
): string[] {
  if (Array.isArray(plan.factIds) && plan.factIds.length > 0) {
    return plan.factIds;
  }
  return (plan.facts ?? []).map((fact: AnswerPlanFact) => fact.factId);
}

interface CoverageFactAlias {
  alias: string;
  factId: string;
  fact?: AnswerPlanFact;
}

/**
 * 校验器提示词中的短别名（F1、F2…），避免模型抄写 64 位 factId 出错。
 * 解析时再映射回真实 factId，对外结果结构保持不变。
 */
export function buildCoverageFactAliases(
  plan: Pick<AnswerPlan, 'factIds' | 'facts'>,
): CoverageFactAlias[] {
  const factsById = new Map(
    (plan.facts ?? []).map((fact) => [fact.factId, fact]),
  );
  return expectedFactIds(plan).map((factId, index) => ({
    alias: `F${index + 1}`,
    factId,
    fact: factsById.get(factId),
  }));
}

export function renderCoverageFactsWithAliases(
  plan: Pick<AnswerPlan, 'factIds' | 'facts'>,
): string {
  return buildCoverageFactAliases(plan)
    .map(({ alias, fact }) => {
      if (!fact) return `- [${alias}]`;
      return (
        `- [${alias}] Condition: ${fact.condition} | Conclusion: ${fact.conclusion}` +
        (fact.sourceSectionPath ? ` | section: ${fact.sourceSectionPath}` : '')
      );
    })
    .join('\n');
}

/**
 * 严格解析校验器的结构化输出。
 *
 * 必须恰好覆盖计划内全部 factId，不允许重复、未知标识或非法状态；
 * 任何畸形输出都返回失败，不伪装成覆盖通过。
 */
export function parseCoverageCheckOutput(
  raw: string,
  plan: Pick<AnswerPlan, 'factIds' | 'facts'>,
): CoverageCheckParseResult {
  const expected = expectedFactIds(plan);
  if (expected.length === 0) {
    return { ok: false, reason: 'plan has no required facts' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(raw ?? ''));
  } catch {
    return { ok: false, reason: 'output is not valid JSON' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'output must be a JSON object' };
  }

  const verdictsRaw = (parsed as { verdicts?: unknown }).verdicts;
  if (!Array.isArray(verdictsRaw)) {
    return { ok: false, reason: 'verdicts must be an array' };
  }

  const expectedSet = new Set(expected);
  const aliasToFactId = new Map(
    buildCoverageFactAliases(plan).map((entry) => [entry.alias, entry.factId]),
  );
  const statusByFactId = new Map<string, CoverageFactStatus>();

  for (const item of verdictsRaw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, reason: 'each verdict must be an object' };
    }
    const { factId, status } = item as {
      factId?: unknown;
      status?: unknown;
    };
    if (typeof factId !== 'string' || !factId.trim()) {
      return { ok: false, reason: 'verdict factId must be a non-empty string' };
    }
    const resolvedFactId =
      aliasToFactId.get(factId) ??
      (expectedSet.has(factId) ? factId : undefined);
    if (!resolvedFactId) {
      return { ok: false, reason: `unknown factId: ${factId}` };
    }
    if (status !== 'covered' && status !== 'not_covered') {
      return {
        ok: false,
        reason: `invalid status for ${factId}: ${String(status)}`,
      };
    }
    if (statusByFactId.has(resolvedFactId)) {
      return { ok: false, reason: `duplicate factId: ${factId}` };
    }
    statusByFactId.set(resolvedFactId, status);
  }

  for (const factId of expected) {
    if (!statusByFactId.has(factId)) {
      return { ok: false, reason: `missing verdict for factId: ${factId}` };
    }
  }

  const verdicts: CoverageFactVerdict[] = expected.map((factId) => ({
    factId,
    status: statusByFactId.get(factId)!,
  }));
  const missingFactIds = verdicts
    .filter((verdict) => verdict.status === 'not_covered')
    .map((verdict) => verdict.factId);

  return {
    ok: true,
    result: {
      checkerVersion: COVERAGE_CHECKER_VERSION,
      verdicts,
      missingFactIds,
    },
  };
}

/** 受约束补写提示词：只允许补充缺失必答事实，不改写范围。 */
const COVERAGE_REPAIR_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    [
      'You repair a customer-support draft answer that missed required facts.',
      'Add ONLY the missing required facts listed below to the draft answer.',
      'Rules:',
      '- State every missing fact explicitly and accurately, including its condition and conclusion.',
      '- Preserve every fact already present in the draft answer (translate wording if needed).',
      '- Do NOT introduce facts outside the missing list.',
      '- Do NOT contradict the draft answer or the missing facts.',
      '- Write the complete answer in the required reply language, even if the draft or facts are in another language.',
      '{languageInstruction}',
      'Output ONLY the complete revised answer text. No preamble, no explanation, no markdown fences.',
    ].join('\n'),
  ],
  [
    'human',
    [
      '## Missing Required Facts',
      '{missingFacts}',
      '',
      '## Customer Question',
      '{question}',
      '',
      '## Draft Answer',
      '{draftAnswer}',
    ].join('\n'),
  ],
]);

/**
 * 纯函数：从完整计划中只挑出缺失 factIds，作为补写唯一允许的范围。
 */
export function selectMissingFactPlan(
  plan: Pick<AnswerPlan, 'factIds' | 'facts'>,
  missingFactIds: string[],
): Pick<AnswerPlan, 'factIds' | 'facts'> {
  const missingSet = new Set(missingFactIds);
  const factIds = (plan.factIds ?? []).filter((factId) =>
    missingSet.has(factId),
  );
  const facts = (plan.facts ?? []).filter((fact) =>
    missingSet.has(fact.factId),
  );
  return { factIds, facts };
}

export interface CoverageCheckModelInput {
  requiredFacts: string;
  question: string;
  answer: string;
  retryDirective?: string;
}

export interface CoverageRepairModelInput {
  missingFacts: string;
  question: string;
  draftAnswer: string;
  languageInstruction: string;
}

export interface CoverageGateDeps {
  /** 仅用于测试注入；缺省走真实 chat 模型。 */
  runModel?: (input: CoverageCheckModelInput) => Promise<string>;
  /** 仅用于测试注入；缺省走真实 chat 模型。 */
  runRepair?: (input: CoverageRepairModelInput) => Promise<string>;
}

export type CoverageGateStatus =
  | 'passed'
  | 'repaired'
  | 'degraded_missing_facts'
  | 'degraded_checker_unavailable'
  | 'degraded_checker_timeout'
  | 'degraded_checker_rate_limited';

export type CoverageCheckerFailureKind =
  | 'timeout'
  | 'rate_limit'
  | 'unavailable';

/**
 * 校验依赖失败归类：超时与限流必须可区分，其余一律归为不可用。
 * 畸形输出不是依赖失败，调用方单独记为 `checker_invalid_output`。
 */
export function classifyCoverageCheckerFailure(
  error: unknown,
): CoverageCheckerFailureKind {
  if (
    error instanceof CoverageCheckError &&
    error.code === 'malformed_output'
  ) {
    return 'unavailable';
  }
  const providerKind = classifyProviderFailure(error);
  if (providerKind === 'timeout') return 'timeout';
  if (providerKind === 'rate_limit') return 'rate_limit';

  const parts: string[] = [];
  if (typeof error === 'string') {
    parts.push(error);
  } else if (error && typeof error === 'object') {
    const err = error as any;
    for (const value of [
      err.message,
      err.code,
      err.status,
      err.statusCode,
      err.name,
      err.response?.status,
      err.cause?.message,
      err.cause?.code,
      err.cause?.status,
    ]) {
      if (value !== undefined && value !== null) parts.push(String(value));
    }
  }
  const text = parts.join(' ').toLowerCase();
  if (/rate.?limit|429|too many requests|quota/.test(text)) return 'rate_limit';
  if (/timeout|timed out|etimedout|abort|deadline/.test(text)) return 'timeout';
  return 'unavailable';
}

export interface CoverageGateOutcome {
  gateStatus: CoverageGateStatus;
  /** false 时调用方走既有澄清/转人工降级，不发布草稿 */
  published: boolean;
  finalAnswer: string | null;
  missingFactIds: string[];
  repairAttempts: number;
  degradedReason: string | null;
  checkerVersion: string;
  verdicts: CoverageFactVerdict[];
}

/**
 * 轮次元数据里的 answerPlan 记录（D3）。
 *
 * 只记录计划与闸门结论，不携带回答正文，也不参与回答文本生成；
 * 评测与分析侧按 gateStatus/degradedReason 区分「回答缺项」与「校验依赖失败」。
 */
export interface AnswerPlanTurnMetadata {
  planId: string;
  knowledgeVersionId: string;
  factIds: string[];
  gateStatus: CoverageGateStatus;
  missingFactIds: string[];
  repairAttempts: number;
  degradedReason: string | null;
  checkerVersion: string;
}

/** 纯函数：把计划与闸门结果映射成稳定的轮次元数据，不改变回答正文。 */
export function buildAnswerPlanTurnMetadata(
  plan: Pick<AnswerPlan, 'planId' | 'knowledgeVersionId' | 'factIds'>,
  outcome: Pick<
    CoverageGateOutcome,
    | 'gateStatus'
    | 'missingFactIds'
    | 'repairAttempts'
    | 'degradedReason'
    | 'checkerVersion'
  >,
): AnswerPlanTurnMetadata {
  return {
    planId: plan.planId,
    knowledgeVersionId: plan.knowledgeVersionId,
    factIds: [...(plan.factIds ?? [])],
    gateStatus: outcome.gateStatus,
    missingFactIds: [...(outcome.missingFactIds ?? [])],
    repairAttempts: outcome.repairAttempts,
    degradedReason: outcome.degradedReason,
    checkerVersion: outcome.checkerVersion,
  };
}

export class CoverageGateService {
  private readonly logger = new Logger(CoverageGateService.name);
  private readonly runModel: (
    input: CoverageCheckModelInput,
  ) => Promise<string>;
  private readonly runRepair: (
    input: CoverageRepairModelInput,
  ) => Promise<string>;

  constructor(llmConfig: LlmProviderConfig, deps?: CoverageGateDeps) {
    const needModel = !deps?.runModel || !deps?.runRepair;
    const model = needModel
      ? createLlmFromConfig(llmConfig, { temperature: 0 })
      : null;

    if (deps?.runModel) {
      this.runModel = deps.runModel;
    } else {
      const chain = COVERAGE_CHECK_PROMPT.pipe(model!).pipe(
        new StringOutputParser(),
      );
      this.runModel = async (input: CoverageCheckModelInput) =>
        String(await chain.invoke(input));
    }

    if (deps?.runRepair) {
      this.runRepair = deps.runRepair;
    } else {
      const chain = COVERAGE_REPAIR_PROMPT.pipe(model!).pipe(
        new StringOutputParser(),
      );
      this.runRepair = async (input: CoverageRepairModelInput) =>
        String(await chain.invoke(input));
    }
  }

  async check(input: {
    plan: Pick<AnswerPlan, 'factIds' | 'facts'>;
    question: string;
    answer: string;
  }): Promise<CoverageCheckResult> {
    const requiredFacts = renderCoverageFactsWithAliases(input.plan);
    const retryDirective =
      'Your previous output was not valid JSON. Return ONLY the strict JSON object described above, with every short fact label exactly once and no extra text.';
    let lastReason = 'unknown parse failure';

    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await this.runModel({
        requiredFacts,
        question: input.question,
        answer: input.answer,
        retryDirective: attempt === 0 ? '' : retryDirective,
      });
      const parsed = parseCoverageCheckOutput(raw, input.plan);
      if (parsed.ok) return parsed.result;
      lastReason = parsed.reason;
      const rawText = String(raw ?? '');
      const snippet =
        rawText.length > 500
          ? `${rawText.slice(0, 500)}…(len=${rawText.length})`
          : rawText;
      this.logger.warn(
        `coverage checker malformed output (attempt ${attempt + 1}/2): ${parsed.reason}; expectedFacts=${expectedFactIds(input.plan).length}; raw=${JSON.stringify(snippet)}`,
      );
    }

    throw new CoverageCheckError(
      'malformed_output',
      `coverage checker returned malformed output: ${lastReason}`,
    );
  }

  async repairMissingFacts(input: {
    plan: Pick<AnswerPlan, 'factIds' | 'facts'>;
    missingFactIds: string[];
    question: string;
    draftAnswer: string;
  }): Promise<string> {
    const missingPlan = selectMissingFactPlan(input.plan, input.missingFactIds);
    if (missingPlan.facts.length === 0) {
      throw new Error('cannot repair: no missing facts selected');
    }
    const raw = await this.runRepair({
      missingFacts: renderCoverageFacts(missingPlan),
      question: input.question,
      draftAnswer: input.draftAnswer,
      languageInstruction: replyLanguageInstruction(input.question),
    });
    return String(raw ?? '').trim();
  }

  /** 校验依赖失败或畸形输出时 fail-closed，不发布、不标记覆盖通过。 */
  private checkerFailureOutcome(
    error: unknown,
    repairAttempts: number,
  ): CoverageGateOutcome {
    const malformed =
      error instanceof CoverageCheckError && error.code === 'malformed_output';
    const kind = classifyCoverageCheckerFailure(error);
    const gateStatus: CoverageGateStatus = malformed
      ? 'degraded_checker_unavailable'
      : kind === 'timeout'
        ? 'degraded_checker_timeout'
        : kind === 'rate_limit'
          ? 'degraded_checker_rate_limited'
          : 'degraded_checker_unavailable';
    const degradedReason = malformed
      ? 'checker_invalid_output'
      : kind === 'timeout'
        ? 'checker_timeout'
        : kind === 'rate_limit'
          ? 'checker_rate_limited'
          : 'checker_unavailable';
    return {
      gateStatus,
      published: false,
      finalAnswer: null,
      missingFactIds: [],
      repairAttempts,
      degradedReason,
      checkerVersion: COVERAGE_CHECKER_VERSION,
      verdicts: [],
    };
  }

  /**
   * 发布前完整闸门：首次校验 → 缺项时最多 COVERAGE_MAX_REPAIR_ATTEMPTS 次
   * 受约束补写 → 每轮重新校验。
   *
   * 达到补写上限仍缺项返回 published=false，调用方走澄清/转人工，不发布草稿；
   * 校验依赖失败（不可用/超时/限流/畸形）一律 fail-closed，不标记覆盖通过。
   */
  async enforce(input: {
    plan: Pick<AnswerPlan, 'factIds' | 'facts'>;
    question: string;
    draftAnswer: string;
  }): Promise<CoverageGateOutcome> {
    let checkResult: CoverageCheckResult;
    try {
      checkResult = await this.check({
        plan: input.plan,
        question: input.question,
        answer: input.draftAnswer,
      });
    } catch (err) {
      return this.checkerFailureOutcome(err, 0);
    }
    if (checkResult.missingFactIds.length === 0) {
      return {
        gateStatus: 'passed',
        published: true,
        finalAnswer: input.draftAnswer,
        missingFactIds: [],
        repairAttempts: 0,
        degradedReason: null,
        checkerVersion: checkResult.checkerVersion,
        verdicts: checkResult.verdicts,
      };
    }

    let currentAnswer = input.draftAnswer;
    let repairAttempts = 0;
    while (
      checkResult.missingFactIds.length > 0 &&
      repairAttempts < COVERAGE_MAX_REPAIR_ATTEMPTS
    ) {
      repairAttempts += 1;
      let repairedAnswer: string;
      try {
        repairedAnswer = await this.repairMissingFacts({
          plan: input.plan,
          missingFactIds: checkResult.missingFactIds,
          question: input.question,
          draftAnswer: currentAnswer,
        });
      } catch {
        return {
          gateStatus: 'degraded_missing_facts',
          published: false,
          finalAnswer: null,
          missingFactIds: checkResult.missingFactIds,
          repairAttempts,
          degradedReason: 'missing_facts',
          checkerVersion: COVERAGE_CHECKER_VERSION,
          verdicts: checkResult.verdicts,
        };
      }
      currentAnswer = repairedAnswer;

      try {
        checkResult = await this.check({
          plan: input.plan,
          question: input.question,
          answer: currentAnswer,
        });
      } catch (err) {
        return this.checkerFailureOutcome(err, repairAttempts);
      }
      if (checkResult.missingFactIds.length === 0) {
        return {
          gateStatus: 'repaired',
          published: true,
          finalAnswer: currentAnswer,
          missingFactIds: [],
          repairAttempts,
          degradedReason: null,
          checkerVersion: checkResult.checkerVersion,
          verdicts: checkResult.verdicts,
        };
      }
    }

    return {
      gateStatus: 'degraded_missing_facts',
      published: false,
      finalAnswer: null,
      missingFactIds: checkResult.missingFactIds,
      repairAttempts,
      degradedReason: 'missing_facts',
      checkerVersion: checkResult.checkerVersion,
      verdicts: checkResult.verdicts,
    };
  }
}
