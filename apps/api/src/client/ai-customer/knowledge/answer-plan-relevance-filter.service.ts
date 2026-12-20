import { Logger } from '@nestjs/common';
import { StringOutputParser } from '@langchain/core/output_parsers';
import { ChatPromptTemplate } from '@langchain/core/prompts';
import {
  classifyProviderFailure,
  createLlmFromConfig,
} from '@api/client/ai-customer/graph/llm-factory';
import type { LlmProviderConfig } from '@api/client/ai-customer/graph/llm-factory';
import type {
  AnswerPlanFilterFact,
  AnswerPlanFilterResult,
  AnswerPlanRelevanceFilter,
} from './answer-plan.service';

/**
 * 必答事实计划的问题相关性筛选器。
 *
 * 只接收用户问题与候选事实（来自实际进入提示词的章节/分块），不接触评测
 * 参照字段。输出短别名 JSON，再由候选列表映射回真实 factId 并保持候选顺序。
 */
export const ANSWER_PLAN_FILTER_VERSION = 'answer-plan-filter-v4';
export const ANSWER_PLAN_FILTER_MAX_CANDIDATES = 200;

/**
 * 事实级筛选的 system 提示词。导出以便单测钉住 topic 边界规则，防止边界回归
 * （promotion 完整机制必答、contact 渠道并必答原子化）。
 */
export const ANSWER_PLAN_FILTER_SYSTEM_PROMPT = [
  'You select the FACTS that are REQUIRED for a complete, accurate customer-support answer to the user question, and optionally the FACTS that are SUPPORTING evidence.',
  'Input:',
  '- The customer question.',
  '- Candidate facts grouped under section headings. Each fact has a bracketed label (F1, F2, ...). Select facts ONLY by their F labels; section headings are context, not selectable labels.',
  'Classify every candidate fact into one of two sets:',
  '- required: facts that MUST be covered because removing them would make the answer incomplete or misleading — the direct rules, steps, channels, fees, time limits, eligibility, outcome branches, exceptions, and constraints that shape user expectations (for example online-only status, availability hours, required preparation). If the question asks for all channels/steps/amounts, list all of them in required.',
  '- supporting: same-topic background, definitions, other campaigns, general FAQ, boundaries or comparisons that were not asked about. Supporting facts are optional evidence and do NOT enter the required contract.',
  'Topic boundaries (apply at FACT level):',
  '- Do NOT mark a fact required merely because it sits in the same section or main document as a required fact. Never default an entire section or chapter to required.',
  '- contacting support / reaching a human agent: when any contact channel is asked about (phone, in-app chat, email), ALL support channels and their availability/online-status constraints are co-required together — do NOT select only the literally named channel and demote the others to supporting; general troubleshooting is supporting.',
  '- promotions, sale events, campaigns, coupons, discounts, or vouchers: required facts are the COMPLETE mechanism of the promotion asked about — its rules, limits, eligibility, and how it combines with coupons, coins, or other offers when the source presents them as one rule set. Do NOT treat a fact as supporting merely because it names a different offer (e.g. Flash Sale) if the source presents it as part of the same promotion mechanism; only genuinely unrelated promotions and generic FAQ are supporting.',
  '- refunds, returns, product authenticity, privacy/KYC, seller reporting: required facts are the rules that directly answer the asked aspect (timing, eligibility, amount, steps, outcome, fees, verification requirements); background, comparisons, unrelated policy chapters, and unasked edge cases are supporting.',
  '- Do NOT let unrelated topics, other products, other policies, or unrelated documents enter required. Do NOT select anything required merely because it appears in the same document.',
  'At least one candidate fact MUST be in required. Every candidate fact must appear at most once across both arrays. A fact cannot be in both arrays.',
  'Output ONLY valid JSON with this exact shape:',
  '{{"required":["F1","F3"],"supporting":["F2"]}}',
  'Use the bracketed fact labels from Candidate Facts only. No markdown, no code fences, no explanation.',
].join('\n');

const ANSWER_PLAN_FILTER_PROMPT = ChatPromptTemplate.fromMessages([
  ['system', ANSWER_PLAN_FILTER_SYSTEM_PROMPT],
  [
    'human',
    [
      '## Customer Question',
      '{question}',
      '',
      '## Candidate Facts',
      '{candidateFacts}',
      '{retryDirective}',
    ].join('\n'),
  ],
]);

export interface AnswerPlanFilterCandidateAlias {
  alias: string;
  fact: AnswerPlanFilterFact;
}

export interface AnswerPlanFilterSection {
  section: string;
  facts: AnswerPlanFilterFact[];
}

/** 候选事实短别名（F1、F2…），仅用于渲染与解析。 */
export function buildAnswerPlanFilterAliases(
  candidates: AnswerPlanFilterFact[],
): AnswerPlanFilterCandidateAlias[] {
  return candidates.map((fact, index) => ({
    alias: `F${index + 1}`,
    fact,
  }));
}

