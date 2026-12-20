/**
 * 判官输入规范（Judge Input Spec）。
 *
 * 口径漂移的根因是「判官看什么」由调用方各自拼接：harness 一套、
 * 管理端调试一套。这里把来源挑选、截断与脱敏收进判官端点自身，
 * harness 只传原始字段（`sources` 或 `expectedDocIds/citedDocIds`）。
 *
 * v1 保留旧行为（不脱敏、按传入顺序截断），仅用于历史对照；
 * v2 是 `ai-eval-loop` 的正式口径：relatedness 排序 + 同一
 * `redactForJudge()` 处理 answer 与 sources；
 * v3 起来源只取文档 `activeVersion` 的 chunk（`getChunksByDocId`），
 * A 判定由 harness 传 `citedDocIds` 取全文，避免 1500 字符预览截断；
 * v4 把被引用文档也收窄到 citation 里的 `chunkId`（`getChunksByIds`），
 * golden 文档仍取全量 chunk，避免整篇文档挤占 8000 字预算；
 * v5 起 B（golden 一致/正确性）不再看文档正文：数据集登记了
 * `expectedAnswer` 时，判官只拿 `QUESTION / ANSWER / EXPECTED_ANSWER`，
 * 与 Langfuse correctness 模板对齐；未传预期答案的调用仍走 v4 的来源口径。
 * v6 起准确性判官改为证据感知：`EXPECTED_ANSWER` 仍是唯一 ground truth，
 * 另按角色附上 `REFERENCE_SOURCES`（golden 文档 chunk）与
 * `CITED_SOURCES`（回答实际引用 chunk），用于核验额外事实；golden 先占预算。
 * v7 沿用 v6 的输入段落与证据预算，配合 correctness-v3：知识库是唯一权威，
 * 预期答案降级为问题级参考与目标事实；版本号独立，避免与 v6 运行混同。
 * v8 配合 correctness-v4：判分范围只来自 REQUIRED_FACTS（factId、事实文本/
 * 条件结论与来源引用），判官输入不再包含 EXPECTED_ANSWER；证据角色与预算
 * 沿用 v6/v7，版本号与哈希独立。
 * v9 配合 correctness-v5：REQUIRED_FACTS 逐条标注 essentiality 并按
 * must_have 在前、supporting 在后分组；其余变量与证据预算沿用 v8。
 */

import { createHash } from 'node:crypto';
import { redactPiiText } from '@api/common/utils/pii-redaction';
import {
  BUILTIN_JUDGE_INPUT_MAPPING,
  BUILTIN_JUDGE_INPUT_MAPPING_V6,
  BUILTIN_JUDGE_INPUT_MAPPING_V7,
  BUILTIN_JUDGE_INPUT_MAPPING_V8,
  BUILTIN_JUDGE_INPUT_MAPPING_V9,
  type MappingVariable,
  type VariableMappingDefinition,
} from './variable-mapping.definitions';

export const JUDGE_INPUT_SPEC_VERSION = 'v7';

/** 允许显式切换 v1–v9 做对照；v8/v9 需显式指定，默认口径仍为 v7。 */
export type JudgeSpecVersion =
  | 'v1'
  | 'v2'
  | 'v3'
  | 'v4'
  | 'v5'
  | 'v6'
  | 'v7'
  | 'v8'
  | 'v9';

export function resolveJudgeSpecVersion(
  raw?: string | null,
  fallback: JudgeSpecVersion = JUDGE_INPUT_SPEC_VERSION,
): JudgeSpecVersion {
  const value = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (
    value === 'v1' ||
    value === 'v2' ||
    value === 'v3' ||
    value === 'v4' ||
    value === 'v5' ||
    value === 'v6' ||
    value === 'v7' ||
    value === 'v8' ||
    value === 'v9'
  ) {
    return value;
  }
  return fallback;
}

export const JUDGE_MAX_SOURCE_CHARS = 2000;
export const JUDGE_MAX_TOTAL_SOURCE_CHARS = 8000;
export const JUDGE_MAX_ANSWER_CHARS = 4000;
/** 预期答案在数据集侧的上限；输入侧兜底沿用同一预算。 */
export const JUDGE_MAX_EXPECTED_ANSWER_CHARS = 4000;

export interface JudgeSource {
  title?: string;
  docId?: string;
  /** 精确 chunk 标识；用于角色去重与输入审计。 */
  chunkId?: string;
  content: string;
  /** 调用方已有的相关度；没有时由 question/answer 词面重叠加权计算。 */
  score?: number;
}

export type JudgeEvidenceRole = 'golden' | 'cited';

/** REQUIRED_FACTS 条目：数据集 factText 形态，或运行时计划的 condition/conclusion 形态。 */
export interface JudgeRequiredFactSourceRef {
  documentVersionId?: string;
  docKey?: string;
  chunkId?: string;
  sectionPath?: string;
}

export type JudgeRequiredFactEssentiality = 'must_have' | 'supporting';

export interface JudgeRequiredFact {
  factId: string;
  factText?: string;
  condition?: string;
  conclusion?: string;
  /** v9：契约 v2 事实等级；缺失时 v9 显式失败，不推断默认等级。 */
  essentiality?: JudgeRequiredFactEssentiality;
  sourceRefs?: JudgeRequiredFactSourceRef[];
}

export interface JudgeInputOptions {
  question: string;
  answer: string;
  sources?: JudgeSource[];
  expectedDocIds?: string[];
  citedDocIds?: string[];
  /** v5：correctness 判定的参照物；存在时不再拼接任何文档正文。 */
  expectedAnswer?: string | null;
  /** v6：golden 文档 chunk（REFERENCE_SOURCES）。 */
  referenceSources?: JudgeSource[];
  /** v6：回答实际引用的 chunk（CITED_SOURCES）。 */
  citedSources?: JudgeSource[];
  /** v8：契约必答事实（REQUIRED_FACTS），判分范围唯一来源。 */
  requiredFacts?: JudgeRequiredFact[] | null;
  specVersion?: JudgeSpecVersion;
}

/**
 * 判官输入的预算截断情况。
 *
 * 只作测量限制标记：截断不改变判决、不参与 `judgeInputHash`，
 * 避免把「尺子没看到依据」误读成「回答错了」。
 */
