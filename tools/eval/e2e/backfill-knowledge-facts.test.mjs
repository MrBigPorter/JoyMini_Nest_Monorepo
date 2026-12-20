import assert from "node:assert/strict";
import test from "node:test";

import {
  BACKFILL_VERSION,
  parseBackfillArgs,
  renderBackfillMarkdown,
  runBackfill,
  selectBackfillDocuments,
  summarizeBackfill,
} from "./backfill-knowledge-facts.mjs";

function doc(overrides = {}) {
  return {
    id: "uuid-1",
    docId: "refund-policy",
    locale: "en",
    title: "Refund Policy",
    activeVersion: 2,
    version: 2,
    isActive: true,
    deletedAt: null,
    ...overrides,
  };
}

test("selectBackfillDocuments：只选激活且未停用文档，过滤后顺序稳定", () => {
  const docs = [
    doc({ id: "u-b", docId: "billing", locale: "en" }),
    doc({ id: "u-a", docId: "account", locale: "zh" }),
    doc({ id: "u-a2", docId: "account", locale: "en" }),
    doc({ id: "u-zero", docId: "draft-doc", activeVersion: 0 }),
    doc({ id: "u-off", docId: "disabled-doc", isActive: false }),
    doc({ id: "u-del", docId: "deleted-doc", deletedAt: new Date() }),
  ];
  assert.deepEqual(
    selectBackfillDocuments(docs).map((entry) => entry.id),
    ["u-a2", "u-a", "u-b"],
  );
  assert.deepEqual(
    selectBackfillDocuments(docs, { docIds: ["billing"] }).map(
      (entry) => entry.id,
    ),
    ["u-b"],
  );
  assert.deepEqual(
    selectBackfillDocuments(docs, { docIds: ["u-a"] }).map(
      (entry) => entry.id,
    ),
    ["u-a"],
  );
});

