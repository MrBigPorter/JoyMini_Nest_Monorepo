import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  AUDIT_JUDGE_SPEC_VERSION,
  AUDIT_LEGACY_JUDGE_SPEC_VERSION,
  AUDIT_VERSION,
  applyScopeAnalysis,
  auditExitCode,
  auditGoldenItems,
  classifyFactGrounding,
  collectDeterministicAuditErrorList,
  collectDeterministicAuditErrors,
  collectGapItems,
  collectScopeWarnings,
  generateRequiredFactDrafts,
  main,
  normalizeAuditFacts,
  optionalScopeMarker,
  parseAuditArgs,
  proposeRequiredFactsFromApi,
  renderAuditMarkdown,
  renderDraftProposalMarkdown,
  selectAuditItems,
  splitExpectedAnswerFacts,
  suggestFactEssentiality,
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

const DOCUMENTS = [
  {
    id: "uuid-refund",
    docId: "refund-policy",
    title: "退款政策",
    activeVersion: 1,
    isActive: true,
    deletedAt: null,
  },
  {
    id: "uuid-return",
    docId: "return-wrong-item",
    title: "错件退货",
    activeVersion: 1,
    isActive: true,
    deletedAt: null,
  },
];
const VERSIONS_BY_DOC = {
  "refund-policy": [
    { id: "ver-refund-1", documentId: "uuid-refund", version: 1 },
  ],
  "return-wrong-item": [
    { id: "ver-return-1", documentId: "uuid-return", version: 1 },
  ],
};
const CHUNKS_BY_DOC = {
  "refund-policy": [
    {
      id: "c-refund",
      chunkIndex: 0,
      documentVersion: 1,
      headingPath: "退款时效",
      content: "退款将在 3–5 个工作日内原路退回。",
    },
  ],
  "return-wrong-item": [
    {
      id: "c-wrong",
      chunkIndex: 0,
      documentVersion: 1,
      headingPath: "退货申请",
      content: "My Orders → Request Return。",
    },
    {
      id: "c-photo",
      chunkIndex: 1,
      documentVersion: 1,
      headingPath: "商品照片",
      content: "需上传商品照片。",
    },
  ],
};

const EXACT_REF = Object.freeze({
  documentVersionId: "ver-refund-1",
  docKey: "refund-policy",
  chunkId: "c-refund",
  sectionPath: "退款时效",
});

const EXACT_RETURN_PATH_REF = Object.freeze({
  documentVersionId: "ver-return-1",
  docKey: "return-wrong-item",
  chunkId: "c-wrong",
  sectionPath: "退货申请",
});

const EXACT_RETURN_PHOTO_REF = Object.freeze({
  documentVersionId: "ver-return-1",
  docKey: "return-wrong-item",
  chunkId: "c-photo",
  sectionPath: "商品照片",
});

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
        essentiality: "must_have",
        sourceRefs: [{ ...EXACT_REF }],
      },
    ],
    ...overrides,
  };
}

function kbInputs(overrides = {}) {
  return {
    documents: DOCUMENTS,
    versionsByDoc: VERSIONS_BY_DOC,
    chunksByDoc: CHUNKS_BY_DOC,
    ...overrides,
  };
}

test("normalizeAuditFacts：清洗字段、去重 factId、保留合法 essentiality 与来源引用", () => {
  const facts = normalizeAuditFacts([
    {
      factId: " f1 ",
      factText: " 事实一 ",
      essentiality: " must_have ",
      sourceRefs: [
        { docKey: " refund-policy ", chunkId: " c1 ", unknown: "x" },
        { docKey: "  " },
      ],
    },
    { factId: "f1", factText: "重复的 factId 丢弃", essentiality: "supporting" },
    { factId: "f2", factText: "缺等级不推断", sourceRefs: [{ docKey: "refund-policy" }] },
    { factId: "f3", factText: "非法等级不保留", essentiality: "required" },
    { factId: "", factText: "缺 factId" },
    { factId: "f4", factText: "" },
    null,
    "bad",
  ]);
  assert.deepEqual(facts, [
    {
      factId: "f1",
      factText: "事实一",
      essentiality: "must_have",
      sourceRefs: [{ docKey: "refund-policy", chunkId: "c1" }],
    },
    {
      factId: "f2",
      factText: "缺等级不推断",
      sourceRefs: [{ docKey: "refund-policy" }],
    },
    {
      factId: "f3",
      factText: "非法等级不保留",
      sourceRefs: [],
    },
  ]);
});

