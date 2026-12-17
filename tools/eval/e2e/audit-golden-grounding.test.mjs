import assert from "node:assert/strict";
import test from "node:test";

import {
  AUDIT_JUDGE_SPEC_VERSION,
  auditGoldenItems,
  classifyGroundingVerdict,
  parseAuditArgs,
  renderAuditMarkdown,
  selectAuditItems,
  summarizeAudit,
} from "./audit-golden-grounding.mjs";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function item(overrides = {}) {
  return {
    id: "r1",
    query: "退款多久到账？",
    expectedAnswer: "3–5 个工作日原路退回",
    expectedDocIds: ["refund-policy"],
    ...overrides,
  };
}

test("classifyGroundingVerdict：complete/incomplete 归 kb_grounded，reference_gap/incorrect 归 kb_gap", () => {
  assert.equal(classifyGroundingVerdict({ verdict: "complete" }).status, "kb_grounded");
  const incomplete = classifyGroundingVerdict({
    verdict: "incomplete",
    missingFacts: ["到账时效"],
  });
  assert.equal(incomplete.status, "kb_grounded");
  assert.deepEqual(incomplete.missingFacts, ["到账时效"]);

  const gap = classifyGroundingVerdict({
    verdict: "reference_gap",
    gapFacts: ["wrong-item 退货路径"],
    reason: "KB 无出处",
  });
  assert.equal(gap.status, "kb_gap");
  assert.deepEqual(gap.gapFacts, ["wrong-item 退货路径"]);
  assert.equal(gap.reason, "KB 无出处");

  const conflict = classifyGroundingVerdict({
    verdict: "incorrect",
    unsupportedClaims: ["24 小时后不可退"],
  });
  assert.equal(conflict.status, "kb_gap");
  assert.deepEqual(conflict.gapFacts, ["24 小时后不可退"]);

  assert.equal(classifyGroundingVerdict({}).status, "audit_error");
  assert.equal(classifyGroundingVerdict({ errorKind: "timeout" }).errorKind, "timeout");
});

test("classifyGroundingVerdict：verdict 归一别名并按统一规则清洗事实列表", () => {
  const gap = classifyGroundingVerdict({
    verdict: " Reference Gap ",
    gapFacts: [
      " 缺口A ",
      "缺口A",
      "",
      "   ",
      "缺口B",
      42,
      ...Array.from({ length: 12 }, (_, i) => `缺口${i}`),
    ],
    missingFacts: [" 事实 ", "事实", ""],
    reason: "KB 无出处",
  });
  assert.equal(gap.status, "kb_gap");
  assert.equal(gap.verdict, "reference_gap");
  assert.equal(gap.gapFacts.length, 10);
  assert.deepEqual(gap.gapFacts.slice(0, 3), ["缺口A", "缺口B", "缺口0"]);
  assert.deepEqual(gap.missingFacts, ["事实"]);

  const alias = classifyGroundingVerdict({ verdict: "Correct" });
  assert.equal(alias.status, "kb_grounded");
  assert.equal(alias.verdict, "complete");

  const unknown = classifyGroundingVerdict({ verdict: "mostly", reason: "?" });
  assert.equal(unknown.status, "audit_error");
  assert.equal(unknown.verdict, "mostly");
});

test("selectAuditItems：只保留有 expectedAnswer 与 expectedDocIds 的用例", () => {
  const items = [
    item(),
    item({ id: "no-answer", expectedAnswer: "" }),
    item({ id: "no-docs", expectedDocIds: [] }),
    item({ id: "no-query", query: "  " }),
  ];
  assert.deepEqual(
    selectAuditItems(items).map((entry) => entry.id),
    ["r1"],
  );
});

