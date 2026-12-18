import assert from "node:assert/strict";
import test from "node:test";

import {
  AUDIT_JUDGE_SPEC_VERSION,
  auditGoldenItems,
  classifyFactGrounding,
  collectGapItems,
  generateRequiredFactDrafts,
  normalizeAuditFacts,
  parseAuditArgs,
  proposeRequiredFactsFromApi,
  renderAuditMarkdown,
  renderDraftProposalMarkdown,
  selectAuditItems,
  splitExpectedAnswerFacts,
  summarizeAudit,
} from "./audit-golden-grounding.mjs";
import { buildGoldenFingerprintParts } from "./dataset-source.mjs";
import { buildExternalSnapshot } from "./external-sync.mjs";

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
    expectedAnswer: "3–5 个工作日原路退回（旧展示文本）",
    expectedDocIds: ["refund-policy"],
    requiredFacts: [
      {
        factId: "f-delay",
        factText: "退款 3–5 个工作日原路退回",
        sourceRefs: [{ docKey: "refund-policy", sectionPath: "退款时效" }],
      },
    ],
    ...overrides,
  };
}

test("normalizeAuditFacts：清洗字段、去重 factId 并保留来源引用", () => {
  const facts = normalizeAuditFacts([
    {
      factId: " f1 ",
      factText: " 事实一 ",
      sourceRefs: [
        { docKey: " refund-policy ", chunkId: " c1 ", unknown: "x" },
        { docKey: "  " },
      ],
    },
    { factId: "f1", factText: "重复的 factId 丢弃" },
    { factId: "", factText: "缺 factId" },
    { factId: "f2", factText: "" },
    null,
    "bad",
  ]);
  assert.deepEqual(facts, [
    {
      factId: "f1",
      factText: "事实一",
      sourceRefs: [{ docKey: "refund-policy", chunkId: "c1" }],
    },
  ]);
});

test("classifyFactGrounding：complete/incomplete 归 grounded，reference_gap/incorrect 按 factId 归 gap", () => {
  const facts = [
    {
      factId: "f1",
      factText: "退款 3–5 个工作日",
      sourceRefs: [{ docKey: "refund-policy" }],
    },
    {
      factId: "f2",
      factText: "原路退回",
      sourceRefs: [{ docKey: "refund-policy" }],
    },
  ];

  const complete = classifyFactGrounding({ verdict: "complete" }, facts);
  assert.equal(complete.status, "kb_grounded");
  assert.deepEqual(
    complete.facts.map((fact) => fact.status),
    ["kb_grounded", "kb_grounded"],
  );

  const incomplete = classifyFactGrounding(
    { verdict: "incomplete", missingFactIds: ["f2"] },
    facts,
  );
  assert.equal(incomplete.status, "kb_grounded");
  assert.deepEqual(incomplete.missingFactIds, ["f2"]);

  const gap = classifyFactGrounding(
    {
      verdict: "reference_gap",
      gapFactIds: ["f2", "not-a-fact"],
      reason: "KB 无出处",
    },
    facts,
  );
  assert.equal(gap.status, "kb_gap");
  assert.deepEqual(gap.gapFactIds, ["f2"]);
  assert.deepEqual(gap.gapFacts, ["原路退回"]);
  assert.deepEqual(
    gap.facts.map((fact) => fact.status),
    ["kb_grounded", "kb_gap"],
  );

  const conflict = classifyFactGrounding(
    {
      verdict: "incorrect",
      unsupportedClaims: ["原路退回"],
    },
    facts,
  );
  assert.equal(conflict.status, "kb_gap");
  assert.deepEqual(conflict.gapFactIds, ["f2"]);

  // 判官只给了 free-form 缺口描述时按文本定位；定位不到则整题事实记缺口。
  const freeText = classifyFactGrounding(
    {
      verdict: "reference_gap",
      gapFacts: ["退款 3–5 个工作日"],
      reason: "KB 无出处",
    },
    facts,
  );
  assert.deepEqual(freeText.gapFactIds, ["f1"]);

  const unknownFact = classifyFactGrounding(
    { verdict: "reference_gap", reason: "KB 无出处" },
    facts,
  );
  assert.deepEqual(unknownFact.gapFactIds, ["f1", "f2"]);

  assert.equal(classifyFactGrounding({}, facts).status, "audit_error");
  assert.equal(
    classifyFactGrounding({ errorKind: "timeout" }, facts).errorKind,
    "timeout",
  );
});

