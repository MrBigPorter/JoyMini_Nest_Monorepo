/**
 * 指标规范的唯一实现（METRIC_SPEC_VERSION = 7）。
 *
 * 任何指标含义、分母或排除项的变化都必须提升版本号；文本定义见
 * `METRICS.md`，报告只负责排版，不再内联公式。
 *
 * 核心约束：
 *   - 两套判定维度不合并：答案准确性（complete/incomplete/incorrect）与
 *     任务成功率（solved）分开；忠实度（A）独立展示。
 *   - `judge_error`（无有效判定且有失败类别）不进任何准确率分母。
 *   - `reference_gap` 是成功判定（KB 缺目标事实）：不算判官失败、不算回答
 *     错误，不进准确率分母，单独计入 kbGapCount / referenceGapRate。
 *   - `harness` / `not_applicable` 不是判官失败，单列且不计入判官错误率。
 *   - v3：判官输入为 golden ∪ 回答引用文档；每题重复判定，稳定性单列。
 *   - v4：正确性参照物改为 `expectedAnswer`；缺参照的 `missing_reference`
 *     不进准确率分母并单列计数，参照变化时数据集指纹随之变化。
 *   - v5：证据感知正确性（v6 / correctness-v2）。
 *   - v6：知识库为唯一权威（`judgeSpecVersion = v7`、提示词 `correctness-v3`），
 *     判定分层为 complete / incomplete / incorrect / reference_gap；指标族
 *     `answer_accuracy-v4` 拆出 answerCompleteness、groundedCorrectRate、
 *     kbGapCount、referenceGapRate。v5 及更早的 kbAccuracy 不可直接比较。
 *   - v7：契约必答事实口径（`judgeSpecVersion = v8`、提示词 `correctness-v4`）；
 *     指标族 `answer_accuracy-v5` 沿用分层分母，`incomplete` 带 missingFactIds、
 *     `reference_gap` 带 gapFactIds，coverageGate 通过/补写/降级单列。
 *     `answer_accuracy-v4` 及更早族不可直接比较，历史运行不重算。
 */

import { cannedReplyCheck } from "./judge.mjs";
import { CORRECTNESS_VERDICTS, verdictOf } from "./judge-normalization.mjs";

export { CORRECTNESS_VERDICTS, verdictOf } from "./judge-normalization.mjs";

export const METRIC_SPEC_VERSION = 7;

/** 当前外部答案指标族；与规范版本 7 配对，旧族只读不可比较。 */
export const METRIC_FAMILY = "answer_accuracy-v5";

/**
 * 判官输入规范版本 → 默认指标规范版本。
 * v8 配对当前 v5/spec7；旧判官保持旧默认 answer_accuracy-v4/spec6（回滚口径）。
 */
export function metricSpecVersionForJudgeSpec(judgeSpecVersion) {
  return judgeSpecVersion === "v8" ? String(METRIC_SPEC_VERSION) : "6";
}

/** 指标规范版本 → summary 指标族；旧族仅用于回滚与历史读取。 */
export function metricFamilyForMetricSpec(metricSpecVersion) {
  const version = String(metricSpecVersion ?? "");
  if (version === String(METRIC_SPEC_VERSION)) return METRIC_FAMILY;
  if (version === "6") return "answer_accuracy-v4";
  if (version === "3") return "answer_accuracy-v3";
  return METRIC_FAMILY;
}

/** 判官失败类型：只有这些进入 judgeErrorRate 分子。 */
export const JUDGE_FAILURE_KINDS = [
  "auth",
  "rate_limit",
  "timeout",
  "network",
  "output_format",
  "policy",
  "evidence_unavailable",
];

export function wilson(successes, total, z = 1.96) {
  if (!total) return { low: null, high: null };
  const p = successes / total;
  const denominator = 1 + (z * z) / total;
  const center = (p + (z * z) / (2 * total)) / denominator;
  const margin =
    (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) /
    denominator;
  return {
    low: Math.max(0, center - margin),
    high: Math.min(1, center + margin),
  };
}