export interface JudgeInputTruncation {
  /** 来源内容被单条预算截短的条数。 */
  truncatedSources: number;
  /** 因总量预算完全没有进入判官输入的来源条数。 */
  droppedSources: number;
  /** 回答因长度预算被截断。 */
  answerTruncated: boolean;
  /** v5：预期答案因长度预算被截断（数据侧应已限 4000，这里是兜底标记）。 */
  expectedAnswerTruncated?: boolean;
  /** v6：各角色进入判官输入的来源数。 */
  goldenSources?: number;
  citedSources?: number;
  /** v6：回答引用证据中解析失败/缺失的条数（不中断判定）。 */
  missingCitedSources?: number;
  /** v6：按角色拆分的截断/丢弃计数。 */
  truncatedGoldenSources?: number;
  droppedGoldenSources?: number;
  truncatedCitedSources?: number;
  droppedCitedSources?: number;
}

export interface JudgeInput {
  /** 最终送审文本（判官唯一依据）。 */
  input: string;
  /** 对送审文本做 sha256；同输入必同 hash。 */
  judgeInputHash: string;
  specVersion: JudgeSpecVersion;
  sourceCount: number;
  sourceDocIds: string[];
  /** 预算截断标记；不参与 hash。 */
  truncation: JudgeInputTruncation;
}

export type JudgeErrorKind =
  | 'auth'
  | 'rate_limit'
  | 'timeout'
  | 'network'
  | 'output_format'
  | 'policy'
  /** v6：golden 文档证据无法解析；显式失败，不静默降级。 */
  | 'evidence_unavailable'
  /** 没有可判的输入（本轮没来源）；不是判官失败，也不该算回答错误。 */
  | 'not_applicable';

/**
 * 判官视角的脱敏：与 trace/管理端共用 `redactPiiText`，
 * 保证同一邮箱在 answer 与 sources 里形态一致，不产生伪差异。
 */
export function redactForJudge(text: string | null | undefined): string {
  return redactPiiText(text) ?? '';
}

/** 与 `tools/eval/e2e/judge.mjs` 的 tokenize 同一规则：英文数字整词 + 单个 CJK 字。 */
function tokenize(text: string): string[] {
  return (
    String(text ?? '')
      .toLowerCase()
      .match(/[a-z0-9]+|[一-鿿]/g) ?? []
  );
}

/** 词面相关度：问题命中权重 2，回答命中权重 1。 */
export function chunkRelevance(
  question: string,
  answer: string,
  content: string,
): number {
  const questionTokens = new Set(tokenize(question));
  const answerTokens = new Set(tokenize(answer));
  const chunkTokens = new Set(tokenize(content));
  let score = 0;
  for (const token of questionTokens) if (chunkTokens.has(token)) score += 2;
  for (const token of answerTokens) if (chunkTokens.has(token)) score += 1;
  return score;
}

interface ScoredSource {
  source: JudgeSource;
  score: number;
  index: number;
  groupKey: string;
}

/**
 * 在预算内挑选来源。
 *
 * 先给每篇文档最相关的一条（多文档时保证覆盖），再按相关度填满；
 * 同分按原始顺序 tie-break，保证 `judgeInputHash` 不抖动。
 */
interface JudgeSourceSelection {
  sources: JudgeSource[];
  usedChars: number;
  truncation: Pick<JudgeInputTruncation, 'truncatedSources' | 'droppedSources'>;
}

function selectJudgeSourcesInternal(
  sources: JudgeSource[],
  {
    question = '',
    answer = '',
    totalBudget = JUDGE_MAX_TOTAL_SOURCE_CHARS,
  }: { question?: string; answer?: string; totalBudget?: number } = {},
): JudgeSourceSelection {
  const scored: ScoredSource[] = sources
    .map((source, index) => {
      const content = redactForJudge(source.content);
      return {
        source: {
          title: source.title,
          docId: source.docId,
          chunkId: source.chunkId,
          content,
        },
        score: Number.isFinite(source.score)
          ? Number(source.score)
          : chunkRelevance(question, answer, content),
        index,
        groupKey: String(source.docId ?? source.title ?? `#${index}`),
      };
    })
    .filter((item) => item.source.content.trim().length > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);

  const byGroup = new Map<string, ScoredSource[]>();
  for (const item of scored) {
    const list = byGroup.get(item.groupKey) ?? [];
    list.push(item);
    byGroup.set(item.groupKey, list);
  }

  const picked: ScoredSource[] = [];
  const seen = new Set<number>();
  // 第一轮：每组最相关的一条，按组首次出现顺序，避免结果依赖 Map 遍历偶然性。
  const groupOrder = [...byGroup.keys()].sort((a, b) => {
    const left = byGroup.get(a)![0].index;
    const right = byGroup.get(b)![0].index;
    return left - right;
  });
  for (const key of groupOrder) {
    const best = byGroup.get(key)![0];
    picked.push(best);
    seen.add(best.index);
  }
  // 第二轮：其余按相关度补满（去重同样按 index，不按 content 字符串比较）。
  for (const item of scored) {
    if (!seen.has(item.index)) picked.push(item);
  }

  let used = 0;
  let truncatedSources = 0;
  const output: JudgeSource[] = [];
  for (const item of picked) {
    if (used >= totalBudget) break;
    const budget = Math.min(JUDGE_MAX_SOURCE_CHARS, totalBudget - used);
    if (budget <= 0) break;
    const content = item.source.content.slice(0, budget);
    if (content.length === 0) continue;
    if (content.length < item.source.content.length) truncatedSources += 1;
    used += content.length;
    output.push({ ...item.source, content });
  }
  return {
    sources: output,
    usedChars: used,
    truncation: {
      truncatedSources,
      droppedSources: picked.length - output.length,
    },
  };
}

export function selectJudgeSources(
  sources: JudgeSource[],
  options: { question?: string; answer?: string } = {},
): JudgeSource[] {
  return selectJudgeSourcesInternal(sources, options).sources;
}

/** v1：旧行为——不脱敏、按传入顺序截断。 */
function buildV1Input({ question, answer, sources = [] }: JudgeInputOptions) {
  let totalSourceChars = 0;
  let truncatedSources = 0;
  let included = 0;
  const blocks: string[] = [];
  sources.forEach((source, i) => {
    if (totalSourceChars >= JUDGE_MAX_TOTAL_SOURCE_CHARS) return;
    const remaining = JUDGE_MAX_TOTAL_SOURCE_CHARS - totalSourceChars;
    const raw = String(source.content ?? '');
    const content = raw.slice(0, Math.min(JUDGE_MAX_SOURCE_CHARS, remaining));
    if (content.length < raw.length) truncatedSources += 1;
    totalSourceChars += content.length;
    included += 1;
    blocks.push(
      `[${i + 1}] ${source.title ?? ''} (${source.docId ?? ''})\n${content}`,
    );
  });
  const answerText = String(answer ?? '');
  return {
    input: [
      `QUESTION:\n${question}`,
      `ANSWER:\n${answerText.slice(0, JUDGE_MAX_ANSWER_CHARS)}`,
      `SOURCES:\n${blocks.join('\n\n---\n\n')}`,
    ].join('\n\n'),
    selectedSources: sources,
    truncation: {
      truncatedSources,
      droppedSources: sources.length - included,
      answerTruncated: answerText.length > JUDGE_MAX_ANSWER_CHARS,
    },
  };
}

