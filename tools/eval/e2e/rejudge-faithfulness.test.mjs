import assert from "node:assert/strict";
import test from "node:test";

import {
  parseFaithfulnessArgs,
  selectFaithfulnessCases,
  summarizeFaithfulness,
} from "./rejudge-faithfulness.mjs";

function knowledgeCase(id, { status = "ok", content = "a", sources = [] } = {}) {
  return {
    id,
    status,
    kind: "knowledge",
    rounds: [{ question: "q", reply: { content, sources } }],
    judge: { faithfulness: { faithful: false, unsupportedClaims: ["x"] } },
  };
}

test("selectFaithfulnessCases：只要已答且真实引用了文档的用例", () => {
  const cases = [
    knowledgeCase("ok", { sources: [{ docId: "d1", content: "c" }] }),
    knowledgeCase("no-source", { sources: [] }),
    knowledgeCase("canned", {
      content: "人工客服暂时不在线，您可以先留言，我们会尽快联系您",
      sources: [{ docId: "d1", content: "c" }],
    }),
    knowledgeCase("failed", {
      status: "error",
      sources: [{ docId: "d1", content: "c" }],
    }),
    {
      id: "tool",
      status: "ok",
      kind: "tool",
      rounds: [
        { question: "q", reply: { content: "a", sources: [{ docId: "d1", content: "c" }] } },
      ],
    },
  ];
  assert.deepEqual(
    selectFaithfulnessCases(cases).map((item) => item.id),
    ["ok"],
  );
});

test("summarizeFaithfulness：统计翻转与断言减少", () => {
  const cases = [
    {
      ...knowledgeCase("flip"),
      faithfulnessV3: {
        faithful: true,
        unsupportedClaims: [],
        sourceCount: 25,
        judgeSpecVersion: "v3",
      },
    },
    {
      ...knowledgeCase("reduce"),
      faithfulnessV3: {
        faithful: false,
        unsupportedClaims: [],
        sourceCount: 8,
        judgeSpecVersion: "v3",
      },
    },
  ];
  const summary = summarizeFaithfulness(cases);
  assert.equal(summary.total, 2);
  assert.equal(summary.before.false, 2);
  assert.equal(summary.after.true, 1);
  assert.deepEqual(
    summary.flippedToFaithful.map((row) => row.id),
    ["flip"],
  );
  assert.deepEqual(
    summary.claimsReduced.map((row) => row.id),
    ["flip", "reduce"],
  );
});

test("parseFaithfulnessArgs：默认值与 --limit", () => {
  assert.deepEqual(parseFaithfulnessArgs(["detail.json"]), {
    input: "detail.json",
    out: null,
    concurrency: 3,
    limit: 0,
  });
  assert.equal(parseFaithfulnessArgs(["d.json", "--limit", "5"]).limit, 5);
});
