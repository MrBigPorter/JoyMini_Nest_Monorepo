import assert from "node:assert/strict";
import { test } from "node:test";

import { loadGoldens, splitGoldens } from "./cases.mjs";
import {
  buildImportPayload,
  chunkPayload,
  GOLDEN_INPUT_SCHEMA,
  importGolden,
  IMPORT_BATCH_SIZE,
} from "./import-golden.mjs";

test("195 条 golden 全部映射，externalKey 唯一", () => {
  const items = loadGoldens();
  assert.equal(items.length, 195);

  const payload = buildImportPayload(items);
  assert.equal(payload.length, 195);

  const keys = new Set(payload.map((row) => row.externalKey));
  assert.equal(keys.size, 195);
  for (const row of payload) {
    assert.match(row.externalKey, /^knowledge:/);
    assert.equal(typeof row.question, "string");
    assert.ok(row.question.length > 0);
    assert.ok(Array.isArray(row.expected));
    assert.equal(row.metadata.e2eCaseId, row.externalKey);
  }
});

test("正负样本保持 163 / 32，负样本允许无预期答案", () => {
  const { positive, negative } = splitGoldens(loadGoldens());
  assert.equal(positive.length, 163);
  assert.equal(negative.length, 32);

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

  const items = loadGoldens();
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
