import test from "node:test";
import assert from "node:assert/strict";

import { summarizeExternalResults, toExternalResult } from "./external-sync.mjs";

/** 一条最小可判分的知识题结果。 */
function knowledgeItem(overrides = {}) {
  return {
    id: "knowledge:r01",
    kind: "knowledge",
    status: "ok",
    rounds: [{ latencyMs: 120 }],
    judge: { goldenAgreement: { faithful: true, reason: "ok" } },
    ...overrides,
  };
}

test("toExternalResult 透传 conversationId，供服务端回写运行/用例", () => {
  const result = toExternalResult(knowledgeItem({ conversationId: "conv-1" }));

  assert.equal(result.caseId, "knowledge:r01");
  assert.equal(result.conversationId, "conv-1");
});

test("toExternalResult 没有 conversationId 时不带该字段", () => {
  const result = toExternalResult(knowledgeItem());

  assert.equal("conversationId" in result, false);
});

test("toExternalResult 归一 verdict 别名，summary 不把 incomplete 折进 incorrect", () => {
  const incomplete = toExternalResult(
    knowledgeItem({
      id: "knowledge:r-incomplete",
      judge: {
        goldenAgreement: {
          verdict: " Incomplete ",
          faithful: null,
          reason: "缺事实",
        },
      },
    }),
  );
  const pass = toExternalResult(
    knowledgeItem({
      id: "knowledge:r-pass",
      judge: { goldenAgreement: { verdict: "correct", faithful: true, reason: "ok" } },
    }),
  );
  const gap = toExternalResult(
    knowledgeItem({
      id: "knowledge:r-gap",
      judge: {
        goldenAgreement: { verdict: "Reference Gap", faithful: null, reason: "KB 缺" },
      },
    }),
  );
  assert.equal(incomplete.answerVerdict, "incomplete");
  assert.equal(pass.answerVerdict, "correct");
  assert.equal(gap.answerVerdict, "reference_gap");

  const summary = summarizeExternalResults([incomplete, pass, gap]);
  assert.equal(summary.correct, 1);
  assert.equal(summary.incomplete, 1);
  assert.equal(summary.incorrect, 0);
  assert.equal(summary.referenceGap, 1);
  assert.equal(summary.accuracy, 1 / 2);
});

test("toExternalResult：evidence_unavailable 记 judge_error 且不进准确率分母", () => {
  const unavailable = toExternalResult(
    knowledgeItem({
      id: "knowledge:r-unavailable",
      judge: {
        goldenAgreement: {
          faithful: null,
          score: null,
          reason: "judge_error: evidence_unavailable",
          errorKind: "evidence_unavailable",
          judgeSpecVersion: "v6",
          judgePromptVersion: "correctness-v2",
          sourceCount: 0,
        },
      },
    }),
  );
  assert.equal(unavailable.answerVerdict, "judge_error");
  assert.equal(unavailable.judgeErrorKind, "evidence_unavailable");

  const ok = toExternalResult(knowledgeItem());
  const summary = summarizeExternalResults([ok, unavailable]);
  assert.equal(summary.judgedCases, 1);
  assert.equal(summary.accuracy, 1);
  assert.deepEqual(summary.judgeErrorKinds, [
    { kind: "evidence_unavailable", count: 1 },
  ]);
});

test("toExternalResult：缺参照记 missing_reference，不进准确率与判官失败分母", () => {
  const missing = toExternalResult(
    knowledgeItem({
      id: "knowledge:r-missing-ref",
      judge: {
        goldenAgreement: {
          faithful: null,
          score: null,
          reason: "missing_reference",
          referenceKind: "missing",
        },
      },
    }),
  );
  const incomplete = toExternalResult(
    knowledgeItem({
      id: "knowledge:r-incomplete",
      judge: { goldenAgreement: { verdict: "incomplete", faithful: null, reason: "缺事实" } },
    }),
  );
  const incorrect = toExternalResult(
    knowledgeItem({
      id: "knowledge:r-incorrect",
      judge: { goldenAgreement: { verdict: "incorrect", faithful: false, reason: "答错" } },
    }),
  );
  const gap = toExternalResult(
    knowledgeItem({
      id: "knowledge:r-gap",
      judge: { goldenAgreement: { verdict: "reference_gap", faithful: null, reason: "KB 缺" } },
    }),
  );
  const timeout = toExternalResult(
    knowledgeItem({
      id: "knowledge:r-timeout",
      judge: {
        goldenAgreement: {
          faithful: null,
          score: null,
          reason: "judge_error: timeout",
          errorKind: "timeout",
        },
      },
    }),
  );
  const ok = toExternalResult(knowledgeItem());

  assert.equal(missing.answerVerdict, "missing_reference");
  const summary = summarizeExternalResults([
    ok,
    incomplete,
    incorrect,
    gap,
    missing,
    timeout,
  ]);
  // reference_gap / missing_reference / judge_error 都不进准确率分母。
  assert.equal(summary.correct, 1);
  assert.equal(summary.incomplete, 1);
  assert.equal(summary.incorrect, 1);
  assert.equal(summary.referenceGap, 1);
  assert.equal(summary.missingReference, 1);
  assert.equal(summary.judgeError, 1);
  assert.equal(summary.judgedCases, 3);
  assert.equal(summary.answerCompleteness, 0.5); // 1 / (1 + 1)
  assert.equal(summary.groundedCorrectRate, 0.3333); // 1 / 3
  assert.equal(summary.accuracy, 0.3333);
  assert.equal(summary.referenceGapRate, 0.25); // 1 / (3 + 1)
  assert.equal(summary.kbGapCount, 1);
  // 判官失败率分母：3 条已判 + 1 条 reference_gap + 1 条超时失败 = 5；
  // missing_reference 未调判官，不进分母。
  assert.equal(summary.judgeErrorRate, 0.2);
  assert.equal(summary.coverage, 0.5);
});