test("runBackfill：逐份触发并二次校验，成功与显式失败分别登记", async () => {
  const docs = [
    doc({ id: "u-ready", docId: "refund-policy", activeVersion: 2 }),
    doc({ id: "u-failed", docId: "coupon-rules", activeVersion: 1 }),
    doc({ id: "u-missing", docId: "wallet-guide", activeVersion: 3 }),
  ];
  const calls = [];
  const outcomes = {
    "u-ready": {
      extract: {
        status: "ready",
        factSetId: "fs-ready",
        reused: false,
        factCount: 2,
      },
      verify: {
        documentId: "u-ready",
        documentVersion: 2,
        status: "ready",
        extractorVersion: "knowledge-facts-v1",
        contentHash: "hash-ready",
        error: null,
        readyAt: "2026-12-19T00:00:00.000Z",
        facts: [
          {
            factId: "fact-1",
            condition: "all users",
            conclusion: "Refund arrives in 3-5 days",
            sourceChunkId: "chunk-1",
            sourceSectionPath: "Refund",
            ordinal: 0,
          },
          {
            factId: "fact-2",
            condition: "all users",
            conclusion: "Refund is free",
            sourceChunkId: "chunk-2",
            sourceSectionPath: "Fees",
            ordinal: 1,
          },
        ],
      },
    },
    "u-failed": {
      extract: {
        status: "failed",
        factSetId: "fs-failed",
        reused: false,
        factCount: 0,
        error: "extraction call failed: timeout",
      },
      verify: {
        documentId: "u-failed",
        documentVersion: 1,
        status: "failed",
        extractorVersion: "knowledge-facts-v1",
        contentHash: "hash-failed",
        error: "extraction call failed: timeout",
        readyAt: null,
        facts: [],
      },
    },
    "u-missing": {
      extract: {
        status: "pending",
        factSetId: "fs-pending",
        reused: false,
        factCount: 0,
      },
      verify: {
        documentId: "u-missing",
        documentVersion: 3,
        status: "none",
        extractorVersion: null,
        contentHash: null,
        error: null,
        readyAt: null,
        facts: [],
      },
    },
  };
  const api = {
    async extractVersionFacts(documentId, version) {
      calls.push(["extract", documentId, version]);
      return outcomes[documentId].extract;
    },
    async getVersionFacts(documentId, version) {
      calls.push(["facts", documentId, version]);
      return outcomes[documentId].verify;
    },
  };

  const first = await runBackfill({ documents: docs, api, concurrency: 2 });
  const second = await runBackfill({
    documents: docs,
    api,
    concurrency: 2,
  });
  assert.deepEqual(first, second);
  assert.equal(calls.length, 12);

  const byDoc = Object.fromEntries(first.map((entry) => [entry.docId, entry]));
  assert.equal(byDoc["refund-policy"].outcome, "success");
  assert.equal(byDoc["refund-policy"].explicitRecord, true);
  assert.equal(byDoc["refund-policy"].factCount, 2);
  assert.equal(byDoc["refund-policy"].status, "ready");
  assert.equal(byDoc["refund-policy"].error, null);

  assert.equal(byDoc["coupon-rules"].outcome, "failed");
  assert.equal(byDoc["coupon-rules"].explicitRecord, true);
  assert.equal(byDoc["coupon-rules"].factCount, 0);
  assert.match(byDoc["coupon-rules"].error, /timeout/);

  assert.equal(byDoc["wallet-guide"].outcome, "failed");
  assert.equal(byDoc["wallet-guide"].explicitRecord, false);
  assert.match(byDoc["wallet-guide"].error, /no fact set record/);

  const summary = summarizeBackfill(first);
  assert.deepEqual(summary, {
    total: 3,
    success: 1,
    failed: 2,
    explicitRecords: 2,
    missingExplicit: ["wallet-guide"],
    totalFacts: 2,
  });

  const markdown = renderBackfillMarkdown({
    backfillVersion: BACKFILL_VERSION,
    generatedAt: "2026-12-19T00:00:00.000Z",
    summary,
    missingRequestedDocs: [],
    entries: first,
  });
  assert.match(markdown, /成功清单/);
  assert.match(markdown, /失败清单/);
  assert.match(markdown, /refund-policy/);
  assert.match(markdown, /coupon-rules/);
  assert.match(markdown, /显式失败记录/);
  assert.match(markdown, /缺少显式失败记录/);
});

test("runBackfill：ready 但事实为空的版本不算成功且记显式缺口", async () => {
  const api = {
    async extractVersionFacts() {
      return { status: "ready", factSetId: "fs-empty", reused: false, factCount: 0 };
    },
    async getVersionFacts() {
      return {
        status: "ready",
        error: null,
        facts: [],
        extractorVersion: "knowledge-facts-v1",
        contentHash: "hash",
        readyAt: "2026-12-19T00:00:00.000Z",
      };
    },
  };
  const entries = await runBackfill({
    documents: [doc({ id: "u-empty", docId: "empty-doc" })],
    api,
  });
  assert.equal(entries[0].outcome, "failed");
  assert.equal(entries[0].explicitRecord, false);
  assert.match(entries[0].error, /no facts/);
});

test("parseBackfillArgs：解析 out / doc / concurrency", () => {
  assert.deepEqual(
    parseBackfillArgs([
      "--out",
      "tmp/backfill",
      "--doc=refund-policy",
      "--doc",
      "coupon-rules",
      "--concurrency",
      "3",
    ]),
    {
      out: "tmp/backfill",
      docIds: ["refund-policy", "coupon-rules"],
      concurrency: 3,
    },
  );
  assert.deepEqual(parseBackfillArgs([]), {
    out: null,
    docIds: [],
    concurrency: 2,
  });
  assert.throws(() => parseBackfillArgs(["--concurrency", "0"]));
  assert.throws(() => parseBackfillArgs(["--unknown"]));
});