test("optionalScopeMarker / suggestFactEssentiality：识别明显可选或相邻表述", () => {
  assert.equal(optionalScopeMarker("退款 3–5 个工作日原路退回"), null);
  assert.equal(optionalScopeMarker("另外，会员生日可获得神秘礼盒"), "另外/此外");
  assert.equal(optionalScopeMarker("Optional: gift wrapping"), "可选");
  assert.equal(suggestFactEssentiality("另外，会员生日可获得神秘礼盒"), "supporting");
  assert.equal(suggestFactEssentiality("退款 3–5 个工作日原路退回"), "must_have");
});

test("classifyFactGrounding：complete/incomplete 归 grounded，reference_gap/incorrect 按 factId 归 gap", () => {
  const facts = [
    {
      factId: "f1",
      factText: "退款 3–5 个工作日",
      essentiality: "must_have",
      sourceRefs: [{ docKey: "refund-policy" }],
    },
    {
      factId: "f2",
      factText: "原路退回",
      essentiality: "supporting",
      sourceRefs: [{ docKey: "refund-policy" }],
    },
  ];

  const complete = classifyFactGrounding({ verdict: "complete" }, facts);
  assert.equal(complete.status, "kb_grounded");
  assert.deepEqual(
    complete.facts.map((fact) => fact.verdict),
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
  assert.equal(gap.facts[1].verdict, "kb_gap");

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

test("collectDeterministicAuditErrors：grounded 用例无确定性错误，重复运行一致", () => {
  const items = deepFreeze([item()]);
  const options = { items, ...kbInputs() };
  const first = collectDeterministicAuditErrors(options);
  const second = collectDeterministicAuditErrors(options);
  assert.deepEqual(first, []);
  assert.deepEqual(first, second);
});

test("collectDeterministicAuditErrors：章节错配 / 越界文档 / 无 must_have / 缺等级 / 来源不精确都是字段级确定性错误", () => {
  // 章节错配
  const mismatch = item({
    id: "mismatch",
    requiredFacts: [
      {
        factId: "f-delay",
        factText: "退款 3–5 个工作日原路退回",
        essentiality: "must_have",
        sourceRefs: [{ ...EXACT_REF, sectionPath: "错误章节" }],
      },
    ],
  });
  const mismatchErrors = collectDeterministicAuditErrors({
    items: [mismatch],
    ...kbInputs(),
  });
  assert.equal(mismatchErrors.length, 1);
  assert.deepEqual(
    {
      caseId: mismatchErrors[0].caseId,
      factId: mismatchErrors[0].factId,
      factText: mismatchErrors[0].factText,
      question: mismatchErrors[0].question,
      field: mismatchErrors[0].field,
      code: mismatchErrors[0].code,
    },
    {
      caseId: "mismatch",
      factId: "f-delay",
      factText: "退款 3–5 个工作日原路退回",
      question: "退款多久到账？",
      field: "requiredFacts[0].sourceRefs[0].sectionPath",
      code: "section_path_mismatch",
    },
  );
  assert.match(mismatchErrors[0].reason, /错误章节/);
  assert.match(mismatchErrors[0].reason, /退款时效/);

  // 越界文档：来源 docKey 不在 expectedDocIds 中
  const outOfScope = item({
    id: "out-of-scope",
    expectedDocIds: ["refund-policy"],
    requiredFacts: [
      {
        factId: "f-wrong",
        factText: "错件退货路径",
        essentiality: "must_have",
        sourceRefs: [{ ...EXACT_RETURN_PATH_REF }],
      },
    ],
  });
  const outOfScopeErrors = collectDeterministicAuditErrors({
    items: [outOfScope],
    ...kbInputs(),
  });
  assert.deepEqual(
    outOfScopeErrors.map((error) => [error.code, error.field]),
    [["doc_not_in_expected_doc_ids", "requiredFacts[0].sourceRefs.docKey"]],
  );
  assert.match(outOfScopeErrors[0].reason, /return-wrong-item/);

  // 无 must_have：全部 supporting
  const noMustHave = item({
    id: "no-must-have",
    requiredFacts: [
      {
        factId: "f-sup",
        factText: "客服可协助查询进度",
        essentiality: "supporting",
        sourceRefs: [{ docKey: "refund-policy" }],
      },
    ],
  });
  assert.deepEqual(
    collectDeterministicAuditErrors({ items: [noMustHave], ...kbInputs() }).map(
      (error) => [error.caseId, error.code, error.field],
    ),
    [["no-must-have", "must_have_required", "requiredFacts"]],
  );

  // 缺等级：不推断默认 must_have
  const missingEssentiality = item({
    id: "missing-essentiality",
    requiredFacts: [
      {
        factId: "f-legacy",
        factText: "退款 3–5 个工作日原路退回",
        sourceRefs: [{ docKey: "refund-policy" }],
      },
    ],
  });
  assert.deepEqual(
    collectDeterministicAuditErrors({
      items: [missingEssentiality],
      ...kbInputs(),
    }).map((error) => [error.code, error.field]),
    [
      ["required", "requiredFacts[0].essentiality"],
      ["must_have_required", "requiredFacts"],
    ],
  );

  // must_have 只有 docKey 级别来源
  const docLevelOnly = item({
    id: "doc-level-only",
    requiredFacts: [
      {
        factId: "f-delay",
        factText: "退款 3–5 个工作日原路退回",
        essentiality: "must_have",
        sourceRefs: [{ docKey: "refund-policy" }],
      },
    ],
  });
  assert.deepEqual(
    collectDeterministicAuditErrors({
      items: [docLevelOnly],
      ...kbInputs(),
    }).map((error) => [error.code, error.field]),
    [["exact_source_required", "requiredFacts[0].sourceRefs"]],
  );
});

test("collectDeterministicAuditErrors：激活版本变化导致来源过期/分块版本不匹配", () => {
  const staleDocs = [
    { ...DOCUMENTS[0], activeVersion: 2 },
    DOCUMENTS[1],
  ];
  const errors = collectDeterministicAuditErrors({
    items: [item()],
    ...kbInputs({ documents: staleDocs }),
  });
  assert.deepEqual(
    errors.map((error) => [error.code, error.field]),
    [
      [
        "stale_document_version",
        "requiredFacts[0].sourceRefs[0].documentVersionId",
      ],
      ["chunk_version_mismatch", "requiredFacts[0].sourceRefs[0].chunkId"],
    ],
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
          essentiality: "must_have",
          sourceRefs: [{ ...EXACT_RETURN_PATH_REF }],
        },
        {
          factId: "f-photo",
          factText: "需上传商品照片",
          essentiality: "must_have",
          sourceRefs: [{ ...EXACT_RETURN_PHOTO_REF }],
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
        judgePromptVersion: "correctness-v5",
        judgeSpecVersion: payload.judgeSpecVersion,
      };
    }
    if (payload.question === "错件怎么退货？") {
      return {
        verdict: "reference_gap",
        gapFactIds: ["f-path"],
        reason: "return-wrong-item 无此路径",
        judgePromptVersion: "correctness-v5",
        judgeSpecVersion: payload.judgeSpecVersion,
      };
    }
    boomCalls += 1;
    throw new Error("upstream timeout");
  };
  const result = await auditGoldenItems({
    items,
    ...kbInputs(),
    chaptersByDoc: {
      "return-wrong-item": [{ section: "退货申请" }, { chunkIndex: 2 }],
    },
    judge,
  });

  assert.equal(JSON.stringify(items), snapshot, "用例内容不得被修改");
  assert.equal(payloads.length, 3);
  assert.equal(AUDIT_VERSION, "v3");
  assert.equal(AUDIT_JUDGE_SPEC_VERSION, "v9");
  assert.equal(AUDIT_LEGACY_JUDGE_SPEC_VERSION, "v8");
  assert.ok(
    payloads.every((p) => p.judgeSpecVersion === AUDIT_JUDGE_SPEC_VERSION),
  );
  // v9 审计请求把每条待核事实按 must_have 送入判官，逐条核验 KB 支持。
  assert.deepEqual(payloads[0].requiredFacts, [
    {
      factId: "f-delay",
      factText: "退款 3–5 个工作日原路退回",
      essentiality: "must_have",
      sourceRefs: [{ ...EXACT_REF }],
    },
  ]);
  assert.equal(payloads[0].answer, "退款 3–5 个工作日原路退回");
  assert.equal(payloads[0].expectedAnswer, undefined);
  assert.deepEqual(payloads[0].expectedDocIds, ["refund-policy"]);
  assert.deepEqual(payloads[1].expectedDocIds, ["return-wrong-item"]);
  assert.deepEqual(payloads[1].citedChunkIds, ["c-wrong", "c-photo"]);
  assert.equal(boomCalls, 1);

  const byId = Object.fromEntries(
    result.map((entry) => [entry.caseId, entry]),
  );
  assert.equal(byId["grounded-1"].status, "kb_grounded");
  assert.equal(byId["grounded-1"].judgePromptVersion, "correctness-v5");
  assert.equal(byId["grounded-1"].contractVersion, "required_facts_v2");
  assert.deepEqual(byId["grounded-1"].deterministicErrors, []);
  assert.deepEqual(byId["grounded-1"].scopeWarnings, []);
  assert.deepEqual(
    byId["grounded-1"].facts.map((fact) => [fact.verdict, fact.essentiality]),
    [["kb_grounded", "must_have"]],
  );

  assert.equal(byId["gap-1"].status, "kb_gap");
  assert.deepEqual(byId["gap-1"].deterministicErrors, []);
  assert.deepEqual(byId["gap-1"].gapFactIds, ["f-path"]);
  assert.deepEqual(
    byId["gap-1"].facts.map((fact) => [fact.factId, fact.verdict]),
    [
      ["f-path", "kb_gap"],
      ["f-photo", "kb_grounded"],
    ],
  );
  assert.deepEqual(
    byId["gap-1"].scopeWarnings.map((warning) => [warning.code, warning.factId]),
    [["must_have_unsupported", "f-path"]],
  );
  assert.deepEqual(byId["gap-1"].checkedDocs, [
    {
      docId: "return-wrong-item",
      title: "错件退货",
      chapters: ["退货申请", "chunk#2", "商品照片"],
    },
  ]);

  assert.equal(byId["boom-1"].status, "audit_error");
  assert.ok(byId["boom-1"].errorKind);
  assert.deepEqual(byId["boom-1"].deterministicErrors, []);

  const gaps = collectGapItems(result);
  assert.equal(gaps.length, 1);
  assert.deepEqual(gaps[0], {
    caseId: "gap-1",
    question: "错件怎么退货？",
    factId: "f-path",
    factText: "My Orders → Request Return 路径",
    essentiality: "must_have",
    sourceRefs: [{ ...EXACT_RETURN_PATH_REF }],
    checkedDocs: [
      {
        docId: "return-wrong-item",
        title: "错件退货",
        chapters: ["退货申请", "chunk#2", "商品照片"],
      },
    ],
  });

  const scopeWarnings = collectScopeWarnings(result);
  assert.deepEqual(
    scopeWarnings.map((warning) => [warning.caseId, warning.factId, warning.code]),
    [["gap-1", "f-path", "must_have_unsupported"]],
  );
  assert.equal(scopeWarnings[0].question, "错件怎么退货？");
  assert.equal(scopeWarnings[0].essentiality, "must_have");
  assert.ok(scopeWarnings[0].reason);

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
    auditVersion: "v3",
    datasetContractVersion: "required_facts_v2",
    judgeSpecVersion: "v9",
    judgePromptVersion: "correctness-v5",
    dataset: { name: "golden", version: 1, offline: true },
    summary,
    deterministicErrors: [],
    scopeWarnings,
    gapList: gaps,
    entries: result,
  });
  assert.match(markdown, /gap-1/);
  assert.match(markdown, /f-path/);
  assert.match(markdown, /My Orders → Request Return 路径/);
  assert.match(markdown, /错件退货/);
  assert.match(markdown, /退货申请/);
  assert.match(markdown, /scopeWarnings/);
  assert.match(markdown, /must_have_unsupported/);
  assert.match(markdown, /不计回答错误/);
});