test("classifyFactGrounding：verdict 归一别名并按统一规则清洗列表", () => {
  const facts = [
    { factId: "f1", factText: "事实一" },
    { factId: "f2", factText: "事实二" },
  ];
  const gap = classifyFactGrounding(
    {
      verdict: " Reference Gap ",
      gapFactIds: [" f2 ", "f2", "", "f-other"],
      missingFactIds: [" f1 ", "f1", ""],
      reason: "KB 无出处",
    },
    facts,
  );
  assert.equal(gap.status, "kb_gap");
  assert.equal(gap.verdict, "reference_gap");
  assert.deepEqual(gap.gapFactIds, ["f2"]);
  assert.deepEqual(gap.missingFactIds, ["f1"]);

  const alias = classifyFactGrounding({ verdict: "Correct" }, facts);
  assert.equal(alias.status, "kb_grounded");
  assert.equal(alias.verdict, "complete");

  const unknown = classifyFactGrounding(
    { verdict: "mostly", reason: "?" },
    facts,
  );
  assert.equal(unknown.status, "audit_error");
  assert.equal(unknown.verdict, "mostly");
});

test("selectAuditItems：只保留登记了 requiredFacts 的用例", () => {
  const items = [
    item(),
    item({ id: "no-facts", requiredFacts: [] }),
    item({ id: "bad-facts", requiredFacts: [{ factId: "f1", factText: "" }] }),
    item({ id: "no-query", query: "  " }),
  ];
  assert.deepEqual(
    selectAuditItems(items).map((entry) => entry.id),
    ["r1"],
  );
});