export function buildAnswerPlanFilterSections(
  candidates: AnswerPlanFilterFact[],
): AnswerPlanFilterSection[] {
  const groups = new Map<string, AnswerPlanFilterSection>();
  for (const fact of candidates) {
    const section = fact.sourceSectionPath?.trim() || 'Unsectioned';
    let group = groups.get(section);
    if (!group) {
      group = { section, facts: [] };
      groups.set(section, group);
    }
    group.facts.push(fact);
  }
  return [...groups.values()];
}

export function renderAnswerPlanFilterCandidates(
  candidates: AnswerPlanFilterFact[],
): string {
  const aliases = buildAnswerPlanFilterAliases(candidates);
  const factAliasById = new Map(
    aliases.map(({ alias, fact }) => [fact.factId, alias]),
  );
  return buildAnswerPlanFilterSections(candidates)
    .map(({ section, facts }) => {
      const lines = facts.map(
        (fact) =>
          `- [${factAliasById.get(fact.factId)}] Condition: ${fact.condition} | Conclusion: ${fact.conclusion}`,
      );
      return `## Section: ${section}\n${lines.join('\n')}`;
    })
    .join('\n');
}

export type AnswerPlanFilterParseResult =
  | {
      ok: true;
      factIds: string[];
      requiredFactIds: string[];
      supportingFactIds: string[];
    }
  | { ok: false; reason: string; retryable: boolean };

