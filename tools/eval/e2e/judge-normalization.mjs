/**
 * 判官输出归一化的唯一实现（与后端 correctness-verdict.ts /
 * normalizeJudgeStringList 保持同一口径）。
 *
 * 内部词表：complete / incomplete / incorrect / reference_gap；
 * 外部 DTO 词表：correct / incomplete / incorrect / reference_gap / missing_reference / judge_error；
 * correct 与 complete 等价，入口处统一归一，业务代码不再直接比较字符串。
 */

export const CORRECTNESS_VERDICTS = Object.freeze([
  "complete",
  "incomplete",
  "incorrect",
  "reference_gap",
]);

export const EXTERNAL_ANSWER_VERDICTS = Object.freeze([
  "correct",
  "incomplete",
  "incorrect",
  "reference_gap",
  "missing_reference",
  "judge_error",
]);

const CORRECTNESS_VERDICT_ALIASES = Object.freeze({
  complete: "complete",
  correct: "complete",
  incomplete: "incomplete",
  incorrect: "incorrect",
  reference_gap: "reference_gap",
  referencegap: "reference_gap",
});

function verdictKey(raw) {
  return raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** 解析 verdict，返回 { verdict, unknownVerdict? }（大小写/空白/别名均归一）。 */
export function parseCorrectnessVerdict(raw) {
  if (raw === undefined || raw === null) return { verdict: null };
  if (typeof raw !== "string") {
    return { verdict: null, unknownVerdict: String(raw) };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { verdict: null };
  const verdict = CORRECTNESS_VERDICT_ALIASES[verdictKey(trimmed)] ?? null;
  if (verdict) return { verdict };
  return { verdict: null, unknownVerdict: trimmed };
}

export function normalizeCorrectnessVerdict(raw) {
  return parseCorrectnessVerdict(raw).verdict;
}

/**
 * 归一化单条判定的分层结论。
 *
 * 旧判官（correctness-v1/v2）没有 verdict 字段：faithful=true 视为 complete，
 * faithful=false 视为 incorrect，保持历史口径可读。
 */
export function verdictOf(judge) {
  if (!judge) return null;
  const parsed = parseCorrectnessVerdict(judge.verdict);
  if (parsed.verdict) return parsed.verdict;
  if (judge.faithful === true) return "complete";
  if (judge.faithful === false) return "incorrect";
  return null;
}

export function isJudgeErrorVerdict(raw) {
  return typeof raw === "string" && verdictKey(raw) === "judge_error";
}

/** 缺参照（未登记 requiredFacts/expectedAnswer）：非回答对错，非判官失败。 */
export function isMissingReferenceVerdict(raw) {
  return typeof raw === "string" && verdictKey(raw) === "missing_reference";
}

/** 内部 canonical verdict → 外部 DTO 值（complete → correct）。 */
export function toExternalAnswerVerdict(verdict) {
  return verdict === "complete" ? "correct" : verdict;
}

/** 解析外部 DTO 词表（同时容忍内部别名），非法返回 null。 */
export function normalizeExternalAnswerVerdict(raw) {
  if (isJudgeErrorVerdict(raw)) return "judge_error";
  if (isMissingReferenceVerdict(raw)) return "missing_reference";
  const verdict = normalizeCorrectnessVerdict(raw);
  return verdict ? toExternalAnswerVerdict(verdict) : null;
}

/** 回答正确/完整（内部 complete 或外部 correct）。 */
export function isAnswerVerdictPassing(raw) {
  return normalizeCorrectnessVerdict(raw) === "complete";
}

/** 已给出可判定的正确性结论：complete / incomplete / incorrect（含 correct）。 */
export function isAnswerVerdictDecided(raw) {
  const verdict = normalizeCorrectnessVerdict(raw);
  return (
    verdict === "complete" ||
    verdict === "incomplete" ||
    verdict === "incorrect"
  );
}

export function isAnswerVerdictIncomplete(raw) {
  return normalizeCorrectnessVerdict(raw) === "incomplete";
}

export function isAnswerVerdictIncorrect(raw) {
  return normalizeCorrectnessVerdict(raw) === "incorrect";
}

export function isAnswerVerdictReferenceGap(raw) {
  return normalizeCorrectnessVerdict(raw) === "reference_gap";
}

/** 判官列表字段的统一归一：只留字符串，去空白、去空项、去重、截断到 10 条。 */
export const MAX_JUDGE_LIST_ITEMS = 10;

export function normalizeOmittedSupportingFactIds(value) {
  if (!Array.isArray(value)) return undefined;
  return normalizeJudgeStringList(value);
}

export function normalizeJudgeStringList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= MAX_JUDGE_LIST_ITEMS) break;
  }
  return result;
}
