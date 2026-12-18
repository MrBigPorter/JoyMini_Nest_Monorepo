import assert from "node:assert/strict";
import test from "node:test";

import {
  answerAccuracy,
  answeredRate,
  coverageGateBreakdown,
  hasRepeatEvidence,
  hitAt3Rate,
  isApplicableJudged,
  isJudgeError,
  isMissingReference,
  judgeAgreement,
  judgeErrorKinds,
  judgeModelAgreement,
  judgeErrorRate,
  METRIC_FAMILY,
  METRIC_SPEC_VERSION,
  metricFamilyForMetricSpec,
  metricSpecVersionForJudgeSpec,
  p95Latency,
  ungroundedRisk,
  verdictBreakdown,
  verdictOf,
} from "./metrics-spec.mjs";
import {
  normalizeExternalAnswerVerdict,
  normalizeJudgeStringList,
  parseCorrectnessVerdict,
} from "./judge-normalization.mjs";

const correct = { faithful: true, score: 1, reason: "ok" };
const incorrect = { faithful: false, score: 0, reason: "contradicts" };
const judgeFailure = (errorKind) => ({
  faithful: null,
  score: null,
  reason: `judge_error: ${errorKind}`,
  errorKind,
});
const notApplicable = {
  faithful: null,
  score: null,
  reason: "no_sources",
  errorKind: "not_applicable",
};
const missingReference = {
  faithful: null,
  score: null,
  reason: "missing_reference",
  errorKind: "not_applicable",
  referenceKind: "missing",
};

test("版本号固定为 7", () => {
  assert.equal(METRIC_SPEC_VERSION, 7);
});

test("v5：evidence_unavailable/network 算判官失败，不进准确率分母", () => {
  const evidenceUnavailable = {
    faithful: null,
    score: null,
    reason: "judge_error: golden_evidence_unavailable",
    errorKind: "evidence_unavailable",
  };
  const network = {
    faithful: null,
    score: null,
    reason: "judge_error: network",
    errorKind: "network",
  };
  assert.equal(isJudgeError(evidenceUnavailable), true);
  assert.equal(isJudgeError(network), true);
  const accuracy = answerAccuracy([correct, incorrect, evidenceUnavailable]);
  assert.equal(accuracy.judged, 2);
  assert.equal(accuracy.accuracy, 0.5);
  const bucket = judgeErrorRate([correct, evidenceUnavailable, network]);
  assert.equal(bucket.failures, 2);
  assert.equal(bucket.attempted, 3);
  assert.deepEqual(judgeErrorKinds([evidenceUnavailable, network]), [
    { kind: "evidence_unavailable", count: 1 },
    { kind: "network", count: 1 },
  ]);
});

test("verdictOf / 外部词表：大小写、空白、别名统一归一", () => {
  assert.equal(verdictOf({ verdict: " Complete " }), "complete");
  assert.equal(verdictOf({ verdict: "correct" }), "complete");
  assert.equal(verdictOf({ verdict: "Reference Gap" }), "reference_gap");
  assert.equal(verdictOf({ verdict: "reference-gap" }), "reference_gap");
  assert.equal(verdictOf({ verdict: "maybe", faithful: true }), "complete");
  assert.equal(verdictOf({ verdict: "maybe" }), null);
  assert.deepEqual(parseCorrectnessVerdict(" mostly "), {
    verdict: null,
    unknownVerdict: "mostly",
  });
  assert.equal(normalizeExternalAnswerVerdict("complete"), "correct");
  assert.equal(normalizeExternalAnswerVerdict(" Correct "), "correct");
  assert.equal(normalizeExternalAnswerVerdict("judge error"), "judge_error");
  assert.equal(normalizeExternalAnswerVerdict("bogus"), null);
});

test("normalizeJudgeStringList：去空白、去空项、去重并截断 10 条", () => {
  const list = normalizeJudgeStringList([
    " a ",
    "a",
    "",
    "  ",
    "b",
    42,
    ...Array.from({ length: 12 }, (_, i) => `item-${i}`),
  ]);
  assert.equal(list.length, 10);
  assert.deepEqual(list.slice(0, 3), ["a", "b", "item-0"]);
  assert.deepEqual(normalizeJudgeStringList("n/a"), []);
});

