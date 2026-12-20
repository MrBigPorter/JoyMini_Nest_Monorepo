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
export const ANSWER_PLAN_FILTER_VERSION = 'answer-plan-filter-v1';
export const ANSWER_PLAN_FILTER_MAX_CANDIDATES = 200;
export const ANSWER_PLAN_FILTER_MAX_SELECTED = 40;

const ANSWER_PLAN_FILTER_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    [
      'You select the facts that must be stated in a complete, accurate customer-support answer to the user question.',
      'Input:',
      '- The customer question.',
      '- Candidate facts from the knowledge base, each with a short label, condition, conclusion, and section.',
      'Selection rules:',
      '- Select every candidate fact needed to completely answer the question, including:',
      '  - all relevant steps and all alternative routes, channels, and entry points (do not select only the first one);',
      '  - all relevant table rows AND columns (do not select only one column);',
      '  - all outcome branches, statuses, conditions, and results (do not select only one outcome or one status);',
      '  - relevant timelines, notification methods, anonymity statements, guarantee/remedy/compensation consequences, and escalation/urgent-contact guidance when they directly answer the question.',
      '- When any fact from a section is selected, also select the other directly relevant facts in that same section that give its parallel steps, branches, outcomes, channels, or consequences; never select unrelated topics in that section.',
      '- For questions about guarantees, authenticity, eligibility, or safety, include both the guarantee or assurance statement itself (what is guaranteed and how it is ensured) and what happens when the condition is not met or the guarantee is violated (remedy, compensation, or reporting).',
      '- Skip facts unrelated to the question (other topics, other policies, other documents) and facts that merely add background.',
      '- Only select short labels that appear in the candidate list. Do not invent facts or labels.',
      '- If several granular facts together express one directly relevant point, select all of those granular facts.',
      'Output ONLY valid JSON with this exact shape:',
      '{{"selected":["F1","F2"]}}',
      'Use the bracketed short label (e.g. F1, F2) from Candidate Facts; do NOT copy long fact identifiers.',
      'No markdown, no code fences, no explanation.',
    ].join('\n'),
  ],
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

/** 候选事实短别名（F1、F2…），与覆盖校验器保持同一套解析习惯。 */
export function buildAnswerPlanFilterAliases(
  candidates: AnswerPlanFilterFact[],
): AnswerPlanFilterCandidateAlias[] {
  return candidates.map((fact, index) => ({
    alias: `F${index + 1}`,
    fact,
  }));
}

export function renderAnswerPlanFilterCandidates(
  candidates: AnswerPlanFilterFact[],
): string {
  const groups = new Map<string, string[]>();
  for (const { alias, fact } of buildAnswerPlanFilterAliases(candidates)) {
    const section = fact.sourceSectionPath?.trim() || 'Unsectioned';
    const lines = groups.get(section) ?? [];
    lines.push(
      `- [${alias}] Condition: ${fact.condition} | Conclusion: ${fact.conclusion}`,
    );
    groups.set(section, lines);
  }
  return [...groups.entries()]
    .map(([section, lines]) => `## Section: ${section}\n${lines.join('\n')}`)
    .join('\n');
}

export type AnswerPlanFilterParseResult =
  | { ok: true; factIds: string[] }
  | { ok: false; reason: string; retryable: boolean };

function stripCodeFence(raw: string): string {
  const trimmed = (raw ?? '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * 严格解析筛选输出。
 *
 * `selected` 必须是字符串数组，只能包含候选短别名或真实 factId，不允许重复或
 * 未知标识；返回按候选顺序排列的 factId。空数组合法，由调用方判定为降级。
 */
export function parseAnswerPlanFilterOutput(
  raw: string,
  candidates: AnswerPlanFilterFact[],
  maxSelected: number = ANSWER_PLAN_FILTER_MAX_SELECTED,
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

  const selectedRaw = (parsed as { selected?: unknown }).selected;
  if (!Array.isArray(selectedRaw)) {
    return {
      ok: false,
      reason: 'selected must be an array',
      retryable: true,
    };
  }

  const aliases = buildAnswerPlanFilterAliases(candidates);
  const aliasToFactId = new Map(aliases.map((a) => [a.alias, a.fact.factId]));
  const candidateIds = new Set(candidates.map((fact) => fact.factId));
  const selectedIds = new Set<string>();

  for (const item of selectedRaw) {
    if (typeof item !== 'string' || !item.trim()) {
      return {
        ok: false,
        reason: 'selected labels must be non-empty strings',
        retryable: true,
      };
    }
    const label = item.trim();
    const factId =
      aliasToFactId.get(label) ?? (candidateIds.has(label) ? label : undefined);
    if (!factId) {
      return {
        ok: false,
        reason: `unknown fact label: ${label}`,
        retryable: true,
      };
    }
    if (selectedIds.has(factId)) {
      return {
        ok: false,
        reason: `duplicate fact label: ${label}`,
        retryable: true,
      };
    }
    selectedIds.add(factId);
  }

  if (selectedIds.size > maxSelected) {
    return {
      ok: false,
      reason: `selected facts exceed limit (${selectedIds.size} > ${maxSelected})`,
      retryable: false,
    };
  }

  // 始终按候选顺序返回，保证计划顺序稳定、与模型输出顺序无关。
  const factIds = candidates
    .filter((fact) => selectedIds.has(fact.factId))
    .map((fact) => fact.factId);
  return { ok: true, factIds };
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
  | 'too_many_selected'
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
      'Your previous output was invalid. Return ONLY the strict JSON object described above, using short labels copied from Candidate Facts and no extra text.';
    const emptySelectionRetryDirective =
      'Your previous response selected no facts. Candidate facts are available; select every fact needed to answer the customer question using short labels from Candidate Facts. Do not return an empty array unless the question is unrelated to every candidate.';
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
              '[answer-plan-filter] model selected no facts (attempt 1/2); retry',
            );
            continue;
          }
          this.logger.warn(
            '[answer-plan-filter] model selected no facts; skip plan',
          );
          return { ok: false, reason: 'empty_selection' };
        }
        const selected = new Set(parsed.factIds);
        return {
          ok: true,
          facts: candidates
            .filter((fact) => selected.has(fact.factId))
            .map((fact) => ({
              factId: fact.factId,
              condition: fact.condition,
              conclusion: fact.conclusion,
              sourceSectionPath: fact.sourceSectionPath,
            })),
        };
      }

      lastFailure = parsed.retryable ? 'invalid_output' : 'too_many_selected';
      this.logger.warn(
        `[answer-plan-filter] invalid output (attempt ${attempt + 1}/2): ${parsed.reason}`,
      );
      if (!parsed.retryable) break;
    }

    return { ok: false, reason: lastFailure };
  }
}