/** v2/v3：answer 与 sources 同一脱敏；sources 由规范挑选与截断。 */
function buildV2Input({ question, answer, sources = [] }: JudgeInputOptions) {
  const selection = selectJudgeSourcesInternal(sources, { question, answer });
  const selectedSources = selection.sources;
  const redactedAnswer = redactForJudge(answer);
  const blocks = selectedSources.map(
    (source, i) =>
      `[${i + 1}] ${source.title ?? ''} (${source.docId ?? ''})\n${source.content}`,
  );
  return {
    input: [
      `QUESTION:\n${question}`,
      `ANSWER:\n${redactedAnswer.slice(0, JUDGE_MAX_ANSWER_CHARS)}`,
      `SOURCES:\n${blocks.join('\n\n---\n\n')}`,
    ].join('\n\n'),
    selectedSources,
    truncation: {
      ...selection.truncation,
      answerTruncated: redactedAnswer.length > JUDGE_MAX_ANSWER_CHARS,
    },
  };
}

/**
 * v5：正确性判定只对照预期答案，不拼文档正文。
 *
 * 与 Langfuse correctness 模板一致（query + output + ground_truth）；
 * sources 一律忽略，避免同一段知识既当「参照物」又当「依据」。
 */
function buildV5Input({ question, answer, expectedAnswer }: JudgeInputOptions) {
  const redactedAnswer = redactForJudge(answer);
  const redactedExpected = redactForJudge(expectedAnswer);
  return {
    input: [
      `QUESTION:\n${question}`,
      `ANSWER:\n${redactedAnswer.slice(0, JUDGE_MAX_ANSWER_CHARS)}`,
      `EXPECTED_ANSWER:\n${redactedExpected.slice(
        0,
        JUDGE_MAX_EXPECTED_ANSWER_CHARS,
      )}`,
    ].join('\n\n'),
    selectedSources: [] as JudgeSource[],
    truncation: {
      truncatedSources: 0,
      droppedSources: 0,
      answerTruncated: redactedAnswer.length > JUDGE_MAX_ANSWER_CHARS,
      expectedAnswerTruncated:
        redactedExpected.length > JUDGE_MAX_EXPECTED_ANSWER_CHARS,
    },
  };
}

/**
 * v6：证据感知的正确性输入。
 *
 * EXPECTED_ANSWER 仍是唯一 ground truth；golden 证据先占用来源预算，
 * cited 证据使用剩余预算。两条来源带稳定角色标识，便于判官与审计区分。
 */
function buildV6Input(options: JudgeInputOptions): {
  input: string;
  selectedSources: JudgeSource[];
  truncation: JudgeInputTruncation;
} {
  const {
    question,
    answer,
    expectedAnswer,
    referenceSources = [],
    citedSources = [],
  } = options;
  const redactedAnswer = redactForJudge(answer);
  const redactedExpected = redactForJudge(expectedAnswer);

  const chunkKey = (source: JudgeSource): string =>
    source.chunkId
      ? `chunk:${source.chunkId}`
      : `doc:${source.docId ?? ''}::${source.content}`;

  const goldenSelection = selectJudgeSourcesInternal(referenceSources, {
    question,
    answer,
  });
  const golden = goldenSelection.sources;
  const goldenKeys = new Set(golden.map(chunkKey));
  const goldenDocIds = new Set(
    golden
      .map((source) => source.docId)
      .filter((docId): docId is string => typeof docId === 'string'),
  );
  const citedCandidates = citedSources.filter((source) => {
    if (goldenKeys.has(chunkKey(source))) return false;
    // golden 文档按整篇进入输入，同文档的引用 chunk 不再重复占预算。
    if (source.docId && goldenDocIds.has(source.docId)) return false;
    return true;
  });
  const remainingBudget = Math.max(
    0,
    JUDGE_MAX_TOTAL_SOURCE_CHARS - goldenSelection.usedChars,
  );
  const citedSelection = selectJudgeSourcesInternal(citedCandidates, {
    question,
    answer,
    totalBudget: remainingBudget,
  });
  const cited = citedSelection.sources;

  const renderSource = (role: 'GOLDEN' | 'CITED', source: JudgeSource) => {
    const attrs = [
      source.docId ? `docId=${source.docId}` : null,
      source.chunkId ? `chunkId=${source.chunkId}` : null,
    ].filter(Boolean);
    const label = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
    return `[${role}${label}]\n${source.content}`;
  };
  const blocks = [
    `QUESTION:\n${question}`,
    `ANSWER:\n${redactedAnswer.slice(0, JUDGE_MAX_ANSWER_CHARS)}`,
    `EXPECTED_ANSWER:\n${redactedExpected.slice(
      0,
      JUDGE_MAX_EXPECTED_ANSWER_CHARS,
    )}`,
  ];
  if (golden.length > 0) {
    blocks.push(
      `REFERENCE_SOURCES:\n${golden
        .map((source) => renderSource('GOLDEN', source))
        .join('\n\n---\n\n')}`,
    );
  }
  if (cited.length > 0) {
    blocks.push(
      `CITED_SOURCES:\n${cited
        .map((source) => renderSource('CITED', source))
        .join('\n\n---\n\n')}`,
    );
  }

  const selectedSources = [...golden, ...cited];
  return {
    input: blocks.join('\n\n'),
    selectedSources,
    truncation: {
      truncatedSources:
        goldenSelection.truncation.truncatedSources +
        citedSelection.truncation.truncatedSources,
      droppedSources:
        goldenSelection.truncation.droppedSources +
        citedSelection.truncation.droppedSources,
      answerTruncated: redactedAnswer.length > JUDGE_MAX_ANSWER_CHARS,
      expectedAnswerTruncated:
        redactedExpected.length > JUDGE_MAX_EXPECTED_ANSWER_CHARS,
      goldenSources: golden.length,
      citedSources: cited.length,
      truncatedGoldenSources: goldenSelection.truncation.truncatedSources,
      droppedGoldenSources: goldenSelection.truncation.droppedSources,
      truncatedCitedSources: citedSelection.truncation.truncatedSources,
      droppedCitedSources: citedSelection.truncation.droppedSources,
    },
  };
}