test("answerAccuracy：不把 incomplete 折进 incorrect；reference_gap 单列", () => {
  const incomplete = { verdict: "incomplete", faithful: null };
  const referenceGap = { verdict: "reference_gap", faithful: null };
  const result = answerAccuracy([
    correct,
    incomplete,
    incorrect,
    referenceGap,
    judgeFailure("timeout"),
  ]);
  assert.deepEqual(result, {
    judged: 3,
    correct: 1,
    incomplete: 1,
    incorrect: 1,
    referenceGap: 1,
    missingReference: 0,
    accuracy: 1 / 3,
  });
  const breakdown = verdictBreakdown([
    correct,
    incomplete,
    incorrect,
    referenceGap,
  ]);
  assert.equal(breakdown.answerCompleteness.successes, 1);
  assert.equal(breakdown.answerCompleteness.total, 2);
  assert.equal(breakdown.groundedCorrectRate.successes, 1);
  assert.equal(breakdown.groundedCorrectRate.total, 3);
  assert.equal(breakdown.referenceGap, 1);
});

test("answerAccuracy：correct/(correct+incorrect)，judge_error/不适用/缺参照不进分母", () => {
  const result = answerAccuracy([
    correct,
    correct,
    incorrect,
    judgeFailure("timeout"),
    notApplicable,
    missingReference,
  ]);
  assert.deepEqual(result, {
    judged: 3,
    correct: 2,
    incomplete: 0,
    incorrect: 1,
    referenceGap: 0,
    missingReference: 1,
    accuracy: 2 / 3,
  });
  assert.equal(isApplicableJudged(judgeFailure("timeout")), false);
  assert.equal(isApplicableJudged(notApplicable), false);
  assert.equal(isApplicableJudged(missingReference), false);
  assert.equal(isMissingReference(missingReference), true);
});

test("judgeErrorRate：只统计判官失败；harness/not_applicable/未调用不进分母", () => {
  const bucket = judgeErrorRate([
    correct,
    incorrect,
    judgeFailure("timeout"),
    judgeFailure("rate_limit"),
    notApplicable,
    missingReference,
    { faithful: null, errorKind: "harness", reason: "harness_error" },
  ]);
  assert.equal(bucket.failures, 2);
  assert.equal(bucket.attempted, 4); // correct、incorrect、2 个判官失败
  assert.equal(bucket.successes, 2);
  assert.equal(bucket.total, 4);
  assert.equal(bucket.pct, 50);

  assert.equal(isJudgeError(notApplicable), false);
  assert.equal(isJudgeError({ faithful: null, errorKind: "harness" }), false);
  assert.equal(isJudgeError({ faithful: null, reason: "judge_error: boom" }), true);
});

test("judgeErrorKinds：按失败类型计数并降序", () => {
  assert.deepEqual(
    judgeErrorKinds([
      judgeFailure("timeout"),
      judgeFailure("timeout"),
      judgeFailure("auth"),
      correct,
    ]),
    [
      { kind: "timeout", count: 2 },
      { kind: "auth", count: 1 },
    ],
  );
});