function stripCodeFence(raw: string): string {
  const trimmed = (raw ?? '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * 严格解析事实级筛选输出。
 *
 * `required` / `supporting` 必须同时存在且均为字符串数组，只能包含候选事实短别名
 * （F1..Fn）；同一别名不可重复，也不可同时出现在两个数组中，`required` 必须非空。
 * 返回按候选顺序排列的 factId 及各自归属。
 */
export function parseAnswerPlanFilterOutput(
  raw: string,
  candidates: AnswerPlanFilterFact[],
): AnswerPlanFilterParseResult {
  if (candidates.length === 0) {
    return { ok: false, reason: 'no candidate facts', retryable: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(raw));
  } catch {
    return { ok: false, reason: 'output is not valid JSON', retryable: true };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      reason: 'output must be a JSON object',
      retryable: true,
    };
  }

  const record = parsed as { required?: unknown; supporting?: unknown };
  if (!Array.isArray(record.required)) {
    return { ok: false, reason: 'required must be an array', retryable: true };
  }
  if (!Array.isArray(record.supporting)) {
    return {
      ok: false,
      reason: 'supporting must be an array',
      retryable: true,
    };
  }
  const extraKeys = Object.keys(parsed as Record<string, unknown>).filter(
    (key) => key !== 'required' && key !== 'supporting',
  );
  if (extraKeys.length > 0) {
    return {
      ok: false,
      reason: `unexpected output keys: ${extraKeys.join(', ')}`,
      retryable: true,
    };
  }

  const factAliasToId = new Map(
    buildAnswerPlanFilterAliases(candidates).map(({ alias, fact }) => [
      alias,
      fact.factId,
    ]),
  );
  const seenAliases = new Set<string>();
  const requiredFactIdSet = new Set<string>();
  const supportingFactIdSet = new Set<string>();

  const validateGroup = (
    group: unknown[],
    target: Set<string>,
  ): { ok: false; reason: string; retryable: boolean } | null => {
    for (const item of group) {
      if (typeof item !== 'string' || !item.trim()) {
        return {
          ok: false,
          reason: 'fact labels must be non-empty strings',
          retryable: true,
        };
      }
      const label = item.trim();
      const factId = factAliasToId.get(label);
      if (!factId) {
        return {
          ok: false,
          reason: `unknown fact label: ${label}`,
          retryable: true,
        };
      }
      if (seenAliases.has(label)) {
        return {
          ok: false,
          reason: `duplicate fact label: ${label}`,
          retryable: true,
        };
      }
      seenAliases.add(label);
      target.add(factId);
    }
    return null;
  };

  const requiredError = validateGroup(record.required, requiredFactIdSet);
  if (requiredError) return requiredError;
  if (requiredFactIdSet.size === 0) {
    return {
      ok: false,
      reason: 'required must not be empty',
      retryable: true,
    };
  }
  const supportingError = validateGroup(record.supporting, supportingFactIdSet);
  if (supportingError) return supportingError;

  // 始终按候选顺序返回，保证计划顺序稳定、与模型输出顺序无关。
  const factIds: string[] = [];
  const requiredFactIds: string[] = [];
  const supportingFactIds: string[] = [];
  for (const fact of candidates) {
    if (requiredFactIdSet.has(fact.factId)) {
      factIds.push(fact.factId);
      requiredFactIds.push(fact.factId);
    } else if (supportingFactIdSet.has(fact.factId)) {
      factIds.push(fact.factId);
      supportingFactIds.push(fact.factId);
    }
  }
  return { ok: true, factIds, requiredFactIds, supportingFactIds };
}

export interface AnswerPlanFilterModelInput {
  question: string;
  candidateFacts: string;
  retryDirective?: string;
}

export interface AnswerPlanFilterDeps {
  /** 仅用于测试注入；缺省走真实 chat 模型。 */
  runModel?: (input: AnswerPlanFilterModelInput) => Promise<string>;
}

type AnswerPlanFilterFailureReason =
  | 'timeout'
  | 'rate_limited'
  | 'unavailable'
  | 'too_many_candidates'
  | 'invalid_output'
  | 'empty_selection';

function classifyFilterFailure(error: unknown): AnswerPlanFilterFailureReason {
  const providerKind = classifyProviderFailure(error);
  if (providerKind === 'timeout') return 'timeout';
  if (providerKind === 'rate_limit') return 'rate_limited';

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
  if (/rate.?limit|429|too many requests|quota/.test(text))
    return 'rate_limited';
  if (/timeout|timed out|etimedout|abort|deadline/.test(text)) return 'timeout';
  return 'unavailable';
}

export class AnswerPlanRelevanceFilterService implements AnswerPlanRelevanceFilter {
  private readonly logger = new Logger(AnswerPlanRelevanceFilterService.name);
  private readonly runModel: (
    input: AnswerPlanFilterModelInput,
  ) => Promise<string>;

  constructor(llmConfig: LlmProviderConfig, deps?: AnswerPlanFilterDeps) {
    if (deps?.runModel) {
      this.runModel = deps.runModel;
    } else {
      const model = createLlmFromConfig(llmConfig, { temperature: 0 });
      const chain = ANSWER_PLAN_FILTER_PROMPT.pipe(model).pipe(
        new StringOutputParser(),
      );
      this.runModel = async (input: AnswerPlanFilterModelInput) =>
        String(await chain.invoke(input));
    }
  }

  async filterRelevantFacts(input: {
    question: string;
    candidates: AnswerPlanFilterFact[];
  }): Promise<AnswerPlanFilterResult> {
    const question =
      typeof input?.question === 'string' ? input.question.trim() : '';
    const candidates = Array.isArray(input?.candidates) ? input.candidates : [];
    if (!question) return { ok: false, reason: 'empty_question' };
    if (candidates.length === 0) return { ok: false, reason: 'no_candidates' };
    if (candidates.length > ANSWER_PLAN_FILTER_MAX_CANDIDATES) {
      this.logger.warn(
        `[answer-plan-filter] too many candidates: ${candidates.length} > ${ANSWER_PLAN_FILTER_MAX_CANDIDATES}`,
      );
      return { ok: false, reason: 'too_many_candidates' };
    }

    const candidateFacts = renderAnswerPlanFilterCandidates(candidates);
    const invalidOutputRetryDirective =
      'Your previous output was invalid. Return ONLY the strict JSON object {"required":[...],"supporting":[...]} described above, using fact labels (F1, F2, ...) that appear exactly once across both arrays, with at least one required fact and no extra text.';
    const emptySelectionRetryDirective =
      'Your previous response selected no required facts. Candidate facts are available; select the facts that are needed to answer the customer question into required, and optional same-topic evidence into supporting, using fact labels (F1, F2, ...) from Candidate Facts. required must contain at least one fact.';
    let lastFailure: AnswerPlanFilterFailureReason = 'invalid_output';

    for (let attempt = 0; attempt < 2; attempt++) {
      const retryDirective =
        attempt === 0
          ? ''
          : lastFailure === 'empty_selection'
            ? emptySelectionRetryDirective
            : invalidOutputRetryDirective;
      let raw: string;
      try {
        raw = await this.runModel({
          question,
          candidateFacts,
          retryDirective,
        });
      } catch (error) {
        const reason = classifyFilterFailure(error);
        this.logger.warn(
          `[answer-plan-filter] model call failed (attempt ${attempt + 1}/2): ${reason}`,
        );
        return { ok: false, reason };
      }

      const parsed = parseAnswerPlanFilterOutput(String(raw ?? ''), candidates);
      if (parsed.ok) {
        const requiredIds = new Set(parsed.requiredFactIds);
        const supportingIds = new Set(parsed.supportingFactIds);
        return {
          ok: true,
          facts: candidates
            .filter(
              (fact) =>
                requiredIds.has(fact.factId) || supportingIds.has(fact.factId),
            )
            .map((fact) => ({
              factId: fact.factId,
              condition: fact.condition,
              conclusion: fact.conclusion,
              sourceSectionPath: fact.sourceSectionPath,
              priority: requiredIds.has(fact.factId)
                ? 'required'
                : 'supporting',
            })),
        };
      }

      if (parsed.reason === 'required must not be empty') {
        if (attempt === 0) {
          lastFailure = 'empty_selection';
          this.logger.warn(
            '[answer-plan-filter] model selected no required facts (attempt 1/2); retry',
          );
          continue;
        }
        this.logger.warn(
          '[answer-plan-filter] model selected no required facts; skip plan',
        );
        return { ok: false, reason: 'empty_selection' };
      }

      lastFailure = 'invalid_output';
      this.logger.warn(
        `[answer-plan-filter] invalid output (attempt ${attempt + 1}/2): ${parsed.reason}`,
      );
      if (!parsed.retryable) break;
    }

    return { ok: false, reason: lastFailure };
  }
}