test("applyScopeAnalysis / auditGoldenItems：可选事实标 must_have 与 supporting 无 KB 支持输出 scopeWarnings 且不误判 kb_gap", async () => {
  const items = deepFreeze([
    item({
      id: "scope-1",
      requiredFacts: [
        {
          factId: "f-core",
          factText: "退款 3–5 个工作日原路退回",
          essentiality: "must_have",
          sourceRefs: [{ ...EXACT_REF }],
        },
        {
          factId: "f-optional",
          factText: "另外，会员生日可获得神秘礼盒",
          essentiality: "must_have",
          sourceRefs: [{ ...EXACT_REF }],
        },
        {
          factId: "f-supporting",
          factText: "客服可协助查询退款进度",
          essentiality: "supporting",
          sourceRefs: [{ docKey: "refund-policy" }],
        },
      ],
    }),
  ]);
  const payloads = [];
  const judge = async (payload) => {
    payloads.push(payload);
    return {
      verdict: "reference_gap",
      gapFactIds: ["f-supporting"],
      reason: "supporting 事实 KB 无出处",
      judgePromptVersion: "correctness-v5",
      judgeSpecVersion: payload.judgeSpecVersion,
    };
  };
  const entries = await auditGoldenItems({
    items,
    ...kbInputs(),
    judge,
  });
  assert.equal(payloads.length, 1);
  assert.deepEqual(
    payloads[0].requiredFacts.map((fact) => [
      fact.factId,
      fact.essentiality,
    ]),
    [
      ["f-core", "must_have"],
      ["f-optional", "must_have"],
      ["f-supporting", "must_have"],
    ],
  );
  const entry = entries[0];
  assert.deepEqual(entry.deterministicErrors, []);
  // supporting 无 KB 支持不把用例降为 kb_gap
  assert.equal(entry.status, "kb_grounded");
  assert.deepEqual(
    entry.facts.map((fact) => [fact.factId, fact.verdict, fact.essentiality]),
    [
      ["f-core", "kb_grounded", "must_have"],
      ["f-optional", "kb_grounded", "must_have"],
      ["f-supporting", "kb_gap", "supporting"],
    ],
  );
  assert.deepEqual(
    entry.scopeWarnings.map((warning) => [
      warning.factId,
      warning.code,
      warning.essentiality,
    ]),
    [
      ["f-supporting", "supporting_unsupported", "supporting"],
      ["f-optional", "optional_marked_must_have", "must_have"],
    ],
  );
  for (const warning of entry.scopeWarnings) {
    assert.equal(warning.caseId, "scope-1");
    assert.ok(warning.factText);
    assert.ok(warning.reason);
  }
  assert.match(
    entry.scopeWarnings.find((w) => w.code === "optional_marked_must_have").reason,
    /另外/,
  );
  assert.deepEqual(collectGapItems(entries), []);
  assert.equal(collectScopeWarnings(entries).length, 2);
  assert.deepEqual(collectDeterministicAuditErrorList(entries), []);
});

