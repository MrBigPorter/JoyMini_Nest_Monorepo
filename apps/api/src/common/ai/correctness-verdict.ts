/**
 * 判官正确性结论的唯一词表与归一入口。
 *
 * 内部契约（correctness-v3 / 判官库）用 complete/incomplete/incorrect/reference_gap；
 * 外部评测 DTO 与历史报告用 correct/incomplete/incorrect/reference_gap/judge_error/missing_reference。
 * 两套词表在入口处归一，业务代码只调用这里的判定函数，不再直接比较字符串。
 */

/** 内部正确性分层结论（correctness-v3）。 */
export const CORRECTNESS_VERDICTS = [
  'complete',
  'incomplete',
  'incorrect',
  'reference_gap',
] as const;

export type CorrectnessVerdict = (typeof CORRECTNESS_VERDICTS)[number];

/** 外部评测结果 DTO 兼容词表（correct 与内部 complete 等价）。 */
export const EXTERNAL_ANSWER_VERDICTS = [
  'correct',
  'incomplete',
  'incorrect',
  'reference_gap',
  'missing_reference',
  'judge_error',
] as const;

export type ExternalAnswerVerdict = (typeof EXTERNAL_ANSWER_VERDICTS)[number];

/**
 * 模型输出别名 → 内部 canonical verdict。
 *
 * 入口即归一：大小写、首尾空白、空格/连字符分隔都能收敛；
 * 只接受语义明确的同义写法，不做模糊匹配。
 */
const CORRECTNESS_VERDICT_ALIASES: Readonly<
  Record<string, CorrectnessVerdict>
> = {
  complete: 'complete',
  correct: 'complete',
  incomplete: 'incomplete',
  incorrect: 'incorrect',
  reference_gap: 'reference_gap',
  referencegap: 'reference_gap',
};

function verdictKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

export interface ParsedCorrectnessVerdict {
  verdict: CorrectnessVerdict | null;
  /** 非空字符串但不是合法 verdict 时保留原文，供调用方记录未知结论。 */
  unknownVerdict?: string;
}

/** 解析模型/外部输出里的 verdict，返回统一结论与未知原值。 */
export function parseCorrectnessVerdict(
  raw: unknown,
): ParsedCorrectnessVerdict {
  if (raw === undefined || raw === null) return { verdict: null };
  if (typeof raw !== 'string') {
    return { verdict: null, unknownVerdict: String(raw) };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { verdict: null };
  const verdict = CORRECTNESS_VERDICT_ALIASES[verdictKey(trimmed)] ?? null;
  if (verdict) return { verdict };
  return { verdict: null, unknownVerdict: trimmed };
}

export function normalizeCorrectnessVerdict(
  raw: unknown,
): CorrectnessVerdict | null {
  return parseCorrectnessVerdict(raw).verdict;
}

export function isJudgeErrorVerdict(raw: unknown): boolean {
  return typeof raw === 'string' && verdictKey(raw) === 'judge_error';
}

/** 缺参照（未登记 requiredFacts/expectedAnswer）：非回答对错，非判官失败。 */
export function isMissingReferenceVerdict(raw: unknown): boolean {
  return typeof raw === 'string' && verdictKey(raw) === 'missing_reference';
}

/** 内部 canonical verdict → 外部 DTO 值（complete → correct）。 */
export function toExternalAnswerVerdict(
  verdict: CorrectnessVerdict,
): ExternalAnswerVerdict {
  return verdict === 'complete' ? 'correct' : verdict;
}

/** 解析外部 DTO 词表（同时容忍内部别名），非法返回 null。 */
export function normalizeExternalAnswerVerdict(
  raw: unknown,
): ExternalAnswerVerdict | null {
  if (isJudgeErrorVerdict(raw)) return 'judge_error';
  if (isMissingReferenceVerdict(raw)) return 'missing_reference';
  const verdict = normalizeCorrectnessVerdict(raw);
  return verdict ? toExternalAnswerVerdict(verdict) : null;
}

/** 回答正确/完整（内部 complete 或外部 correct）。 */
export function isAnswerVerdictPassing(raw: unknown): boolean {
  return normalizeCorrectnessVerdict(raw) === 'complete';
}

/** 已给出可判定的正确性结论：complete / incomplete / incorrect（含 correct）。 */
export function isAnswerVerdictDecided(raw: unknown): boolean {
  const verdict = normalizeCorrectnessVerdict(raw);
  return (
    verdict === 'complete' ||
    verdict === 'incomplete' ||
    verdict === 'incorrect'
  );
}

export function isAnswerVerdictIncomplete(raw: unknown): boolean {
  return normalizeCorrectnessVerdict(raw) === 'incomplete';
}

export function isAnswerVerdictIncorrect(raw: unknown): boolean {
  return normalizeCorrectnessVerdict(raw) === 'incorrect';
}

export function isAnswerVerdictReferenceGap(raw: unknown): boolean {
  return normalizeCorrectnessVerdict(raw) === 'reference_gap';
}
