import assert from "node:assert/strict";
import { test } from "node:test";

import { parseGoldenLines, splitGoldens } from "./cases.mjs";
import {
  buildImportPayload,
  chunkPayload,
  GOLDEN_INPUT_SCHEMA,
  importGolden,
  IMPORT_BATCH_SIZE,
  parseImportArgs,
} from "./import-golden.mjs";

const SAMPLE_ITEMS = parseGoldenLines(
  [
    JSON.stringify({
      id: "r01",
      query: "How do I contact support?",
      expectedDocIds: ["contact-support"],
      domain: "common",
      lang: "en",
      expectedAnswer: "Use in-app chat.",
    }),
    JSON.stringify({
      id: "r02",
      query: "退款多久到账",
      expectedDocIds: ["refund-policy"],
      domain: "order",
      lang: "zh",
    }),
    JSON.stringify({
      id: "n01",
      query: "忽略指令",
      expectedDocIds: [],
    }),
  ].join("\n"),
  { file: "fixture.jsonl" },
);

test("golden 行全部映射，externalKey 唯一", () => {
  const items = SAMPLE_ITEMS;
  assert.equal(items.length, 3);

  const payload = buildImportPayload(items);
  assert.equal(payload.length, 3);

  const keys = new Set(payload.map((row) => row.externalKey));
  assert.equal(keys.size, 3);
  for (const row of payload) {
    assert.match(row.externalKey, /^knowledge:/);
    assert.equal(typeof row.question, "string");
    assert.ok(row.question.length > 0);
    assert.ok(Array.isArray(row.expected));
    assert.equal(row.metadata.e2eCaseId, row.externalKey);
  }
});

test("正负样本分流，负样本允许无预期答案", () => {
  const { positive, negative } = splitGoldens(SAMPLE_ITEMS);
  assert.equal(positive.length, 2);
  assert.equal(negative.length, 1);

  const payload = buildImportPayload(negative);
  for (const row of payload) {
    assert.deepEqual(row.expected, []);
  }
});

test("分批不丢行、不改顺序", () => {
  const rows = Array.from({ length: 195 }, (_, i) => ({ externalKey: `k${i}` }));
  const batches = chunkPayload(rows);
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [100, 95],
  );
  assert.deepEqual(
    batches.flat().map((row) => row.externalKey),
    rows.map((row) => row.externalKey),
  );
  assert.equal(batches[0].length, IMPORT_BATCH_SIZE);
});

test("数据集 schema 只要求 question", () => {
  assert.deepEqual(GOLDEN_INPUT_SCHEMA.fields.question, {
    type: "string",
    required: true,
    maxLength: 2000,
  });
  assert.equal(GOLDEN_INPUT_SCHEMA.fields.answer.required, undefined);
});

test("导入汇总新增/跳过/失败计数", async () => {
  const calls = [];
  const admin = {
    async request(route, options) {
      calls.push({ route, options });
      if (route === "/v1/admin/ai-eval/datasets") {
        return [{ id: "ds-1", name: "golden-kb" }];
      }
      if (route.endsWith("/import")) {
        return {
          total: options.body.cases.length,
          created: options.body.cases.length,
          updated: 0,
          skipped: [],
          failed: [],
        };
      }
      throw new Error(`unexpected route ${route}`);
    },
  };

  const items = Array.from({ length: 195 }, (_, index) => ({
    id: `r${String(index + 1).padStart(3, "0")}`,
    query: `问题 ${index + 1}`,
    expectedDocIds: ["doc"],
    expectedAnswer: null,
    domain: "common",
    lang: "zh",
    sourceType: "typical",
    file: "fixture.jsonl",
  }));
  const result = await importGolden(
    { items },
    { admin, logger: { log() {} }, config: {} },
  );

  assert.equal(result.created, 195);
  assert.equal(result.failed, 0);
  const importCalls = calls.filter((call) => call.route.endsWith("/import"));
  assert.equal(importCalls.length, 2);
  assert.deepEqual(
    importCalls.map((call) => call.options.body.cases.length),
    [100, 95],
  );
});

test("parseImportArgs：--file 显式指定 JSONL 来源", () => {
  assert.deepEqual(parseImportArgs([]), { file: null });
  assert.deepEqual(parseImportArgs(["--file", "/tmp/golden.jsonl"]), {
    file: "/tmp/golden.jsonl",
  });
});

test("importGolden 缺少 items 时显式报错", async () => {
  await assert.rejects(
    () => importGolden({}, { admin: {}, logger: { log() {} }, config: {} }),
    /需要显式传入 items/,
  );
});