test("auditGoldenItems：grounded / gap 逐 fact 归类，缺口清单含 caseId/factId/factText/文档章节", async () => {
  const items = deepFreeze([
    item({ id: "grounded-1" }),
    item({
      id: "gap-1",
      query: "错件怎么退货？",
      expectedDocIds: ["return-wrong-item"],
      requiredFacts: [
        {
          factId: "f-path",
          factText: "My Orders → Request Return 路径",
          sourceRefs: [{ docKey: "return-wrong-item", chunkId: "c-wrong" }],
        },
        {
          factId: "f-photo",
          factText: "需上传商品照片",
          sourceRefs: [{ docKey: "return-wrong-item" }],
        },
      ],
    }),
    item({ id: "boom-1", query: "判官超时用例？" }),
  ]);
  const snapshot = JSON.stringify(items);
  const payloads = [];
  let boomCalls = 0;
  const judge = async (payload) => {
    payloads.push(payload);
    if (payload.question === "退款多久到账？") {
      return {
        verdict: "complete",
        reason: "KB 支持",
        judgePromptVersion: "correctness-v4",
        judgeSpecVersion: payload.judgeSpecVersion,
      };
    }
    if (payload.question === "错件怎么退货？") {
      return {
        verdict: "reference_gap",
        gapFactIds: ["f-path"],
        reason: "return-wrong-item 无此路径",
        judgePromptVersion: "correctness-v4",
        judgeSpecVersion: payload.judgeSpecVersion,
      };
    }
    boomCalls += 1;
    throw new Error("upstream timeout");
  };
  const result = await auditGoldenItems({
    items,
    documents: [
      { docId: "refund-policy", title: "退款政策" },
      { docId: "return-wrong-item", title: "错件退货" },
    ],
    chaptersByDoc: {
      "return-wrong-item": [{ section: "退货申请" }, { chunkIndex: 2 }],
    },
    judge,
  });

  assert.equal(JSON.stringify(items), snapshot, "用例内容不得被修改");
  assert.equal(payloads.length, 3);
  assert.ok(
    payloads.every((p) => p.judgeSpecVersion === AUDIT_JUDGE_SPEC_VERSION),
  );
  assert.equal(AUDIT_JUDGE_SPEC_VERSION, "v8");
  assert.deepEqual(payloads[0].requiredFacts, [
    {
      factId: "f-delay",
      factText: "退款 3–5 个工作日原路退回",
      sourceRefs: [{ docKey: "refund-policy", sectionPath: "退款时效" }],
    },
  ]);
  assert.equal(payloads[0].answer, "退款 3–5 个工作日原路退回");
  assert.equal(payloads[0].expectedAnswer, undefined);
  assert.deepEqual(payloads[0].expectedDocIds, ["refund-policy"]);
  assert.deepEqual(payloads[1].expectedDocIds, ["return-wrong-item"]);
  assert.deepEqual(payloads[1].citedChunkIds, ["c-wrong"]);
  assert.equal(boomCalls, 1);

  const byId = Object.fromEntries(
    result.map((entry) => [entry.caseId, entry]),
  );
  assert.equal(byId["grounded-1"].status, "kb_grounded");
  assert.equal(byId["grounded-1"].judgePromptVersion, "correctness-v4");
  assert.deepEqual(
    byId["grounded-1"].facts.map((fact) => fact.status),
    ["kb_grounded"],
  );

  assert.equal(byId["gap-1"].status, "kb_gap");
  assert.deepEqual(byId["gap-1"].gapFactIds, ["f-path"]);
  assert.deepEqual(
    byId["gap-1"].facts.map((fact) => [fact.factId, fact.status]),
    [
      ["f-path", "kb_gap"],
      ["f-photo", "kb_grounded"],
    ],
  );
  assert.deepEqual(byId["gap-1"].checkedDocs, [
    {
      docId: "return-wrong-item",
      title: "错件退货",
      chapters: ["退货申请", "chunk#2"],
    },
  ]);

  assert.equal(byId["boom-1"].status, "audit_error");
  assert.ok(byId["boom-1"].errorKind);

  const gaps = collectGapItems(result);
  assert.equal(gaps.length, 1);
  assert.deepEqual(gaps[0], {
    caseId: "gap-1",
    question: "错件怎么退货？",
    factId: "f-path",
    factText: "My Orders → Request Return 路径",
    sourceRefs: [
      { docKey: "return-wrong-item", chunkId: "c-wrong" },
    ],
    checkedDocs: [
      {
        docId: "return-wrong-item",
        title: "错件退货",
        chapters: ["退货申请", "chunk#2"],
      },
    ],
  });

  const summary = summarizeAudit(result);
  assert.deepEqual(
    {
      total: summary.total,
      grounded: summary.kbGrounded,
      gap: summary.kbGap,
      err: summary.auditError,
      totalFacts: summary.totalFacts,
      groundedFacts: summary.groundedFacts,
      gapFacts: summary.gapFacts,
      errorFacts: summary.auditErrorFacts,
    },
    {
      total: 3,
      grounded: 1,
      gap: 1,
      err: 1,
      totalFacts: 4,
      groundedFacts: 2,
      gapFacts: 1,
      errorFacts: 1,
    },
  );
  assert.equal(summary.kbGapRate, 1 / 2);

  const markdown = renderAuditMarkdown({
    auditVersion: "v2",
    judgeSpecVersion: "v8",
    judgePromptVersion: "correctness-v4",
    dataset: { name: "golden", version: 1, offline: true },
    summary,
    gaps,
    entries: result,
  });
  assert.match(markdown, /gap-1/);
  assert.match(markdown, /f-path/);
  assert.match(markdown, /My Orders → Request Return 路径/);
  assert.match(markdown, /错件退货/);
  assert.match(markdown, /退货申请/);
  assert.match(markdown, /不计回答错误/);
});