const REQUIRED_FACT_REF_FIELDS = [
  'documentVersionId',
  'docKey',
  'chunkId',
  'sectionPath',
] as const;

/** 逐条渲染 v8 的 REQUIRED_FACTS 块；顺序与条目顺序一致，字段稳定。 */
export function renderRequiredFactsForJudge(
  requiredFacts: JudgeRequiredFact[],
): string {
  return requiredFacts
    .map((fact) => {
      const lines: string[] = [`- [${redactForJudge(fact.factId)}]`];
      if (
        typeof fact.condition === 'string' ||
        typeof fact.conclusion === 'string'
      ) {
        if (typeof fact.condition === 'string' && fact.condition.trim()) {
          lines.push(`  Condition: ${redactForJudge(fact.condition)}`);
        }
        if (typeof fact.conclusion === 'string' && fact.conclusion.trim()) {
          lines.push(`  Conclusion: ${redactForJudge(fact.conclusion)}`);
        }
        if (typeof fact.factText === 'string' && fact.factText.trim()) {
          lines.push(`  Fact: ${redactForJudge(fact.factText)}`);
        }
      } else if (typeof fact.factText === 'string' && fact.factText.trim()) {
        lines.push(`  Fact: ${redactForJudge(fact.factText)}`);
      }
      const refs = Array.isArray(fact.sourceRefs) ? fact.sourceRefs : [];
      const renderedRefs = refs
        .map((ref) => {
          if (!ref || typeof ref !== 'object') return '';
          return REQUIRED_FACT_REF_FIELDS.map((field) => {
            const raw = (ref as Record<string, unknown>)[field];
            if (typeof raw !== 'string' || !raw.trim()) return '';
            return `${field}=${redactForJudge(raw)}`;
          })
            .filter(Boolean)
            .join(' ');
        })
        .filter(Boolean);
      if (renderedRefs.length > 0) {
        lines.push(`  Source refs: ${renderedRefs.join('; ')}`);
      }
      return lines.join('\n');
    })
    .join('\n');
}

/**
 * v8：契约必答事实输入。
 *
 * 判官只按 REQUIRED_FACTS 判定范围，输入不含 EXPECTED_ANSWER；
 * 证据角色（REFERENCE_SOURCES / CITED_SOURCES）与预算沿用 v6/v7。
 */
function buildV8Input(options: JudgeInputOptions): {
  input: string;
  selectedSources: JudgeSource[];
  truncation: JudgeInputTruncation;
} {
  const {
    question,
    answer,
    referenceSources = [],
    citedSources = [],
    requiredFacts,
  } = options;
  if (!Array.isArray(requiredFacts) || requiredFacts.length === 0) {
    throw new JudgeMappingError(
      'REQUIRED_FACTS',
      '变量 REQUIRED_FACTS 缺少必填值：requiredFacts 不能为空',
    );
  }
  const redactedAnswer = redactForJudge(answer);

  const chunkKey = (source: JudgeSource): string =>
    source.chunkId
      ? `chunk:${source.chunkId}`
      : `doc:${source.docId ?? ''}::${source.content}`;

  const goldenSelection = selectJudgeSourcesInternal(referenceSources, {
    question,
    answer,
  });
  const golden = goldenSelection.sources;
  const goldenKeys = new Set(golden.map(chunkKey));
  const goldenDocIds = new Set(
    golden
      .map((source) => source.docId)
      .filter((docId): docId is string => typeof docId === 'string'),
  );
  const citedCandidates = citedSources.filter((source) => {
    if (goldenKeys.has(chunkKey(source))) return false;
    if (source.docId && goldenDocIds.has(source.docId)) return false;
    return true;
  });
  const remainingBudget = Math.max(
    0,
    JUDGE_MAX_TOTAL_SOURCE_CHARS - goldenSelection.usedChars,
  );
  const citedSelection = selectJudgeSourcesInternal(citedCandidates, {
    question,
    answer,
    totalBudget: remainingBudget,
  });
  const cited = citedSelection.sources;

  const renderSource = (role: 'GOLDEN' | 'CITED', source: JudgeSource) => {
    const attrs = [
      source.docId ? `docId=${source.docId}` : null,
      source.chunkId ? `chunkId=${source.chunkId}` : null,
    ].filter(Boolean);
    const label = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
    return `[${role}${label}]\n${source.content}`;
  };
  const blocks = [
    `QUESTION:\n${question}`,
    `ANSWER:\n${redactedAnswer.slice(0, JUDGE_MAX_ANSWER_CHARS)}`,
    `REQUIRED_FACTS:\n${renderRequiredFactsForJudge(requiredFacts)}`,
  ];
  if (golden.length > 0) {
    blocks.push(
      `REFERENCE_SOURCES:\n${golden
        .map((source) => renderSource('GOLDEN', source))
        .join('\n\n---\n\n')}`,
    );
  }
  if (cited.length > 0) {
    blocks.push(
      `CITED_SOURCES:\n${cited
        .map((source) => renderSource('CITED', source))
        .join('\n\n---\n\n')}`,
    );
  }

  return {
    input: blocks.join('\n\n'),
    selectedSources: [...golden, ...cited],
    truncation: {
      truncatedSources:
        goldenSelection.truncation.truncatedSources +
        citedSelection.truncation.truncatedSources,
      droppedSources:
        goldenSelection.truncation.droppedSources +
        citedSelection.truncation.droppedSources,
      answerTruncated: redactedAnswer.length > JUDGE_MAX_ANSWER_CHARS,
      goldenSources: golden.length,
      citedSources: cited.length,
      truncatedGoldenSources: goldenSelection.truncation.truncatedSources,
      droppedGoldenSources: goldenSelection.truncation.droppedSources,
      truncatedCitedSources: citedSelection.truncation.truncatedSources,
      droppedCitedSources: citedSelection.truncation.droppedSources,
    },
  };
}

