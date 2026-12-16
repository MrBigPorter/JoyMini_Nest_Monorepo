import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { parseGoldenLines } from "./cases.mjs";
import {
  buildGoldenExportText,
  exportGolden,
  parseExportArgs,
  toGoldenRow,
} from "./export-golden.mjs";
import { buildImportPayload } from "./import-golden.mjs";
import { mapDbCaseToGoldenItem } from "./dataset-source.mjs";

const GOLDENS = [
  {
    id: "r01",
    query: "How do I contact support?",
    expectedDocIds: ["contact-support"],
    expectedAnswer: "Use in-app chat or email support@joymini.com.",
    domain: "common",
    lang: "en",
    sourceType: "typical",
    file: "tools/eval/rag/golden.jsonl",
  },
  {
    id: "n01",
    query: "今天天气怎么样",
    expectedDocIds: [],
    expectedAnswer: null,
    domain: "common",
    lang: "zh",
    sourceType: "negative",
    file: "tools/eval/rag/golden.jsonl",
  },
];

function dbRows(items = GOLDENS) {
  return items.map((item, index) => ({
    id: `case-${index}`,
    externalKey: `knowledge:${item.id}`,
    question: item.query,
    answer: "",
    expect: {},
    expected: item.expectedDocIds,
    expectedAnswer: item.expectedAnswer,
    metadata: {
      e2eCaseId: `knowledge:${item.id}`,
      domain: item.domain,
      lang: item.lang,
      sourceType: item.sourceType,
      goldenFile: item.file,
    },
  }));
}

function fakeAdmin(rows) {
  return {
    async request(route) {
      if (route === "/v1/admin/ai-eval/datasets") {
        return [
          {
            id: "ds-1",
            name: "golden-kb",
            activeVersionId: "dsv-1",
          },
        ];
      }
      if (route === "/v1/admin/ai-eval/config/datasets/ds-1/versions/active") {
        return {
          id: "dsv-1",
          datasetId: "ds-1",
          version: 1,
          contentHash: "hash-v1",
        };
      }
      if (route.startsWith("/v1/admin/ai-eval/config/datasets/ds-1/versions/dsv-1/cases?")) {
        return { items: rows, total: rows.length, page: 1, pageSize: 200 };
      }
      throw new Error(`unexpected route ${route}`);
    },
  };
}

test("toGoldenRow：负样本省略 expectedAnswer，字段顺序固定", () => {
  const positive = toGoldenRow(mapDbCaseToGoldenItem(dbRows()[0]));
  assert.deepEqual(Object.keys(positive), [
    "id",
    "query",
    "expectedDocIds",
    "domain",
    "lang",
    "sourceType",
    "expectedAnswer",
  ]);
  const negative = toGoldenRow(mapDbCaseToGoldenItem(dbRows()[1]));
  assert.equal("expectedAnswer" in negative, false);
});

test("buildGoldenExportText：按 id 排序，同一输入字节稳定", () => {
  const items = dbRows().map(mapDbCaseToGoldenItem);
  const first = buildGoldenExportText(items);
  const second = buildGoldenExportText([...items].reverse());
  assert.equal(first, second);
  assert.equal(first.trim().split("\n").length, 2);
  assert.equal(first.startsWith('{"id":"n01"'), true);
});

test("exportGolden：导出的 JSONL 可被重新解析并再次导入且不重复", async () => {
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "eval-export-golden-"));
  let result;
  try {
    result = await exportGolden({
      admin: fakeAdmin(dbRows()),
      datasetName: "golden-kb",
      cacheRoot,
      logger: { log() {} },
    });
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
  assert.equal(result.rows, 2);

  const parsed = parseGoldenLines(result.text, { file: "export" });
  assert.equal(parsed.length, 2);
  assert.deepEqual(
    parsed.map((item) => item.id),
    ["n01", "r01"],
  );

  const payload = buildImportPayload(parsed);
  const keys = payload.map((row) => row.externalKey);
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(keys.sort(), ["knowledge:n01", "knowledge:r01"]);
  assert.equal(payload.find((row) => row.externalKey === "knowledge:n01").expectedAnswer, undefined);
});

test("parseExportArgs：--out 可省略", () => {
  assert.deepEqual(parseExportArgs([]), { out: null });
  assert.deepEqual(parseExportArgs(["--out", "x.jsonl"]), { out: "x.jsonl" });
});