test("auditGoldenItems：重复运行结果一致且不产生写操作", async () => {
  const items = [
    item({
      id: "repeat-1",
      requiredFacts: [
        {
          factId: "f1",
          factText: "事实一",
          sourceRefs: [{ docKey: "refund-policy" }],
        },
        {
          factId: "f2",
          factText: "事实二",
          sourceRefs: [{ docKey: "refund-policy" }],
        },
      ],
    }),
  ];
  const calls = [];
  const judge = async (payload) => {
    calls.push(structuredClone(payload));
    return {
      verdict: "reference_gap",
      gapFactIds: ["f2"],
      reason: "KB 无出处",
      judgePromptVersion: "correctness-v4",
    };
  };
  const options = {
    items,
    documents: [{ docId: "refund-policy", title: "退款政策" }],
    chaptersByDoc: { "refund-policy": [{ section: "退款时效" }] },
    judge,
  };
  const first = await auditGoldenItems(options);
  const second = await auditGoldenItems(options);
  assert.deepEqual(first, second);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    first.map((entry) => entry.status),
    ["kb_gap"],
  );
});

test("splitExpectedAnswerFacts：按行与句末标点切分、去列表前缀并去重", () => {
  assert.deepEqual(
    splitExpectedAnswerFacts(
      "1. Refund takes 3-5 business days. Original payment method.\n- 退款 3–5 个工作日原路退回；原支付渠道退回。\n退款 3–5 个工作日原路退回",
    ),
    [
      "Refund takes 3-5 business days",
      "Original payment method",
      "退款 3–5 个工作日原路退回",
      "原支付渠道退回",
    ],
  );
  assert.deepEqual(splitExpectedAnswerFacts(""), []);
  assert.deepEqual(splitExpectedAnswerFacts(null), []);
});

test("generateRequiredFactDrafts：从 expectedAnswer + 激活 KB 生成确定性草案（draft: true）", () => {
  const items = [
    {
      id: "r1",
      query: "退款多久到账？",
      expectedAnswer:
        "退款 3–5 个工作日原路退回。\n会员生日可获得神秘礼盒。",
      expectedDocIds: ["refund-policy"],
      requiredFacts: [
        {
          factId: "old",
          factText: "既有必答事实",
          sourceRefs: [{ docKey: "refund-policy" }],
        },
      ],
    },
    { id: "no-answer", query: "没有预期答案", expectedAnswer: "" },
  ];
  const input = deepFreeze(structuredClone(items));
  const chunksByDoc = {
    "refund-policy": [
      {
        id: "c-refund",
        chunkIndex: 0,
        headingPath: "退款时效",
        content: "退款将在 3–5 个工作日内原路退回至原支付渠道。",
      },
      {
        id: "c-pay",
        chunkIndex: 1,
        headingPath: "支付方式",
        content: "支持 GCash 与银行卡。",
      },
    ],
    "other-doc": [
      { id: "c-other", chunkIndex: 0, content: "积分可在结算时兑换现金。" },
    ],
  };
  const options = {
    items: input,
    documents: [
      { docId: "refund-policy", title: "退款政策" },
      { docId: "other-doc", title: "其他" },
    ],
    chunksByDoc,
    dataset: { name: "golden", version: 3, offline: true },
    generatedAt: "2026-12-19T00:00:00.000Z",
  };
  const first = generateRequiredFactDrafts(options);
  const second = generateRequiredFactDrafts(options);
  assert.deepEqual(first, second);
  assert.equal(first.draft, true);
  assert.equal(first.proposalVersion, "v1");
  assert.deepEqual(first.summary, {
    totalCases: 1,
    totalFacts: 2,
    matchedFacts: 1,
    unmatchedFacts: 1,
  });
  assert.equal(first.drafts.length, 1);
  const draft = first.drafts[0];
  assert.equal(draft.draft, true);
  assert.equal(draft.caseId, "r1");
  assert.deepEqual(
    draft.requiredFacts.map((fact) => fact.factId),
    ["f-1", "f-2"],
  );
  assert.deepEqual(draft.requiredFacts[0], {
    factId: "f-1",
    factText: "退款 3–5 个工作日原路退回",
    sourceRefs: [
      {
        docKey: "refund-policy",
        chunkId: "c-refund",
        sectionPath: "退款时效",
      },
    ],
  });
  assert.deepEqual(draft.requiredFacts[1].sourceRefs, []);
  assert.deepEqual(draft.unmatchedFactIds, ["f-2"]);
  assert.deepEqual(draft.checkedDocs, [
    { docKey: "refund-policy", title: "退款政策" },
  ]);
  assert.deepEqual(
    items,
    input,
    "生成草案不得修改原用例或既有 requiredFacts",
  );
  const markdown = renderDraftProposalMarkdown(first);
  assert.match(markdown, /draft: true/);
  assert.match(markdown, /仅供人工确认/);
  assert.match(markdown, /f-1/);
  assert.match(markdown, /未匹配到 KB 来源/);
});