/** v9 REQUIRED_FACTS 渲染：逐条标注 essentiality，must_have 组在前、supporting 组在后。 */
export function renderRequiredFactsV9ForJudge(
  requiredFacts: JudgeRequiredFact[],
): string {
  const mustHave: JudgeRequiredFact[] = [];
  const supporting: JudgeRequiredFact[] = [];
  for (const fact of requiredFacts) {
    if (fact.essentiality !== 'must_have' && fact.essentiality !== 'supporting') {
      throw new JudgeMappingError(
        'REQUIRED_FACTS',
        `变量 REQUIRED_FACTS 的事实 ${redactForJudge(fact.factId) || '(缺少 factId)'} 缺少合法 essentiality（must_have/supporting），v9 不推断默认等级`,
      );
    }
    if (fact.essentiality === 'must_have') mustHave.push(fact);
    else supporting.push(fact);
  }
  if (mustHave.length === 0) {
    throw new JudgeMappingError(
      'REQUIRED_FACTS',
      '变量 REQUIRED_FACTS 至少需要一条 essentiality=must_have 的事实',
    );
  }

  const renderFact = (fact: JudgeRequiredFact): string => {
    const lines: string[] = [
      `- [${redactForJudge(fact.factId)}] essentiality=${fact.essentiality}`,
    ];
    if (
      typeof fact.condition === 'string' ||
      typeof fact.conclusion === 'string'
    ) {
      if (typeof fact.condition === 'string' && fact.condition.trim()) {
        lines.push(`  Condition: ${redactForJudge(fact.condition)}`);
      }
      if (typeof fact.conclusion === 'string' && fact.conclusion.trim()) {
        lines.push(`  Conclusion: ${redactForJudge(fact.conclusion)}`);
      }
      if (typeof fact.factText === 'string' && fact.factText.trim()) {
        lines.push(`  Fact: ${redactForJudge(fact.factText)}`);
      }
    } else if (typeof fact.factText === 'string' && fact.factText.trim()) {
      lines.push(`  Fact: ${redactForJudge(fact.factText)}`);
    }
    const refs = Array.isArray(fact.sourceRefs) ? fact.sourceRefs : [];
    const renderedRefs = refs
      .map((ref) => {
        if (!ref || typeof ref !== 'object') return '';
        return REQUIRED_FACT_REF_FIELDS.map((field) => {
          const raw = (ref as Record<string, unknown>)[field];
          if (typeof raw !== 'string' || !raw.trim()) return '';
          return `${field}=${redactForJudge(raw)}`;
        })
          .filter(Boolean)
          .join(' ');
      })
      .filter(Boolean);
    if (renderedRefs.length > 0) {
      lines.push(`  Source refs: ${renderedRefs.join('; ')}`);
    }
    return lines.join('\n');
  };

  const sections: string[] = [
    `MUST_HAVE:\n${mustHave.map(renderFact).join('\n')}`,
  ];
  if (supporting.length > 0) {
    sections.push(`SUPPORTING:\n${supporting.map(renderFact).join('\n')}`);
  }
  return sections.join('\n');
}

/**
 * v9：契约必答事实输入（带 essentiality 分组）。
 *
 * 变量仍为 QUESTION / ANSWER / REQUIRED_FACTS / 证据角色；
 * REQUIRED_FACTS 按 must_have 在前、supporting 在后分组，组内保持输入顺序。
 */
function buildV9Input(options: JudgeInputOptions): {
  input: string;
  selectedSources: JudgeSource[];
  truncation: JudgeInputTruncation;
} {
  const {
    question,
    answer,
    referenceSources = [],
    citedSources = [],
    requiredFacts,
  } = options;
  if (!Array.isArray(requiredFacts) || requiredFacts.length === 0) {
    throw new JudgeMappingError(
      'REQUIRED_FACTS',
      '变量 REQUIRED_FACTS 缺少必填值：requiredFacts 不能为空',
    );
  }
  const redactedAnswer = redactForJudge(answer);
  const renderedRequiredFacts = renderRequiredFactsV9ForJudge(requiredFacts);

  const chunkKey = (source: JudgeSource): string =>
    source.chunkId
      ? `chunk:${source.chunkId}`
      : `doc:${source.docId ?? ''}::${source.content}`;

  const goldenSelection = selectJudgeSourcesInternal(referenceSources, {
    question,
    answer,
  });
  const golden = goldenSelection.sources;
  const goldenKeys = new Set(golden.map(chunkKey));
  const goldenDocIds = new Set(
    golden
      .map((source) => source.docId)
      .filter((docId): docId is string => typeof docId === 'string'),
  );
  const citedCandidates = citedSources.filter((source) => {
    if (goldenKeys.has(chunkKey(source))) return false;
    if (source.docId && goldenDocIds.has(source.docId)) return false;
    return true;
  });
  const remainingBudget = Math.max(
    0,
    JUDGE_MAX_TOTAL_SOURCE_CHARS - goldenSelection.usedChars,
  );
  const citedSelection = selectJudgeSourcesInternal(citedCandidates, {
    question,
    answer,
    totalBudget: remainingBudget,
  });
  const cited = citedSelection.sources;

  const renderSource = (role: 'GOLDEN' | 'CITED', source: JudgeSource) => {
    const attrs = [
      source.docId ? `docId=${source.docId}` : null,
      source.chunkId ? `chunkId=${source.chunkId}` : null,
    ].filter(Boolean);
    const label = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
    return `[${role}${label}]\n${source.content}`;
  };
  const blocks = [
    `QUESTION:\n${question}`,
    `ANSWER:\n${redactedAnswer.slice(0, JUDGE_MAX_ANSWER_CHARS)}`,
    `REQUIRED_FACTS:\n${renderedRequiredFacts}`,
  ];
  if (golden.length > 0) {
    blocks.push(
      `REFERENCE_SOURCES:\n${golden
        .map((source) => renderSource('GOLDEN', source))
        .join('\n\n---\n\n')}`,
    );
  }
  if (cited.length > 0) {
    blocks.push(
      `CITED_SOURCES:\n${cited
        .map((source) => renderSource('CITED', source))
        .join('\n\n---\n\n')}`,
    );
  }

  return {
    input: blocks.join('\n\n'),
    selectedSources: [...golden, ...cited],
    truncation: {
      truncatedSources:
        goldenSelection.truncation.truncatedSources +
        citedSelection.truncation.truncatedSources,
      droppedSources:
        goldenSelection.truncation.droppedSources +
        citedSelection.truncation.droppedSources,
      answerTruncated: redactedAnswer.length > JUDGE_MAX_ANSWER_CHARS,
      goldenSources: golden.length,
      citedSources: cited.length,
      truncatedGoldenSources: goldenSelection.truncation.truncatedSources,
      droppedGoldenSources: goldenSelection.truncation.droppedSources,
      truncatedCitedSources: citedSelection.truncation.truncatedSources,
      droppedCitedSources: citedSelection.truncation.droppedSources,
    },
  };
}

