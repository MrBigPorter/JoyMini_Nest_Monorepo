import assert from "node:assert/strict";
import test from "node:test";

import { judgeRejudgeCase, REJUDGE_VERSION } from "./rejudge.mjs";

function item(overrides = {}) {
  return {
    id: "r1",
    status: "ok",
    kind: "knowledge",
    expectedDocIds: ["refund-policy"],
    judge: { grounding: { kind: "kb" } },
    rounds: [
      {
        question: "退款多久到账？",
        reply: { content: "3–5 个工作日", sources: [] },
      },
    ],
    ...overrides,
  };
}

test("judgeRejudgeCase：旧运行没有 expectedAnswer 时整批 missing_reference，不调判官", async () => {
  let called = 0;
  const admin = {
    judgeFaithfulness: async () => {
      called += 1;
      return { faithful: true };
    },
  };

  const result = await judgeRejudgeCase({ admin, item: item(), last: item().rounds[0] });

  assert.equal(called, 0);
  assert.equal(result.version, REJUDGE_VERSION);
  assert.equal(result.goldenAgreement.reason, "missing_reference");
  assert.equal(result.goldenAgreement.referenceKind, "missing");
  assert.equal(result.goldenAgreement.faithful, null);
});

test("judgeRejudgeCase：有 expectedAnswer 时按新口径重判并回传版本", async () => {
  let payload = null;
  const admin = {
    judgeFaithfulness: async (input) => {
      payload = input;
      return {
        faithful: true,
        score: 1,
        reason: "matches",
        judgeSpecVersion: "v7",
        judgePromptVersion: "correctness-v3",
        referenceKind: "expected_answer",
        evidenceRoles: { goldenSources: 1, citedSources: 0 },
        missingCitedSources: 0,
        sourceCount: 1,
      };
    },
  };
  const withAnswer = item({
    expectedAnswer: "3–5 个工作日到账",
    rounds: [
      {
        question: "退款多久到账？",
        reply: {
          content: "3–5 个工作日",
          sources: [
            { type: "chunk", id: "refund-policy", chunkId: "chunk-1" },
          ],
        },
      },
    ],
  });

  const result = await judgeRejudgeCase({
    admin,
    item: withAnswer,
    last: withAnswer.rounds[0],
  });

  assert.equal(REJUDGE_VERSION, "v6");
  assert.equal(payload.judgeSpecVersion, "v7");
  assert.equal(payload.expectedAnswer, "3–5 个工作日到账");
  assert.deepEqual(payload.expectedDocIds, ["refund-policy"]);
  assert.deepEqual(payload.citedDocIds, []);
  assert.deepEqual(payload.citedChunkIds, ["chunk-1"]);
  assert.equal(result.goldenAgreement.faithful, true);
  assert.equal(result.goldenAgreement.referenceKind, "expected_answer");
  assert.equal(result.goldenAgreement.judgePromptVersion, "correctness-v3");
  assert.equal(result.judgeRepeats, null);
});

test("judgeRejudgeCase：v9 透传 v2 requiredFacts 并回传 correctness-v5 与省略诊断", async () => {
  let payload = null;
  const admin = {
    judgeFaithfulness: async (input) => {
      payload = input;
      return {
        faithful: true,
        score: 1,
        verdict: "complete",
        missingFactIds: [],
        gapFactIds: [],
        omittedSupportingFactIds: ["refund_note"],
        reason: "ok",
        judgeSpecVersion: "v9",
        judgePromptVersion: "correctness-v5",
        referenceKind: "required_facts",
        sourceCount: 1,
      };
    },
  };
  const withFacts = item({
    requiredFacts: [
      {
        factId: "refund_timing",
        factText: "3–5 个工作日到账",
        essentiality: "must_have",
        sourceRefs: [{ docKey: "refund-policy" }],
      },
      {
        factId: "refund_note",
        factText: "节假日顺延",
        essentiality: "supporting",
        sourceRefs: [{ docKey: "refund-policy" }],
      },
    ],
  });

  const result = await judgeRejudgeCase({
    admin,
    item: withFacts,
    last: withFacts.rounds[0],
    judgeSpecVersion: "v9",
  });

  assert.equal(payload.judgeSpecVersion, "v9");
  assert.equal(payload.requiredFacts.length, 2);
  assert.equal(payload.requiredFacts[0].essentiality, "must_have");
  assert.equal(result.goldenAgreement.judgeSpecVersion, "v9");
  assert.equal(result.goldenAgreement.judgePromptVersion, "correctness-v5");
  assert.deepEqual(result.goldenAgreement.omittedSupportingFactIds, [
    "refund_note",
  ]);
});
