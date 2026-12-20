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
export const ANSWER_PLAN_FILTER_VERSION = 'answer-plan-filter-v3';
export const ANSWER_PLAN_FILTER_MAX_CANDIDATES = 200;

const ANSWER_PLAN_FILTER_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    [
      'You select knowledge-base sections whose facts are needed for a complete, accurate customer-support answer to the user question.',
      'Input:',
      '- The customer question.',
      '- Candidate sections. Each section has a bracketed label (S1, S2, ...) and a heading path, then its facts with bracketed labels (F1, F2, ...).',
      'Step 1 — Identify the question topic and the main document that governs it.',
      'Step 2 — Select ALL sections that govern that topic. A section governs the topic when its heading or facts state a rule, protection, sharing/use practice, step, requirement, fee, limit, status, channel, outcome, exception, guarantee, or remedy for that topic. When one document is the main answer source, do not select only one of its sections: include the sections that together give the complete answer (steps, what happens next with timeline/notification, escalation, fees/limits, exceptions, and FAQ for that topic).',
      'Step 3 — Self-check before answering: re-read every candidate section heading. Include every section on the same topic even if it is in another document or another part of the policy. Follow these topic rules:',
      '- privacy or personal-data safety: MUST include Data Security AND Data Sharing (and privacy contact if present). Do NOT add verification/KYC sections unless the question asks about verification;',
      '- KYC or document verification: MUST include Accepted IDs AND How to Verify (and Verification Status or Rejection Reasons if present). Do NOT add Privacy Policy sections unless the question asks about privacy;',
      '- contacting support / reaching a human agent: select How to Reach Us, What to Prepare, and Frequently Asked Questions from Contact Support. Skip the Common Issues table, Privacy Policy, and Order Troubleshooting unless asked;',
      '- reporting a seller or listing: select How to Report, What Happens After You Report, Anonymous Reporting, and Escalation. Skip What If I\'m the Seller Being Reported and False Reporting unless asked; select What Can Be Reported only when the question asks what can be reported;',
      '- refunds (timing, status, eligibility, amount, how to apply, review outcome): you MUST select EVERY section of Refund Policy (When You Can Apply, How to Apply, Review Outcomes, Refund Amount, Refunds for Special Flows, and What This Flow Does Not Include). NEVER select only Review Outcomes. Skip Withdrawal Guide, Order Troubleshooting, and Contact Support unless asked;',
      '- return or return shipping: select all sections of Return Shipping FAQ (return/exchange flow, wrong/missing/damaged item, who pays return shipping, exchange, multiple items, never arrives, still need help). Add Refund Policy sections only when asking about refund eligibility or amount. Skip Order Troubleshooting and Contact Support unless needed;',
      '- product authenticity or genuine seller: select all sections of Product Authenticity (authenticity guarantee, how we ensure authenticity, how to verify authenticity, what to do if you suspect a fake, seller authenticity policy, tips for buyers, FAQ). Skip Product FAQ, Reviews & Ratings, Promotion, and other documents unless asked;',
      '- promotions, sale events, campaigns, coupons, discounts, or vouchers: select all sections of Promotion & Sale Events that state promotion types, how promotions work, important rules, common questions, or terms. Select coupon sections only when the question is about coupons, vouchers, stacking, or coupon problems; otherwise skip Coupon FAQ;',
      '- a payment method, COD, fee, or limit question: include sections that state availability/eligibility, how it works, fees/limits, and important notes or restrictions for that method. Skip comparisons with other payment methods and conditional edge-case sections (for example not at home, change of mind, returns) unless the question asks about them;',
      'Do NOT select generic policy/account sections (what we collect, how we use data, rights, retention, cookies, marketing, account settings, profile, security tips, where to find the policy) unless the question specifically asks about that topic.',
      'Do NOT select unrelated topics, other products, other policies, or sections from unrelated documents. Do NOT select a section merely because it appears in the same document.',
      'Classify each selected section by priority:',
      '- core: sections that directly give the answer to the question — rules, steps, fees, time limits, outcome branches, guarantees, remedies; the complete required answer.',
      '- supporting: sections on the same topic that add comparisons, edge cases, background, or supplementary FAQ; included when capacity allows.',
      'When a section is selected, ALL of its facts are included: every table row, status, channel, step, condition, fee, limit, restriction, requirement, and outcome branch.',
      'Output ONLY valid JSON with this exact shape:',
      '{{"core":["S1"],"supporting":["S2"]}}',
      'Use the bracketed short section label from Candidate Sections only. Each label must appear exactly once across both arrays. No markdown, no code fences, no explanation.',
    ].join('\n'),
  ],
  [
    'human',
    [
      '## Customer Question',
      '{question}',
      '',
      '## Candidate Sections',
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
  alias: string;
  section: string;
  facts: AnswerPlanFilterFact[];
}

/** 候选事实短别名（F1、F2…），仅用于渲染；模型按章节短别名选择。 */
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
  const aliases = buildAnswerPlanFilterAliases(candidates);
  for (const { alias, fact } of aliases) {
    const section = fact.sourceSectionPath?.trim() || 'Unsectioned';
    let group = groups.get(section);
    if (!group) {
      group = { alias: `S${groups.size + 1}`, section, facts: [] };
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
    .map(({ alias, section, facts }) => {
      const lines = facts.map(
        (fact) =>
          `- [${factAliasById.get(fact.factId)}] Condition: ${fact.condition} | Conclusion: ${fact.conclusion}`,
      );
      return `## [${alias}] Section: ${section}\n${lines.join('\n')}`;
    })
    .join('\n');
}

export type AnswerPlanFilterParseResult =
  | {
      ok: true;
      factIds: string[];
      coreFactIds: string[];
      supportingFactIds: string[];
    }
  | { ok: false; reason: string; retryable: boolean };

function stripCodeFence(raw: string): string {
  const trimmed = (raw ?? '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * 严格解析章节级筛选输出。
 *
 * `core` / `supporting` 必须同时存在且均为字符串数组，只能包含候选章节短别名；
 * 同一别名不可重复，也不可同时出现在两个数组中。选中章节内全部事实都会进入
 * 计划，返回按候选顺序排列的 factId 及各自归属。空数组合法，由调用方判定为降级。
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

  const record = parsed as { core?: unknown; supporting?: unknown };
  if (!Array.isArray(record.core)) {
    return { ok: false, reason: 'core must be an array', retryable: true };
  }
  if (!Array.isArray(record.supporting)) {
    return {
      ok: false,
      reason: 'supporting must be an array',
      retryable: true,
    };
  }

  const sectionAliasToSection = new Map(
    buildAnswerPlanFilterSections(candidates).map((entry) => [
      entry.alias,
      entry,
    ]),
  );
  const seenSectionAliases = new Set<string>();
  const coreFactIdSet = new Set<string>();
  const supportingFactIdSet = new Set<string>();

  const validateGroup = (
    group: unknown[],
    target: Set<string>,
  ): { ok: false; reason: string; retryable: boolean } | null => {
    for (const item of group) {
      if (typeof item !== 'string' || !item.trim()) {
        return {
          ok: false,
          reason: 'section labels must be non-empty strings',
          retryable: true,
        };
      }
      const label = item.trim();
      const section = sectionAliasToSection.get(label);
      if (!section) {
        return {
          ok: false,
          reason: `unknown section label: ${label}`,
          retryable: true,
        };
      }
      if (seenSectionAliases.has(label)) {
        return {
          ok: false,
          reason: `duplicate section label: ${label}`,
          retryable: true,
        };
      }
      seenSectionAliases.add(label);
      for (const fact of section.facts) target.add(fact.factId);
    }
    return null;
  };

  const coreError = validateGroup(record.core, coreFactIdSet);
  if (coreError) return coreError;
  const supportingError = validateGroup(record.supporting, supportingFactIdSet);
  if (supportingError) return supportingError;

  // 始终按候选顺序返回，保证计划顺序稳定、与模型输出顺序无关。
  const factIds: string[] = [];
  const coreFactIds: string[] = [];
  const supportingFactIds: string[] = [];
  for (const fact of candidates) {
    if (coreFactIdSet.has(fact.factId)) {
      factIds.push(fact.factId);
      coreFactIds.push(fact.factId);
    } else if (supportingFactIdSet.has(fact.factId)) {
      factIds.push(fact.factId);
      supportingFactIds.push(fact.factId);
    }
  }
  return { ok: true, factIds, coreFactIds, supportingFactIds };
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
      'Your previous output was invalid. Return ONLY the strict JSON object {"core":[...],"supporting":[...]} described above, with every section label appearing exactly once across both arrays and no extra text.';
    const emptySelectionRetryDirective =
      'Your previous response selected no sections. Candidate sections are available; select every section whose facts are needed to answer the customer question into core or supporting using short section labels from Candidate Sections. Do not return empty arrays unless the question is unrelated to every candidate.';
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
        if (parsed.factIds.length === 0) {
          if (attempt === 0) {
            lastFailure = 'empty_selection';
            this.logger.warn(
              '[answer-plan-filter] model selected no sections (attempt 1/2); retry',
            );
            continue;
          }
          this.logger.warn(
            '[answer-plan-filter] model selected no sections; skip plan',
          );
          return { ok: false, reason: 'empty_selection' };
        }
        const coreIds = new Set(parsed.coreFactIds);
        const supportingIds = new Set(parsed.supportingFactIds);
        return {
          ok: true,
          facts: candidates
            .filter(
              (fact) =>
                coreIds.has(fact.factId) || supportingIds.has(fact.factId),
            )
            .map((fact) => ({
              factId: fact.factId,
              condition: fact.condition,
              conclusion: fact.conclusion,
              sourceSectionPath: fact.sourceSectionPath,
              priority: coreIds.has(fact.factId) ? 'core' : 'supporting',
            })),
        };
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