test("judgeAgreement：全票一致 / 有 ≥2 次成功；2:1 与成功不足分别处理", () => {
  const unanimous = {
    faithful: true,
    judgeAgreement: 1,
    judgeSuccessfulAttempts: 3,
    judgeDisagreement: false,
  };
  const split = {
    faithful: true,
    judgeAgreement: 0.67,
    judgeSuccessfulAttempts: 3,
    judgeDisagreement: false,
  };
  const tie = {
    faithful: null,
    errorKind: "output_format",
    judgeAgreement: 0.5,
    judgeSuccessfulAttempts: 2,
    judgeDisagreement: true,
  };
  const lowAttempts = {
    faithful: true,
    judgeAgreement: 1,
    judgeSuccessfulAttempts: 1,
    judgeDisagreement: true,
  };
  const legacyV2 = { faithful: true }; // 没有逐次证据

  const bucket = judgeAgreement([unanimous, split, tie, lowAttempts, legacyV2]);
  assert.equal(bucket.measured, 3); // unanimous + split + tie
  assert.equal(bucket.unanimous, 1);
  assert.equal(bucket.disagreements, 1);
  assert.equal(bucket.total, 3);
  assert.equal(bucket.pct, (1 / 3) * 100);

  assert.equal(hasRepeatEvidence(lowAttempts), false);
  assert.equal(hasRepeatEvidence(legacyV2), false);
  assert.equal(hasRepeatEvidence(unanimous), true);

  // 全部成功但 2:1 时一致性为 0；平票单独计入分歧
  const splitOnly = judgeAgreement([split, tie]);
  assert.equal(splitOnly.measured, 2);
  assert.equal(splitOnly.unanimous, 0);
  assert.equal(splitOnly.disagreements, 1);
});

test("judgeModelAgreement：measured 原样读取，not_computable 与缺字段不冒充 0", () => {
  const measured = judgeModelAgreement({
    judgeModelAgreement: {
      status: "measured",
      value: 0,
      sampleSize: 2,
      evaluators: ["v-b", "v-a", "v-a"],
    },
  });
  assert.deepEqual(measured, {
    status: "measured",
    value: 0,
    sampleSize: 2,
    evaluators: ["v-a", "v-b"],
  });

  const notComputable = judgeModelAgreement({
    judgeModelAgreement: {
      status: "not_computable",
      value: null,
      sampleSize: 0,
      evaluators: ["v-a"],
    },
  });
  assert.deepEqual(notComputable, {
    status: "not_computable",
    value: null,
    sampleSize: 0,
    evaluators: ["v-a"],
  });

  // 缺字段 / summary 本身为空 / 结构不合法，统统按不可计算处理
  assert.deepEqual(judgeModelAgreement({}), {
    status: "not_computable",
    value: null,
    sampleSize: 0,
    evaluators: [],
  });
  assert.deepEqual(judgeModelAgreement(null), {
    status: "not_computable",
    value: null,
    sampleSize: 0,
    evaluators: [],
  });
  assert.equal(
    judgeModelAgreement({
      judgeModelAgreement: { status: "measured", value: null, sampleSize: 3 },
    }).status,
    "not_computable",
  );
  assert.equal(
    judgeModelAgreement({
      judgeModelAgreement: { status: "measured", value: 1, sampleSize: 0 },
    }).status,
    "not_computable",
  );
});

test("answeredRate：兜底话术不算已答，分母是全部轮次", () => {
  const bucket = answeredRate([
    { rounds: [{ reply: { content: "3-5 天" } }] },
    { rounds: [{ reply: { content: "人工客服暂时不在线，您可以先留言，我们会尽快联系您" } }] },
    { rounds: [{ reply: { content: "" } }] },
  ]);
  assert.equal(bucket.successes, 1);
  assert.equal(bucket.total, 3);
});

test("hitAt3Rate：只统计有 golden 文档且做过检索判定的用例", () => {
  const bucket = hitAt3Rate([
    { expectedDocIds: ["d"], judge: { retrieval: { hitAt3: true } } },
    { expectedDocIds: ["d"], judge: { retrieval: { hitAt3: false } } },
    // 负样本没有 golden，不进分母
    { expectedDocIds: [], judge: { retrieval: { hitAt3: false } } },
    // 没跑检索判定，不进分母
    { expectedDocIds: ["d"], judge: {} },
  ]);
  assert.equal(bucket.successes, 1);
  assert.equal(bucket.total, 2);
});

test("p95Latency：按全部轮次的最近秩", () => {
  const cases = [
    { rounds: [{ latencyMs: 100 }, { latencyMs: 200 }] },
    { rounds: [{ latencyMs: 300 }, { latencyMs: 400 }] },
    { rounds: [{ latencyMs: 500 }] },
  ];
  assert.equal(p95Latency(cases), 500);
  assert.equal(p95Latency([]), null);
});