test("proposeRequiredFactsFromApi：草案只读且不改用例与数据集指纹", async () => {
  const items = deepFreeze([
    {
      id: "r1",
      query: "退款多久到账？",
      expectedAnswer: "退款 3–5 个工作日原路退回。",
      expectedDocIds: ["refund-policy"],
      requiredFacts: [
        {
          factId: "old",
          factText: "既有必答事实",
          sourceRefs: [{ docKey: "refund-policy" }],
        },
      ],
    },
  ]);
  const snapshot = JSON.stringify(items);
  const goldenPartsBefore = buildGoldenFingerprintParts({ items });
  const externalCases = items.map((entry) => ({
    id: entry.id,
    question: entry.query,
    expectedAnswer: entry.expectedAnswer,
    requiredFacts: entry.requiredFacts,
  }));
  const fingerprint = (parts) => parts.join("\u0001");
  const externalBefore = buildExternalSnapshot(externalCases, { fingerprint });

  const readCalls = [];
  const chunksByDoc = {
    "refund-policy": [
      {
        id: "c-refund",
        chunkIndex: 0,
        headingPath: "退款时效",
        content: "退款将在 3–5 个工作日内原路退回。",
      },
    ],
  };
  const allowedReadMethods = new Set(["getChunksByDocId"]);
  const api = new Proxy(
    {},
    {
      get(_target, property) {
        if (typeof property !== "string") return undefined;
        if (!allowedReadMethods.has(property)) {
          throw new Error(`草案不得访问非只读接口：${String(property)}`);
        }
        return async (docId) => {
          readCalls.push([property, docId]);
          return chunksByDoc[docId] ?? [];
        };
      },
    },
  );

  const result = await proposeRequiredFactsFromApi({
    items,
    documents: [{ docId: "refund-policy", title: "退款政策" }],
    api,
    generatedAt: "2026-12-19T00:00:00.000Z",
  });

  assert.deepEqual(readCalls, [["getChunksByDocId", "refund-policy"]]);
  assert.equal(result.draft, true);
  assert.equal(result.drafts[0].draft, true);
  assert.deepEqual(result.drafts[0].requiredFacts[0].sourceRefs, [
    {
      docKey: "refund-policy",
      chunkId: "c-refund",
      sectionPath: "退款时效",
    },
  ]);
  assert.equal(JSON.stringify(items), snapshot, "草案不得修改用例内容");
  assert.deepEqual(
    buildGoldenFingerprintParts({ items }),
    goldenPartsBefore,
    "草案不得改变 golden 指纹片段",
  );
  const externalAfter = buildExternalSnapshot(
    items.map((entry) => ({
      id: entry.id,
      question: entry.query,
      expectedAnswer: entry.expectedAnswer,
      requiredFacts: entry.requiredFacts,
    })),
    { fingerprint },
  );
  assert.deepEqual(externalAfter, externalBefore, "草案不得改变数据集指纹");
});

test("parseAuditArgs：解析数据集参数、--out 与草案选项", () => {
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
    proposeRequiredFacts: false,
    proposeOut: null,
  });
  const proposal = parseAuditArgs([
    "--propose-required-facts",
    "--propose-out=tmp/drafts",
  ]);
  assert.equal(proposal.proposeRequiredFacts, true);
  assert.equal(proposal.proposeOut, "tmp/drafts");
});