export function rate(successes, total) {
  const interval = wilson(successes, total);
  if (!total) return { successes, total, pct: null, low: null, high: null };
  const pct = (successes / total) * 100;
  return {
    successes,
    total,
    pct,
    low: interval.low === null ? null : interval.low * 100,
    high: interval.high === null ? null : interval.high * 100,
  };
}

export function formatRate(bucket) {
  if (!bucket || bucket.total === 0) return "—（0/0）";
  const pct = bucket.pct.toFixed(1);
  const low = bucket.low?.toFixed(1) ?? "?";
  const high = bucket.high?.toFixed(1) ?? "?";
  return `${bucket.successes}/${bucket.total} = ${pct}%（95% CI ${low}–${high}）`;
}

export function percentile(values, p) {
  const list = values.filter((value) => Number.isFinite(value));
  if (list.length === 0) return null;
  const sorted = [...list].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[index];
}

/**
 * 判官给出过可用于准确率分母的结论（complete / incomplete / incorrect）。
 * reference_gap 是成功判定，但不参与回答正确率，故不在此列（见 isReferenceGap）。
 */
export const isJudged = (judge) => {
  if (!judge || isMissingReference(judge)) return false;
  const verdict = verdictOf(judge);
  return (
    verdict === "complete" ||
    verdict === "incomplete" ||
    verdict === "incorrect"
  );
};

/** 参照缺口：成功判定，KB 缺目标事实；不是判官失败也不是回答错误。 */
export const isReferenceGap = (judge) =>
  Boolean(judge) && !isMissingReference(judge) && verdictOf(judge) === "reference_gap";

export function isJudgeError(judge) {
  if (!judge || isMissingReference(judge)) return false;
  if (isJudged(judge) || isReferenceGap(judge)) return false;
  if (
    typeof judge.errorKind === "string" &&
    judge.errorKind.length > 0
  ) {
    return JUDGE_FAILURE_KINDS.includes(judge.errorKind);
  }
  // 旧报告只有自由文本 reason；只认明确的判官失败前缀。
  return /^judge_error\b/.test(String(judge.reason ?? ""));
}

/** 用例缺 correctness 参照物：不是判官失败，也不是回答错误。 */
export const isMissingReference = (judge) =>
  Boolean(judge) &&
  (judge.referenceKind === "missing" || judge.reason === "missing_reference");

/** 可计入准确率分母：有有效分层结论、未被标记不适用、不是判官失败。 */
export const isApplicableJudged = (judge) =>
  isJudged(judge) && judge.applicable !== false && !judge.errorKind;

/**
 * 答案分层计数与分维度指标（metric spec 7 / answer_accuracy-v5，兼容读取 v4）。
 *
 * - answerCompleteness = complete / (complete + incomplete)
 * - groundedCorrectRate = complete / (complete + incomplete + incorrect)
 * - kbGapCount = reference_gap 条数
 * - referenceGapRate = reference_gap / (complete + incomplete + incorrect + reference_gap)
 *
 * reference_gap / missing_reference / judge_error 都不进两个准确率分母。
 */
export function verdictBreakdown(judges) {
  const list = (judges ?? []).filter(Boolean);
  const judged = list.filter(isApplicableJudged);
  const counts = { complete: 0, incomplete: 0, incorrect: 0 };
  for (const judge of judged) {
    const verdict = verdictOf(judge);
    if (verdict in counts) counts[verdict] += 1;
  }
  const referenceGap = list.filter(isReferenceGap).length;
  const missingReference = list.filter(isMissingReference).length;
  const judgeErrors = list.filter(isJudgeError).length;
  const accuracyDenominator = judged.length;
  const completenessDenominator = counts.complete + counts.incomplete;
  const gapDenominator = accuracyDenominator + referenceGap;
  return {
    judged: accuracyDenominator,
    accuracyJudged: accuracyDenominator,
    complete: counts.complete,
    incomplete: counts.incomplete,
    incorrect: counts.incorrect,
    referenceGap,
    kbGapCount: referenceGap,
    missingReference,
    judgeErrors,
    verdictCounts: {
      complete: counts.complete,
      incomplete: counts.incomplete,
      incorrect: counts.incorrect,
      reference_gap: referenceGap,
    },
    answerCompleteness: rate(counts.complete, completenessDenominator),
    groundedCorrectRate: rate(counts.complete, accuracyDenominator),
    referenceGapRate: rate(referenceGap, gapDenominator),
  };
}