test("auditGoldenItems：确定性错误先于语义检查记录但仍继续语义审计，重复运行结果一致且不产生写操作", async () => {
  const items = [
    item({
      id: "repeat-1",
      requiredFacts: [
        {
          factId: "f1",
          factText: "事实一",
          essentiality: "must_have",
          sourceRefs: [{ ...EXACT_REF, sectionPath: "错章节" }],
        },
        {
          factId: "f2",
          factText: "事实二",
          essentiality: "must_have",
          sourceRefs: [{ ...EXACT_REF }],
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
      judgePromptVersion: "correctness-v5",
      judgeSpecVersion: payload.judgeSpecVersion,
    };
  };
  const options = {
    items,
    ...kbInputs(),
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
  assert.deepEqual(
    first[0].deterministicErrors.map((error) => [error.code, error.field]),
    [["section_path_mismatch", "requiredFacts[0].sourceRefs[0].sectionPath"]],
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

test("generateRequiredFactDrafts：从 expectedAnswer + 激活 KB 生成草案（建议 essentiality + 精确来源，未解析留空标注）", () => {
  const items = [
    {
      id: "r1",
      query: "退款多久到账？",
      expectedAnswer:
        "退款 3–5 个工作日原路退回。\n另外，会员生日可获得神秘礼盒。",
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
  const documents = [
    {
      id: "uuid-refund",
      docId: "refund-policy",
      title: "退款政策",
      activeVersion: 1,
      isActive: true,
    },
    {
      id: "uuid-other",
      docId: "other-doc",
      title: "其他",
      activeVersion: 1,
      isActive: true,
    },
  ];
  const versionsByDoc = {
    "refund-policy": [
      { id: "ver-refund-draft", documentId: "uuid-refund", version: 1 },
      { id: "ver-refund-old", documentId: "uuid-refund", version: 0 },
    ],
    "other-doc": [
      { id: "ver-other-1", documentId: "uuid-other", version: 1 },
    ],
  };
  const chunksByDoc = {
    "refund-policy": [
      {
        id: "c-refund",
        chunkIndex: 0,
        documentVersion: 1,
        headingPath: "退款时效",
        content: "退款将在 3–5 个工作日内原路退回至原支付渠道。",
      },
      {
        id: "c-pay",
        chunkIndex: 1,
        documentVersion: 1,
        headingPath: "支付方式",
        content: "支持 GCash 与银行卡。",
      },
    ],
    "other-doc": [
      {
        id: "c-other",
        chunkIndex: 0,
        documentVersion: 1,
        content: "积分可在结算时兑换现金。",
      },
    ],
  };
  const options = {
    items: input,
    documents,
    versionsByDoc,
    chunksByDoc,
    dataset: { name: "golden", version: 3, offline: true },
    generatedAt: "2026-12-19T00:00:00.000Z",
  };
  const first = generateRequiredFactDrafts(options);
  const second = generateRequiredFactDrafts(options);
  assert.deepEqual(first, second);
  assert.equal(first.draft, true);
  assert.equal(first.proposalVersion, "v2");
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
    draft.requiredFacts.map((fact) => [fact.factId, fact.essentiality]),
    [
      ["f-1", "must_have"],
      ["f-2", "supporting"],
    ],
  );
  assert.deepEqual(draft.requiredFacts[0], {
    factId: "f-1",
    factText: "退款 3–5 个工作日原路退回",
    essentiality: "must_have",
    sourceRefs: [
      {
        documentVersionId: "ver-refund-draft",
        docKey: "refund-policy",
        chunkId: "c-refund",
        sectionPath: "退款时效",
      },
    ],
    sourceResolved: true,
  });
  assert.deepEqual(draft.requiredFacts[1].sourceRefs, []);
  assert.equal(draft.requiredFacts[1].sourceResolved, false);
  assert.equal(draft.requiredFacts[1].unresolved, true);
  assert.match(draft.requiredFacts[1].unresolvedReason, /精确来源/);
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
  assert.match(markdown, /\[must_have\]/);
  assert.match(markdown, /\[supporting\]/);
  assert.match(markdown, /精确来源：documentVersionId=ver-refund-draft/);
  assert.match(markdown, /未解析：来源留空/);
});

test("generateRequiredFactDrafts：缺少激活版本行时来源留空并标记 unresolved", () => {
  const result = generateRequiredFactDrafts({
    items: [
      {
        id: "r1",
        query: "退款多久到账？",
        expectedAnswer: "退款 3–5 个工作日原路退回。",
        expectedDocIds: ["refund-policy"],
      },
    ],
    documents: [DOCUMENTS[0]],
    versionsByDoc: {},
    chunksByDoc: CHUNKS_BY_DOC,
    generatedAt: "2026-12-19T00:00:00.000Z",
  });
  const fact = result.drafts[0].requiredFacts[0];
  assert.deepEqual(fact.sourceRefs, []);
  assert.equal(fact.sourceResolved, false);
  assert.equal(fact.unresolved, true);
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
  const documents = [DOCUMENTS[0]];
  const chunksByDoc = {
    "refund-policy": [
      {
        id: "c-refund",
        chunkIndex: 0,
        documentVersion: 1,
        headingPath: "退款时效",
        content: "退款将在 3–5 个工作日内原路退回。",
      },
    ],
  };
  const versionsByDoc = {
    "refund-policy": [
      { id: "ver-refund-1", documentId: "uuid-refund", version: 1 },
    ],
  };
  const allowedReadMethods = new Set([
    "getChunksByDocId",
    "getDocVersionsByDocId",
  ]);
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
          return property === "getChunksByDocId"
            ? chunksByDoc[docId] ?? []
            : versionsByDoc[docId] ?? [];
        };
      },
    },
  );

  const result = await proposeRequiredFactsFromApi({
    items,
    documents,
    api,
    generatedAt: "2026-12-19T00:00:00.000Z",
  });

  assert.deepEqual(readCalls, [
    ["getChunksByDocId", "refund-policy"],
    ["getDocVersionsByDocId", "refund-policy"],
  ]);
  assert.equal(result.draft, true);
  assert.equal(result.drafts[0].draft, true);
  assert.deepEqual(result.drafts[0].requiredFacts[0], {
    factId: "f-1",
    factText: "退款 3–5 个工作日原路退回",
    essentiality: "must_have",
    sourceRefs: [
      {
        documentVersionId: "ver-refund-1",
        docKey: "refund-policy",
        chunkId: "c-refund",
        sectionPath: "退款时效",
      },
    ],
    sourceResolved: true,
  });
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

function fakeReadOnlyAdmin({
  items = [],
  allowJudge = true,
  allowDraftReads = false,
} = {}) {
  const calls = [];
  const allowed = new Set([
    "listDocuments",
    "getDocVersions",
    "getDocChunks",
    "documentUuid",
    ...(allowJudge ? ["judgeFaithfulness"] : []),
    ...(allowDraftReads
      ? ["getChunksByDocId", "getDocVersionsByDocId"]
      : []),
  ]);
  return new Proxy(
    {},
    {
      get(_target, property) {
        if (typeof property !== "string") return undefined;
        if (property === "calls") return calls;
        if (!allowed.has(property)) {
          throw new Error(`审计不得访问未授权/写接口：${String(property)}`);
        }
        if (property === "listDocuments") {
          return async () => {
            calls.push([property]);
            return DOCUMENTS;
          };
        }
        if (property === "documentUuid") {
          return async (docId) => {
            calls.push([property, docId]);
            return DOCUMENTS.find((doc) => doc.docId === docId)?.id ?? null;
          };
        }
        if (property === "getDocVersions") {
          return async (uuid) => {
            calls.push([property, uuid]);
            const doc = DOCUMENTS.find((row) => row.id === uuid);
            return { list: VERSIONS_BY_DOC[doc?.docId] ?? [] };
          };
        }
        if (property === "getDocChunks") {
          return async (uuid) => {
            calls.push([property, uuid]);
            const doc = DOCUMENTS.find((row) => row.id === uuid);
            return CHUNKS_BY_DOC[doc?.docId] ?? [];
          };
        }
        if (property === "getChunksByDocId") {
          return async (docId) => {
            calls.push([property, docId]);
            return CHUNKS_BY_DOC[docId] ?? [];
          };
        }
        if (property === "getDocVersionsByDocId") {
          return async (docId) => {
            calls.push([property, docId]);
            return VERSIONS_BY_DOC[docId] ?? [];
          };
        }
        return async (payload) => {
          calls.push([property, payload.question]);
          return {
            verdict: "complete",
            reason: "KB 支持",
            judgeSpecVersion: payload.judgeSpecVersion,
            judgePromptVersion: "correctness-v5",
          };
        };
      },
    },
  );
}

test("main：v3 报告字段齐全、只写独立报告目录、不改用例与指纹、重复运行稳定", async () => {
  const items = deepFreeze([item()]);
  const snapshot = JSON.stringify(items);
  const goldenPartsBefore = buildGoldenFingerprintParts({ items });
  const admin = fakeReadOnlyAdmin({ items });
  const loadDataset = async () => ({
    items,
    offline: true,
    provenance: {
      datasetName: "golden",
      version: 3,
      versionId: "ver-ds-3",
      contentHash: "hash-3",
    },
  });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-v3-"));
  try {
    const first = await main({}, ["--out", outDir], { admin, loadDataset });
    const firstJson = fs.readFileSync(
      path.join(outDir, "golden-grounding.json"),
      "utf8",
    );
    const second = await main({}, ["--out", outDir], { admin, loadDataset });
    const secondJson = fs.readFileSync(
      path.join(outDir, "golden-grounding.json"),
      "utf8",
    );
    assert.deepEqual(fs.readdirSync(outDir).sort(), [
      "golden-grounding.json",
      "summary.md",
    ]);
    assert.equal(first.exitCode, 0);
    assert.equal(auditExitCode(first.result), 0);
    assert.equal(first.result.auditVersion, "v3");
    assert.equal(first.result.datasetContractVersion, "required_facts_v2");
    assert.equal(first.result.judgeSpecVersion, "v9");
    assert.equal(first.result.judgePromptVersion, "correctness-v5");
    assert.deepEqual(first.result.deterministicErrors, []);
    assert.deepEqual(first.result.scopeWarnings, []);
    assert.deepEqual(first.result.gapList, []);
    assert.equal(first.result.entries[0].facts[0].verdict, "kb_grounded");
    // 重复运行同输入：除 generatedAt 外结果稳定
    assert.deepEqual(
      { ...JSON.parse(firstJson), generatedAt: null },
      { ...JSON.parse(secondJson), generatedAt: null },
    );
    assert.equal(second.exitCode, 0);
    assert.equal(JSON.stringify(items), snapshot, "用例内容不得被修改");
    assert.deepEqual(
      buildGoldenFingerprintParts({ items }),
      goldenPartsBefore,
      "数据集指纹不得被修改",
    );
    assert.ok(
      admin.calls.some(([name]) => name === "getDocVersions"),
      "应读取只读版本快照",
    );
    assert.ok(
      admin.calls.some(([name]) => name === "getDocChunks"),
      "应读取只读激活分块",
    );
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("main：确定性错误仍完整落盘但退出码非 0，报告含字段级错误与查过的文档/章节", async () => {
  const items = deepFreeze([
    item({
      id: "bad-source",
      requiredFacts: [
        {
          factId: "f-delay",
          factText: "退款 3–5 个工作日原路退回",
          essentiality: "must_have",
          sourceRefs: [{ ...EXACT_REF, sectionPath: "错误章节" }],
        },
      ],
    }),
  ]);
  const admin = fakeReadOnlyAdmin({ items });
  const loadDataset = async () => ({
    items,
    offline: true,
    provenance: {
      datasetName: "golden",
      version: 3,
      versionId: "ver-ds-3",
      contentHash: "hash-3",
    },
  });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-v3-err-"));
  try {
    const { exitCode, result } = await main({}, ["--out", outDir], {
      admin,
      loadDataset,
    });
    assert.equal(exitCode, 1);
    assert.equal(auditExitCode(result), 1);
    assert.deepEqual(fs.readdirSync(outDir).sort(), [
      "golden-grounding.json",
      "summary.md",
    ]);
    const written = JSON.parse(
      fs.readFileSync(path.join(outDir, "golden-grounding.json"), "utf8"),
    );
    assert.equal(written.auditVersion, "v3");
    assert.deepEqual(
      written.deterministicErrors.map((error) => [
        error.caseId,
        error.factId,
        error.code,
        error.field,
      ]),
      [
        [
          "bad-source",
          "f-delay",
          "section_path_mismatch",
          "requiredFacts[0].sourceRefs[0].sectionPath",
        ],
      ],
    );
    assert.equal(written.entries[0].status, "kb_grounded");
    assert.equal(written.entries[0].facts[0].verdict, "kb_grounded");
    const markdown = fs.readFileSync(path.join(outDir, "summary.md"), "utf8");
    assert.match(markdown, /确定性错误/);
    assert.match(markdown, /section_path_mismatch/);
    assert.match(markdown, /退款 3–5 个工作日原路退回/);
    assert.match(markdown, /退款政策/);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("main --propose-required-facts：只在独立草案目录落盘、不调用写接口/判官、用例与指纹不变", async () => {
  const items = deepFreeze([
    {
      id: "r1",
      query: "退款多久到账？",
      expectedAnswer: "退款 3–5 个工作日原路退回。\n另外，会员生日可获得神秘礼盒。",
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
  const admin = fakeReadOnlyAdmin({
    items,
    allowJudge: false,
    allowDraftReads: true,
  });
  const loadDataset = async () => ({
    items,
    offline: true,
    provenance: {
      datasetName: "golden",
      version: 3,
      versionId: "ver-ds-3",
      contentHash: "hash-3",
    },
  });
  const draftDir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-draft-v2-"));
  try {
    const { result, exitCode } = await main(
      {},
      ["--propose-required-facts", "--propose-out", draftDir],
      { admin, loadDataset },
    );
    assert.equal(exitCode, 0);
    assert.equal(result.draft, true);
    assert.equal(result.proposalVersion, "v2");
    assert.deepEqual(fs.readdirSync(draftDir).sort(), [
      "required-facts-drafts.json",
      "summary.md",
    ]);
    assert.deepEqual(
      result.drafts[0].requiredFacts.map((fact) => [
        fact.factId,
        fact.essentiality,
        fact.sourceResolved,
      ]),
      [
        ["f-1", "must_have", true],
        ["f-2", "supporting", false],
      ],
    );
    assert.deepEqual(result.drafts[0].requiredFacts[0].sourceRefs, [
      {
        documentVersionId: "ver-refund-1",
        docKey: "refund-policy",
        chunkId: "c-refund",
        sectionPath: "退款时效",
      },
    ]);
    assert.equal(result.drafts[0].requiredFacts[1].unresolved, true);
    assert.deepEqual(result.drafts[0].requiredFacts[1].sourceRefs, []);
    assert.ok(
      admin.calls.every(([name]) =>
        [
          "listDocuments",
          "getChunksByDocId",
          "getDocVersionsByDocId",
        ].includes(name),
      ),
    );
    assert.ok(
      !admin.calls.some(([name]) => name === "judgeFaithfulness"),
      "草案模式不得调用判官",
    );
    assert.equal(JSON.stringify(items), snapshot, "草案不得修改用例内容");
    assert.deepEqual(
      buildGoldenFingerprintParts({ items }),
      goldenPartsBefore,
      "草案不得改变数据集指纹",
    );
    const markdown = fs.readFileSync(path.join(draftDir, "summary.md"), "utf8");
    assert.match(markdown, /draft: true/);
    assert.match(markdown, /\[supporting\]/);
    assert.match(markdown, /未解析：来源留空/);
  } finally {
    fs.rmSync(draftDir, { recursive: true, force: true });
  }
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
