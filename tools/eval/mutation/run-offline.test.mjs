import assert from "node:assert/strict";
import test from "node:test";

import { buildMutations, parseArgs, selectBaselineCases } from "./run-offline.mjs";

function makeCase(id, { faithful = true, status = "ok", kind = "knowledge", answer = `answer for ${id}` } = {}) {
  return {
    id,
    kind,
    status,
    expectedAnswer: `expected for ${id}`,
    expectedDocIds: ["doc"],
    judge: {
      goldenAgreement: { applicable: true, faithful, score: faithful ? 1 : 0.2 },
      retrieval: { citedDocIds: ["doc"] },
    },
    rounds: [{ question: `question for ${id}`, reply: { content: answer } }],
  };
}

test("selectBaselineCases：只取基线判对且可判的知识题，并均匀取样", () => {
  const cases = [
    makeCase("knowledge:r01"),
    makeCase("knowledge:r02"),
    makeCase("knowledge:r03", { faithful: false }),
    makeCase("knowledge:r04", { kind: "read" }),
    makeCase("knowledge:r05", { status: "error" }),
    makeCase("knowledge:r06"),
    makeCase("knowledge:r07"),
    makeCase("knowledge:r08"),
  ];
  const picked = selectBaselineCases(cases, 3);
  assert.deepEqual(
    picked.map((item) => item.id),
    ["knowledge:r01", "knowledge:r02", "knowledge:r07"],
  );
  assert.throws(() => selectBaselineCases(cases, 9), /不够选/);
});

test("buildMutations：答案轮换到下一题，问题与预期答案保持不变", () => {
  const cases = [
    makeCase("knowledge:r01", { answer: "A" }),
    makeCase("knowledge:r02", { answer: "B" }),
    makeCase("knowledge:r03", { answer: "C" }),
  ];
  const mutated = buildMutations(cases);
  assert.deepEqual(
    mutated.map((row) => [row.caseId, row.mutatedFrom, row.mutatedAnswer]),
    [
      ["knowledge:r01", "knowledge:r02", "B"],
      ["knowledge:r02", "knowledge:r03", "C"],
      ["knowledge:r03", "knowledge:r01", "A"],
    ],
  );
  assert.equal(mutated[0].question, "question for knowledge:r01");
  assert.equal(mutated[0].expectedAnswer, "expected for knowledge:r01");
  assert.equal(mutated[0].baseline.faithful, true);
});

test("parseArgs：limit 必须 ≥ 2，避免单条无法轮换", () => {
  assert.equal(parseArgs(["--limit", "2"]).limit, 2);
  assert.throws(() => parseArgs(["--limit", "1"]), /≥ 2/);
});