/**
 * 运行级覆盖闸门分账（D6）：通过 / 补写 / 缺项降级 / 依赖失败。
 *
 * `degraded_missing_facts` 与 `degraded_checker_*` 都单列，
 * 不混入 answerCompleteness / groundedCorrectRate 分母。
 * 旧运行没有 answerPlan 元数据时不计数（不伪造 0 失败）。
 */
export function coverageGateBreakdown(plans) {
  const counts = {
    passed: 0,
    repaired: 0,
    degradedMissingFacts: 0,
    degradedCheckerFailures: 0,
  };
  for (const plan of plans ?? []) {
    const status =
      typeof plan === "string" ? plan : (plan?.gateStatus ?? null);
    if (status === "passed") counts.passed += 1;
    else if (status === "repaired") counts.repaired += 1;
    else if (status === "degraded_missing_facts") counts.degradedMissingFacts += 1;
    else if (
      typeof status === "string" &&
      status.startsWith("degraded_checker_")
    ) {
      counts.degradedCheckerFailures += 1;
    }
  }
  return counts;
}

/**
 * @deprecated 旧版兼容命名；新报告请直接使用 verdictBreakdown 的
 * answerCompleteness / groundedCorrectRate / verdictCounts。
 * 保留仅用于读取旧调用方，不再把 incomplete 折算进 incorrect。
 */
export function answerAccuracy(judges) {
  const breakdown = verdictBreakdown(judges);
  return {
    judged: breakdown.accuracyJudged,
    correct: breakdown.complete,
    incomplete: breakdown.incomplete,
    incorrect: breakdown.incorrect,
    missingReference: breakdown.missingReference,
    referenceGap: breakdown.referenceGap,
    accuracy:
      breakdown.accuracyJudged === 0
        ? null
        : breakdown.complete / breakdown.accuracyJudged,
  };
}

/**
 * 判官错误率 = 判官失败 / 全部判定调用。
 * 成功判定包含 complete/incomplete/incorrect/reference_gap；
 * `harness` / `not_applicable` 与「没有调过判官」都不进分母。
 */
export function judgeErrorRate(judges) {
  const list = (judges ?? []).filter(Boolean);
  const attempted = list.filter(
    (judge) => isJudged(judge) || isReferenceGap(judge) || isJudgeError(judge),
  );
  const errors = attempted.filter(isJudgeError);
  return {
    ...rate(errors.length, attempted.length),
    failures: errors.length,
    attempted: attempted.length,
  };
}

/** 判官失败按 errorKind 分布；不属于失败的类型不列出。 */
export function judgeErrorKinds(judges) {
  const counts = new Map();
  for (const judge of (judges ?? []).filter(isJudgeError)) {
    const kind = judge.errorKind ?? "unknown";
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([kind, count]) => ({ kind, count }));
}

/** 该份判定是否有「≥2 次成功」的重复采样证据；没有就不进稳定性分母。 */
export const hasRepeatEvidence = (judge) =>
  Boolean(judge) &&
  Number.isFinite(Number(judge.judgeSuccessfulAttempts)) &&
  Number(judge.judgeSuccessfulAttempts) >= 2;