export function hashJudgeInput(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * v7 与 v6 送审文本逐字相同，但版本标识必须可区分：v7 哈希带版本前缀，
 * 旧 v1–v6 哈希保持原算法不变，历史 `judgeInputHash` 可重放。
 */
function judgeInputHashFor(
  specVersion: JudgeSpecVersion,
  input: string,
): string {
  if (specVersion === 'v7') return hashJudgeInput(`v7\n${input}`);
  if (specVersion === 'v8') return hashJudgeInput(`v8\n${input}`);
  if (specVersion === 'v9') return hashJudgeInput(`v9\n${input}`);
  return hashJudgeInput(input);
}

/** 变量映射结构非法。服务层转成 400，不把内部错误直接暴露给调用方。 */
export class JudgeMappingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JudgeMappingValidationError';
  }
}

/** 必填变量取不到值。错误信息带变量名，方便直接定位映射声明。 */
export class JudgeMappingError extends Error {
  constructor(
    readonly templateVariable: string,
    message: string,
  ) {
    super(message);
    this.name = 'JudgeMappingError';
  }
}

const MAPPING_SOURCES = new Set(['case', 'result']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 校验并规范化映射 DSL。
 *
 * 只接受 `{ variables: [{ templateVariable, source, column, jsonSelector?, required }] }`；
 * 未知字段忽略，字段顺序保留（拼块顺序由声明顺序决定）。
 */
export function normalizeVariableMapping(
  raw: unknown,
): VariableMappingDefinition {
  if (!isRecord(raw)) {
    throw new JudgeMappingValidationError('变量映射必须是对象');
  }
  const variables = raw.variables;
  if (!Array.isArray(variables) || variables.length === 0) {
    throw new JudgeMappingValidationError(
      '变量映射必须包含非空 variables 数组',
    );
  }
  const seen = new Set<string>();
  const rawSpecVersion = raw.specVersion;
  if (
    rawSpecVersion !== undefined &&
    rawSpecVersion !== 'v6' &&
    rawSpecVersion !== 'v7' &&
    rawSpecVersion !== 'v8' &&
    rawSpecVersion !== 'v9'
  ) {
    throw new JudgeMappingValidationError(
      'specVersion 必须是 v6、v7、v8 或 v9（可省略）',
    );
  }
  return {
    ...(rawSpecVersion ? { specVersion: rawSpecVersion } : {}),
    variables: variables.map((item, index) => {
      const label = `variables[${index}]`;
      if (!isRecord(item)) {
        throw new JudgeMappingValidationError(`${label} 必须是对象`);
      }
      const templateVariable = String(item.templateVariable ?? '').trim();
      if (!templateVariable) {
        throw new JudgeMappingValidationError(
          `${label}.templateVariable 不能为空`,
        );
      }
      if (seen.has(templateVariable)) {
        throw new JudgeMappingValidationError(
          `templateVariable "${templateVariable}" 重复`,
        );
      }
      seen.add(templateVariable);

      const source = String(item.source ?? '');
      if (!MAPPING_SOURCES.has(source)) {
        throw new JudgeMappingValidationError(
          `${label}.source 必须是 case 或 result`,
        );
      }
      const column = String(item.column ?? '').trim();
      if (!column) {
        throw new JudgeMappingValidationError(`${label}.column 不能为空`);
      }
      const jsonSelector =
        item.jsonSelector === undefined || item.jsonSelector === null
          ? undefined
          : String(item.jsonSelector).trim() || undefined;
      const required = item.required;
      if (typeof required !== 'boolean') {
        throw new JudgeMappingValidationError(`${label}.required 必须是布尔值`);
      }
      return {
        templateVariable,
        source: source as MappingVariable['source'],
        column,
        ...(jsonSelector ? { jsonSelector } : {}),
        required,
      };
    }),
  };
}

function isBuiltinV5Mapping(definition: VariableMappingDefinition): boolean {
  return (
    JSON.stringify(definition) === JSON.stringify(BUILTIN_JUDGE_INPUT_MAPPING)
  );
}

function isBuiltinV6Mapping(definition: VariableMappingDefinition): boolean {
  return (
    JSON.stringify(definition) ===
    JSON.stringify(BUILTIN_JUDGE_INPUT_MAPPING_V6)
  );
}

function isBuiltinV7Mapping(definition: VariableMappingDefinition): boolean {
  return (
    JSON.stringify(definition) ===
    JSON.stringify(BUILTIN_JUDGE_INPUT_MAPPING_V7)
  );
}

function isBuiltinV8Mapping(definition: VariableMappingDefinition): boolean {
  return (
    JSON.stringify(definition) ===
    JSON.stringify(BUILTIN_JUDGE_INPUT_MAPPING_V8)
  );
}

function isBuiltinV9Mapping(definition: VariableMappingDefinition): boolean {
  return (
    JSON.stringify(definition) ===
    JSON.stringify(BUILTIN_JUDGE_INPUT_MAPPING_V9)
  );
}

/** 判断一个尚未归一化的映射是否为内置 v7 映射（内部证据装配入口）。 */
export function isV7JudgeInputMapping(raw: unknown): boolean {
  try {
    return isBuiltinV7Mapping(normalizeVariableMapping(raw));
  } catch {
    return false;
  }
}

/** 判断一个尚未归一化的映射是否为内置 v8 映射（REQUIRED_FACTS 口径入口）。 */
export function isV8JudgeInputMapping(raw: unknown): boolean {
  try {
    return isBuiltinV8Mapping(normalizeVariableMapping(raw));
  } catch {
    return false;
  }
}

/** 判断一个尚未归一化的映射是否为内置 v9 映射（带 essentiality 的 REQUIRED_FACTS 口径入口）。 */
export function isV9JudgeInputMapping(raw: unknown): boolean {
  try {
    return isBuiltinV9Mapping(normalizeVariableMapping(raw));
  } catch {
    return false;
  }
}

/** 判断映射是否为需要装配 golden/cited 角色证据的 v6/v7/v8/v9 内置映射。 */
export function isEvidenceJudgeInputMapping(raw: unknown): boolean {
  try {
    const definition = normalizeVariableMapping(raw);
    return (
      isBuiltinV6Mapping(definition) ||
      isBuiltinV7Mapping(definition) ||
      isBuiltinV8Mapping(definition) ||
      isBuiltinV9Mapping(definition)
    );
  } catch {
    return false;
  }
}

/** 判断一个尚未归一化的映射是否为内置 v6 映射（内部证据装配入口）。 */
export function isV6JudgeInputMapping(raw: unknown): boolean {
  try {
    return isBuiltinV6Mapping(normalizeVariableMapping(raw));
  } catch {
    return false;
  }
}

function evidenceSourcesFromValue(value: unknown): JudgeSource[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is JudgeSource =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as JudgeSource).content === 'string',
    )
    .map((item) => ({ ...item }));
}