test("ungroundedRisk：只算知识类里 grounding=none 且发布事实断言的条数", () => {
  const risky = {
    kind: "knowledge",
    judge: { grounding: { kind: "none" } },
    groundingGate: { factualAssertion: true },
  };
  assert.equal(
    ungroundedRisk([
      risky,
      { ...risky, groundingGate: { factualAssertion: false } }, // 纯澄清不算
      { ...risky, judge: { grounding: { kind: "none" }, canned: true } }, // 兜底不算
      { ...risky, kind: "action" }, // 非知识类不算
      { ...risky, judge: { grounding: { kind: "kb" } } }, // 有依据不算
    ]),
    1,
  );
});

test("v5 分层分母：reference_gap / missing_reference / judge_error 不进准确率分母", () => {
  const incomplete = { verdict: "incomplete", faithful: null };
  const referenceGap = { verdict: "reference_gap", faithful: null };
  const breakdown = verdictBreakdown([
    correct,
    incomplete,
    incorrect,
    referenceGap,
    missingReference,
    judgeFailure("timeout"),
  ]);
  assert.equal(breakdown.judged, 3);
  assert.equal(breakdown.complete, 1);
  assert.equal(breakdown.incomplete, 1);
  assert.equal(breakdown.incorrect, 1);
  assert.equal(breakdown.referenceGap, 1);
  assert.equal(breakdown.kbGapCount, 1);
  assert.equal(breakdown.missingReference, 1);
  assert.equal(breakdown.judgeErrors, 1);
  assert.equal(breakdown.answerCompleteness.successes, 1);
  assert.equal(breakdown.answerCompleteness.total, 2); // complete + incomplete
  assert.equal(breakdown.groundedCorrectRate.successes, 1);
  assert.equal(breakdown.groundedCorrectRate.total, 3); // complete + incomplete + incorrect
  assert.equal(breakdown.referenceGapRate.successes, 1);
  assert.equal(breakdown.referenceGapRate.total, 4); // 3 judged + reference_gap
  // missing_reference / judge_error 不进任何准确率分母。
  assert.deepEqual(breakdown.verdictCounts, {
    complete: 1,
    incomplete: 1,
    incorrect: 1,
    reference_gap: 1,
  });
});

test("METRIC_FAMILY 与规范版本 7 配对", () => {
  assert.equal(METRIC_FAMILY, "answer_accuracy-v5");
  assert.equal(METRIC_SPEC_VERSION, 7);
});

test("metricSpecVersionForJudgeSpec / metricFamilyForMetricSpec：v8 走 v5/7，旧判官回滚 v4/6", () => {
  assert.equal(metricSpecVersionForJudgeSpec("v8"), "7");
  assert.equal(metricSpecVersionForJudgeSpec("v7"), "6");
  assert.equal(metricSpecVersionForJudgeSpec("v1"), "6");
  assert.equal(metricFamilyForMetricSpec("7"), "answer_accuracy-v5");
  assert.equal(metricFamilyForMetricSpec(7), "answer_accuracy-v5");
  assert.equal(metricFamilyForMetricSpec("6"), "answer_accuracy-v4");
  assert.equal(metricFamilyForMetricSpec("3"), "answer_accuracy-v3");
});

test("coverageGateBreakdown：通过/补写/缺项降级/依赖失败分账", () => {
  const counts = coverageGateBreakdown([
    { gateStatus: "passed" },
    "repaired",
    { gateStatus: "repaired" },
    { gateStatus: "degraded_missing_facts" },
    { gateStatus: "degraded_checker_unavailable" },
    { gateStatus: "degraded_checker_timeout" },
    { gateStatus: "degraded_checker_rate_limited" },
    null,
    { gateStatus: "unknown_status" },
  ]);
  assert.deepEqual(counts, {
    passed: 1,
    repaired: 2,
    degradedMissingFacts: 1,
    degradedCheckerFailures: 3,
  });
});