/**
 * 判官稳定性：全票一致用例 / 有 ≥2 次成功判定的用例。
 *
 * 分母刻意排除「只成功 1 次」与 v2 旧数据（没有逐次记录）：
 * 那两种情况无法区分「一致」与「没测到」。
 * `judgeDisagreement` 单列，仍属于 judge_error，不混入回答错误。
 */
export function judgeAgreement(judges) {
  const measured = (judges ?? []).filter(hasRepeatEvidence);
  const unanimous = measured.filter(
    (judge) =>
      judge.judgeDisagreement !== true &&
      Number(judge.judgeAgreement) === 1,
  ).length;
  const disagreements = measured.filter(
    (judge) => judge.judgeDisagreement === true,
  ).length;
  return {
    ...rate(unanimous, measured.length),
    unanimous,
    measured: measured.length,
    disagreements,
  };
}

/**
 * 读取运行 summary 里的「模型间一致率」（派生只读指标）。
 *
 * 与 `judgeAgreement`（同一判官重复采样的稳定性）是两个口径：
 * 这里衡量的是同一用例下不同 evaluator 版本的结论是否一致。
 * 缺字段、字段结构不合法或 status 不是 measured 时如实返回
 * `not_computable`，不把缺失当 0%/100%。
 */
export function judgeModelAgreement(summary) {
  const source = summary?.judgeModelAgreement;
  if (!source || typeof source !== "object") {
    return { status: "not_computable", value: null, sampleSize: 0, evaluators: [] };
  }
  const evaluators = [
    ...new Set(
      (Array.isArray(source.evaluators) ? source.evaluators : []).map(String),
    ),
  ].sort();
  const value = source.value;
  const sampleSize = source.sampleSize;
  if (
    source.status !== "measured" ||
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    typeof sampleSize !== "number" ||
    !Number.isFinite(sampleSize) ||
    sampleSize <= 0
  ) {
    return { status: "not_computable", value: null, sampleSize: 0, evaluators };
  }
  return { status: "measured", value, sampleSize, evaluators };
}

/**
 * 真实回答率：非兜底回复 / 全部轮次。
 * 兜底话术是「转人工」，不是回答了问题。
 */
export function answeredRate(cases) {
  const rounds = (cases ?? []).flatMap((item) => item?.rounds ?? []);
  const answered = rounds.filter((round) => {
    const content = round?.reply?.content ?? "";
    return Boolean(content) && !cannedReplyCheck(content).canned;
  });
  return rate(answered.length, rounds.length);
}

/**
 * 检索命中率：hitAt3 的用例 / 有 golden 文档且做过检索判定的用例。
 * 没有 golden 的负样本不进分母。
 */
export function hitAt3Rate(cases) {
  const judged = (cases ?? []).filter(
    (item) =>
      Array.isArray(item?.expectedDocIds) &&
      item.expectedDocIds.length > 0 &&
      item?.judge?.retrieval !== undefined,
  );
  const hits = judged.filter((item) => item.judge.retrieval.hitAt3).length;
  return rate(hits, judged.length);
}

/** 单轮时延 95 分位（全部轮次）。 */
export function p95Latency(casesOrRounds) {
  const rounds = (casesOrRounds ?? []).flatMap((item) =>
    Array.isArray(item?.rounds) ? item.rounds : [item],
  );
  return percentile(
    rounds
      .map((round) => round?.latencyMs)
      .filter((value) => Number.isFinite(value)),
    95,
  );
}

/**
 * 无依据风险：知识类用例里 grounding=none 且发布事实断言的条数。
 * 纯澄清与兜底话术不算（它们没有发布事实）。
 */
export function ungroundedRisk(cases) {
  return (cases ?? []).filter((item) => {
    if (item?.kind !== "knowledge" && item?.kind !== "multi") return false;
    const kind =
      item?.judge?.grounding?.kind ?? item?.grounding?.kind ?? null;
    if (kind !== "none") return false;
    if (item?.judge?.canned === true) return false;
    const gate = item?.groundingGate;
    if (gate?.factualAssertion === false) return false;
    return true;
  }).length;
}
