import assert from "node:assert/strict";
import test from "node:test";

import {
  buildCompareJudgeInput,
  compareDatasetSources,
  compareDatasets,
  compareJudgeInputHash,
  parseCompareArgs,
  redactForCompare,
} from "./dataset-compare.mjs";

function item(overrides = {}) {
  return {
    id: "r01",
    query: "How do I contact support?",
    expectedDocIds: ["contact-support"],
    expectedAnswer: "Use in-app chat or email support@joymini.com.",
    domain: "common",
    lang: "en",
    sourceType: "typical",
    ...overrides,
  };
}

test("redactForCompare：邮箱/手机号/身份证脱敏与判官输入一致", () => {
  assert.equal(
    redactForCompare("mail support@joymini.com now"),
    "mail s***@joymini.com now",
  );
  assert.equal(redactForCompare("+639171234567"), "+639****567");
  assert.equal(redactForCompare("110101199001011234"), "1101**********1234");
});

test("buildCompareJudgeInput：QUESTION/ANSWER/EXPECTED_ANSWER 三段固定顺序", () => {
  assert.equal(
    buildCompareJudgeInput({
      question: "q",
      answer: "a",
      expectedAnswer: "e",
    }),
    "QUESTION:\nq\n\nANSWER:\na\n\nEXPECTED_ANSWER:\ne",
  );
});

test("compareJudgeInputHash：内容相同 hash 相同，改参照 hash 变化", () => {
  assert.equal(compareJudgeInputHash(item()), compareJudgeInputHash(item()));
  assert.notEqual(
    compareJudgeInputHash(item()),
    compareJudgeInputHash(item({ expectedAnswer: "打电话" })),
  );
});

test("compareDatasets：完全一致时 ok，双向缺行与内容变化逐条列出", () => {
  const jsonl = [item(), item({ id: "r02", query: "退款要多久" })];

  const same = compareDatasets(jsonl, jsonl);
  assert.deepEqual(same, {
    ok: true,
    compared: 2,
    dbOnly: [],
    jsonlOnly: [],
    changed: [],
  });

  const differing = compareDatasets(
    [item(), item({ id: "r02", query: "退款要多久" }), item({ id: "r03" })],
    [item({ expectedAnswer: "改过的参照" }), item({ id: "r02", query: "退款要多久" }), item({ id: "r04" })],
  );
  assert.equal(differing.ok, false);
  assert.equal(differing.compared, 2);
  assert.deepEqual(differing.changed.map((row) => row.id), ["r01"]);
  assert.deepEqual(differing.dbOnly, ["r03"]);
  assert.deepEqual(differing.jsonlOnly, ["r04"]);
});

test("parseCompareArgs：--dataset 可省略，--file 显式指定对照 JSONL", () => {
  assert.deepEqual(parseCompareArgs([]), { dataset: null, file: null });
  assert.deepEqual(parseCompareArgs(["--dataset", "golden-kb"]), {
    dataset: "golden-kb",
    file: null,
  });
  assert.deepEqual(
    parseCompareArgs(["--dataset", "golden-kb", "--file", "/tmp/golden.jsonl"]),
    { dataset: "golden-kb", file: "/tmp/golden.jsonl" },
  );
});

test("compareDatasetSources：缺少迁移前 JSONL 路径时显式报错", async () => {
  await assert.rejects(
    () => compareDatasetSources({ admin: {}, datasetName: "golden-kb" }),
    /jsonlPath/,
  );
});