test("auditGoldenItems：有出处 / 缺出处 / 判官失败分别归类，且不改动用例", async () => {
  const items = deepFreeze([
    item({ id: "grounded-1" }),
    item({
      id: "gap-1",
      query: "错件怎么退货？",
      expectedAnswer: "My Orders → Request Return",
      expectedDocIds: ["return-wrong-item"],
    }),
    item({ id: "grounded-2" }),
    item({ id: "boom-1", query: "判官超时用例？" }),
  ]);
  const snapshot = JSON.stringify(items);
  const payloads = [];
  const responses = {
    "退款多久到账？__grounded-1": {
      verdict: "complete",
      faithful: true,
      reason: "KB 支持",
      judgePromptVersion: "correctness-v3",
    },
    "错件怎么退货？__gap-1": {
      verdict: "reference_gap",
      faithful: null,
      gapFacts: ["My Orders → Request Return 路径"],
      reason: "KB 段落无此路径",
      judgePromptVersion: "correctness-v3",
    },
  };
  let grounded2Calls = 0;
  let boomCalls = 0;
  const result = await auditGoldenItems({
    items,
    documents: [
      { docId: "refund-policy", title: "退款政策" },
      { docId: "return-wrong-item", title: "错件退货" },
    ],
    chaptersByDoc: {
      "return-wrong-item": [{ section: "退货申请" }, { chunkIndex: 2 }],
    },
    judge: async (payload) => {
      payloads.push(payload);
      if (payload.question === "退款多久到账？") {
        grounded2Calls += 1;
        return {
          ...responses["退款多久到账？__grounded-1"],
          judgeSpecVersion: payload.judgeSpecVersion,
        };
      }
      if (payload.question === "错件怎么退货？") {
        return {
          ...responses[`${payload.question}__gap-1`],
          judgeSpecVersion: payload.judgeSpecVersion,
        };
      }
      boomCalls += 1;
      throw new Error("upstream timeout");
    },
  });

  assert.equal(JSON.stringify(items), snapshot, "用例内容不得被修改");
  assert.equal(payloads.length, 4);
  assert.ok(payloads.every((p) => p.judgeSpecVersion === AUDIT_JUDGE_SPEC_VERSION));
  assert.equal(payloads[0].answer, items[0].expectedAnswer);
  assert.equal(boomCalls, 1);

  const byId = Object.fromEntries(result.map((entry) => [entry.id, entry]));
  assert.equal(byId["grounded-1"].status, "kb_grounded");
  assert.equal(byId["grounded-2"].status, "kb_grounded");
  assert.equal(byId["grounded-1"].judgePromptVersion, "correctness-v3");
  assert.equal(byId["gap-1"].status, "kb_gap");
  assert.deepEqual(byId["gap-1"].gapFacts, ["My Orders → Request Return 路径"]);
  assert.deepEqual(byId["gap-1"].checkedDocs, [
    {
      docId: "return-wrong-item",
      title: "错件退货",
      chapters: ["退货申请", "chunk#2"],
    },
  ]);
  assert.equal(byId["boom-1"].status, "audit_error");
  assert.ok(byId["boom-1"].errorKind);

  const summary = summarizeAudit(result);
  assert.deepEqual(
    { total: summary.total, grounded: summary.kbGrounded, gap: summary.kbGap, err: summary.auditError },
    { total: 4, grounded: 2, gap: 1, err: 1 },
  );
  assert.equal(summary.kbGapRate, 1 / 3);

  const markdown = renderAuditMarkdown({
    auditVersion: "v1",
    judgeSpecVersion: "v7",
    judgePromptVersion: "correctness-v3",
    dataset: { name: "golden", version: 1, offline: true },
    summary,
    entries: result,
  });
  assert.match(markdown, /gap-1/);
  assert.match(markdown, /My Orders → Request Return 路径/);
  assert.match(markdown, /错件退货/);
  assert.match(markdown, /不计回答错误/);
});

test("parseAuditArgs：解析数据集参数与 --out", () => {
  const args = parseAuditArgs([
    "--dataset",
    "golden",
    "--version-id=v1",
    "--offline",
    "--out",
    "tmp/out",
  ]);
  assert.deepEqual(args, {
    dataset: "golden",
    versionId: "v1",
    offline: true,
    out: "tmp/out",
  });
});