function toJudgeInput(
  built: {
    input: string;
    selectedSources: JudgeSource[];
    truncation: JudgeInputTruncation;
  },
  specVersion: JudgeSpecVersion,
): JudgeInput {
  return {
    input: built.input,
    judgeInputHash: judgeInputHashFor(specVersion, built.input),
    specVersion,
    sourceCount: built.selectedSources.length,
    sourceDocIds: built.selectedSources
      .map((source) => source.docId)
      .filter((docId): docId is string => typeof docId === 'string'),
    truncation: built.truncation,
  };
}

/** 对字段值再做点号路径取值；字符串会先尝试按 JSON 解析。 */
function selectJsonPath(value: unknown, selector: string): unknown {
  let current: unknown = value;
  if (typeof current === 'string') {
    try {
      current = JSON.parse(current);
    } catch {
      return undefined;
    }
  }
  for (const segment of selector.split('.')) {
    if (!segment) continue;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
      continue;
    }
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function resolveMappingValue(
  variable: MappingVariable,
  inputs: JudgeMappingInputs,
): unknown {
  const bag = variable.source === 'result' ? inputs.result : inputs.case;
  const raw = bag?.[variable.column];
  return variable.jsonSelector
    ? selectJsonPath(raw, variable.jsonSelector)
    : raw;
}

function mappingValueToString(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** 通用路径每个模板变量的单块上限；内置 v5 路径仍走原有 4000 常量。 */
export const JUDGE_MAX_MAPPED_VARIABLE_CHARS = JUDGE_MAX_EXPECTED_ANSWER_CHARS;

export interface JudgeMappingInputs {
  /** 数据集用例字段（case.question / case.expectedAnswer）。 */
  case: Record<string, unknown>;
  /** 本次回答结果字段（result.answer）。 */
  result: Record<string, unknown>;
  /** 内置映射在没有预期答案时回退到来源判定，沿用调用方解析好的来源。 */
  sources?: JudgeSource[];
  expectedDocIds?: string[];
  citedDocIds?: string[];
}

/**
 * 按变量映射装配判官输入。
 *
 * 内置 v5 映射直接复用 `buildV5Input`，保证脱敏、截断与字段顺序逐字节
 * 与现有 `buildJudgeInput` 一致；自定义映射按声明顺序拼块，所有变量
 * 统一脱敏并按单块预算截断。
 *
 * 必填变量缺失（null/undefined/空字符串）时抛 `JudgeMappingError`，
 * 错误信息指出变量名与来源字段；不会静默拼空串。
 */
export function buildJudgeInputFromMapping(
  rawMapping: unknown,
  inputs: JudgeMappingInputs,
): JudgeInput {
  const definition = normalizeVariableMapping(rawMapping);
  const values = definition.variables.map((variable) => {
    const value = resolveMappingValue(variable, inputs);
    const text = mappingValueToString(value);
    if (variable.required && text.trim().length === 0) {
      throw new JudgeMappingError(
        variable.templateVariable,
        `变量 ${variable.templateVariable} 缺少必填值：${variable.source}.${
          variable.column
        }${variable.jsonSelector ? `.${variable.jsonSelector}` : ''}`,
      );
    }
    return { variable, text };
  });

  if (isBuiltinV5Mapping(definition)) {
    const byName = new Map(
      values.map((item) => [item.variable.templateVariable, item.text]),
    );
    const question = byName.get('QUESTION') ?? '';
    const answer = byName.get('ANSWER') ?? '';
    const expectedAnswer = byName.get('EXPECTED_ANSWER') ?? '';
    // 负例没有预期答案：与 buildJudgeInput 一样回退到来源判定，保持逐字节一致。
    if (expectedAnswer.trim().length === 0) {
      return buildJudgeInput({
        question,
        answer,
        sources: inputs.sources,
        expectedDocIds: inputs.expectedDocIds,
        citedDocIds: inputs.citedDocIds,
        specVersion: 'v5',
      });
    }
    const built = buildV5Input({
      question,
      answer,
      expectedAnswer,
    });
    return {
      input: built.input,
      judgeInputHash: hashJudgeInput(built.input),
      specVersion: 'v5',
      sourceCount: 0,
      sourceDocIds: [],
      truncation: built.truncation,
    };
  }

  if (isBuiltinV8Mapping(definition)) {
    const byName = new Map(
      values.map((item) => [item.variable.templateVariable, item.text]),
    );
    const question = byName.get('QUESTION') ?? '';
    const answer = byName.get('ANSWER') ?? '';
    let requiredFactsRaw = inputs.case?.requiredFacts;
    if (typeof requiredFactsRaw === 'string') {
      try {
        requiredFactsRaw = JSON.parse(requiredFactsRaw);
      } catch {
        requiredFactsRaw = undefined;
      }
    }
    let requiredFacts: JudgeRequiredFact[] = [];
    if (Array.isArray(requiredFactsRaw)) {
      requiredFacts = requiredFactsRaw as JudgeRequiredFact[];
    } else {
      try {
        const parsed = JSON.parse(byName.get('REQUIRED_FACTS') ?? '[]');
        if (Array.isArray(parsed)) {
          requiredFacts = parsed as JudgeRequiredFact[];
        }
      } catch {
        requiredFacts = [];
      }
    }
    const built = buildV8Input({
      question,
      answer,
      requiredFacts,
      referenceSources: evidenceSourcesFromValue(
        inputs.result?.referenceSources,
      ),
      citedSources: evidenceSourcesFromValue(inputs.result?.citedSources),
    });
    const missing = Number(inputs.result?.missingCitedSources);
    if (Number.isFinite(missing) && missing > 0) {
      built.truncation.missingCitedSources = missing;
    }
    return toJudgeInput(built, 'v8');
  }

  if (isBuiltinV9Mapping(definition)) {
    const byName = new Map(
      values.map((item) => [item.variable.templateVariable, item.text]),
    );
    const question = byName.get('QUESTION') ?? '';
    const answer = byName.get('ANSWER') ?? '';
    let requiredFactsRaw = inputs.case?.requiredFacts;
    if (typeof requiredFactsRaw === 'string') {
      try {
        requiredFactsRaw = JSON.parse(requiredFactsRaw);
      } catch {
        requiredFactsRaw = undefined;
      }
    }
    let requiredFacts: JudgeRequiredFact[] = [];
    if (Array.isArray(requiredFactsRaw)) {
      requiredFacts = requiredFactsRaw as JudgeRequiredFact[];
    } else {
      try {
        const parsed = JSON.parse(byName.get('REQUIRED_FACTS') ?? '[]');
        if (Array.isArray(parsed)) {
          requiredFacts = parsed as JudgeRequiredFact[];
        }
      } catch {
        requiredFacts = [];
      }
    }
    const built = buildV9Input({
      question,
      answer,
      requiredFacts,
      referenceSources: evidenceSourcesFromValue(
        inputs.result?.referenceSources,
      ),
      citedSources: evidenceSourcesFromValue(inputs.result?.citedSources),
    });
    const missing = Number(inputs.result?.missingCitedSources);
    if (Number.isFinite(missing) && missing > 0) {
      built.truncation.missingCitedSources = missing;
    }
    return toJudgeInput(built, 'v9');
  }

  if (isBuiltinV6Mapping(definition) || isBuiltinV7Mapping(definition)) {
    const specVersion: JudgeSpecVersion = isBuiltinV7Mapping(definition)
      ? 'v7'
      : 'v6';
    const byName = new Map(
      values.map((item) => [item.variable.templateVariable, item.text]),
    );
    const question = byName.get('QUESTION') ?? '';
    const answer = byName.get('ANSWER') ?? '';
    const expectedAnswer = byName.get('EXPECTED_ANSWER') ?? '';
    const built = buildV6Input({
      question,
      answer,
      expectedAnswer,
      referenceSources: evidenceSourcesFromValue(
        inputs.result?.referenceSources,
      ),
      citedSources: evidenceSourcesFromValue(inputs.result?.citedSources),
    });
    // 缺失引用证据数由内部证据装配器写入 result.missingCitedSources。
    const missing = Number(inputs.result?.missingCitedSources);
    if (Number.isFinite(missing) && missing > 0) {
      built.truncation.missingCitedSources = missing;
    }
    return toJudgeInput(built, specVersion);
  }

  let truncated = false;
  const blocks = values.map(({ variable, text }) => {
    const redacted = redactForJudge(text);
    if (redacted.length > JUDGE_MAX_MAPPED_VARIABLE_CHARS) truncated = true;
    const content = redacted.slice(0, JUDGE_MAX_MAPPED_VARIABLE_CHARS);
    return `${variable.templateVariable}:\n${content}`;
  });
  const input = blocks.join('\n\n');
  return {
    input,
    judgeInputHash: hashJudgeInput(input),
    specVersion: 'v5',
    sourceCount: 0,
    sourceDocIds: [],
    truncation: {
      truncatedSources: 0,
      droppedSources: 0,
      answerTruncated: truncated,
    },
  };
}

/**
 * 生成判官输入。`sources` 应由服务端解析（传了 sources 用传入的；
 * 只有 docId 时先按 docId 取 chunk），本函数只负责口径。
 */
export function buildJudgeInput(options: JudgeInputOptions): JudgeInput {
  const specVersion = resolveJudgeSpecVersion(options.specVersion);
  const hasExpectedAnswer =
    typeof options.expectedAnswer === 'string' &&
    options.expectedAnswer.trim().length > 0;
  // v5 只在确实有预期答案时改口径：没登记的用例仍按来源判定，
  // 避免「没参照物」被当成「没有来源可判」的 not_applicable。
  const built =
    specVersion === 'v1'
      ? buildV1Input(options)
      : specVersion === 'v8'
        ? buildV8Input(options)
        : specVersion === 'v9'
          ? buildV9Input(options)
          : specVersion === 'v5' && hasExpectedAnswer
          ? buildV5Input(options)
          : (specVersion === 'v6' || specVersion === 'v7') && hasExpectedAnswer
            ? buildV6Input(options)
            : buildV2Input(options);
  return {
    input: built.input,
    judgeInputHash: judgeInputHashFor(specVersion, built.input),
    specVersion,
    sourceCount: built.selectedSources.length,
    truncation: built.truncation,
    sourceDocIds: built.selectedSources
      .map((source) => source.docId)
      .filter((docId): docId is string => typeof docId === 'string'),
  };
}

/** 判官要取 chunk 的 docId：expected 优先、去重、限流。 */
export function resolveJudgeDocIds(
  expectedDocIds: string[] = [],
  citedDocIds: string[] = [],
  max = 10,
): string[] {
  const docIds: string[] = [];
  for (const docId of [...expectedDocIds, ...citedDocIds]) {
    if (typeof docId !== 'string' || docId.length === 0) continue;
    if (docIds.includes(docId)) continue;
    docIds.push(docId);
    if (docIds.length >= max) break;
  }
  return docIds;
}

/** broad 文档模式下 citation 的 chunkId 形态：`doc:<documentId>`。 */
export const DOCUMENT_CHUNK_PREFIX = 'doc:';

/** 判官要精确取的 chunkId：去重、限流（一次判官调用最多 20 条）。 */
export function resolveJudgeChunkIds(
  citedChunkIds: string[] = [],
  max = 20,
): string[] {
  const chunkIds: string[] = [];
  for (const chunkId of citedChunkIds) {
    if (typeof chunkId !== 'string' || chunkId.length === 0) continue;
    if (chunkIds.includes(chunkId)) continue;
    chunkIds.push(chunkId);
    if (chunkIds.length >= max) break;
  }
  return chunkIds;
}

/**
 * 判官失败归类。判定端点目前只拿到自由文本错误，按最保守的规则归档；
 * 分不出来的一律 `output_format`，不拿错误分类去解释别的问题。
 */
export function classifyJudgeError(error: unknown): JudgeErrorKind {
  const parts: string[] = [];
  if (typeof error === 'string') {
    parts.push(error);
  } else if (error && typeof error === 'object') {
    const err = error as {
      message?: unknown;
      code?: unknown;
      status?: unknown;
      response?: { status?: unknown };
    };
    for (const value of [
      err.message,
      err.code,
      err.status,
      err.response?.status,
    ]) {
      if (value !== undefined && value !== null) parts.push(String(value));
    }
  }
  const text = parts.join(' ').toLowerCase();
  if (/rate.?limit|429|too many requests|quota/.test(text)) return 'rate_limit';
  if (/timeout|timed out|etimedout|aborted|aborterror/.test(text))
    return 'timeout';
  if (/auth|401|403|unauthori|forbidden|invalid api key/.test(text))
    return 'auth';
  if (/policy|content.?filter|safety|blocked|moderation/.test(text))
    return 'policy';
  // 网络不可达与 5xx 不是格式问题：换 key 也不会变好，必须显式归为
  // network，让运营能区分「判官挂了」和「判官输出不符合约定」。
  if (
    /econnrefused|enotfound|econnreset|eai_again|network|socket|fetch failed|5\d\d/.test(
      text,
    )
  )
    return 'network';
  return 'output_format';
}
