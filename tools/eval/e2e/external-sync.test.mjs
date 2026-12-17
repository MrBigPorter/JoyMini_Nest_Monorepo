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
