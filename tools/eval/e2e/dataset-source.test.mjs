import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DATASET_SOURCE_ENV,
  buildGoldenFingerprintParts,
  fetchDatasetCases,
  loadDataset,
  loadGoldensFromJsonl,
  mapDbCaseToGoldenItem,
  resolveDatasetName,
  resolveDatasetSource,
  resolveRunVersionIds,
} from "./dataset-source.mjs";
import { GOLDEN_FILES, loadGoldens } from "./cases.mjs";

/** 用两页假数据模拟管理端数据集详情。 */
function fakeApi({ datasets, pages, failDetail = null }) {
  return {
    calls: [],
    async request(route) {
      this.calls.push(route);
      if (route === "/v1/admin/ai-eval/datasets") return datasets;
      if (failDetail) throw failDetail;
      const page = Number(new URLSearchParams(route.split("?")[1]).get("page"));
      return pages[page - 1];
    },
  };
}

function dbRow(overrides = {}) {
  return {
    id: "case-1",
    externalKey: "knowledge:refund-1",
    question: "退款要多久",
    expected: ["refund-policy"],
    expectedAnswer: "7 个工作日",
    metadata: {
      e2eCaseId: "knowledge:refund-1",
      domain: "refund",
      lang: "zh",
      sourceType: "golden",
      goldenFile: "tools/eval/rag/golden.jsonl",
    },
    ...overrides,
  };
}

test("resolveDatasetSource：默认 db，jsonl 直通，未知值回落并标降级", () => {
  assert.deepEqual(resolveDatasetSource({}), {
    source: "db",
    requested: null,
    degraded: false,
    reason: null,
  });
  assert.equal(resolveDatasetSource({ [DATASET_SOURCE_ENV]: "jsonl" }).source, "jsonl");
  const db = resolveDatasetSource({ [DATASET_SOURCE_ENV]: " DB " });
  assert.deepEqual(db, { source: "db", requested: "db", degraded: false, reason: null });
  const typo = resolveDatasetSource({ [DATASET_SOURCE_ENV]: "postgres" });
  assert.equal(typo.source, "jsonl");
  assert.equal(typo.degraded, true);
  assert.match(typo.reason, /unknown EVAL_DATASET_SOURCE=postgres/);
});

test("resolveDatasetName：显式值优先，默认 golden-kb", () => {
  assert.equal(resolveDatasetName({}), "golden-kb");
  assert.equal(resolveDatasetName({ EVAL_GOLDEN_DATASET: " custom " }), "custom");
});

/** 版本解析用的假管理端：记录调用，按需返回激活/未激活状态。 */
function versionAdmin({ activeVersion = { id: "dsv-1", version: 2 }, mapping } = {}) {
  const calls = [];
  return {
    calls,
    async listEvalDatasets() {
      calls.push("datasets");
      return [{ id: "ds-1", name: "golden-kb" }];
    },
    async getActiveEvalDatasetVersion(id) {
      calls.push(`active:${id}`);
      if (!activeVersion) throw new Error("404 dataset 尚未发布任何版本");
      return activeVersion;
    },
    async publishEvalDatasetVersion(id) {
      calls.push(`publish:${id}`);
      return { version: { id: "dsv-new", version: 3 }, created: true };
    },
    async listEvalVariableMappings() {
      calls.push("mappings");
      return mapping === undefined
        ? [
            {
              id: "map-1",
              key: "judge-input-v5",
              activeVersion: { id: "mapv-1", version: 1 },
            },
          ]
        : mapping;
    },
    async listEvalVariableMappingVersions(id) {
      calls.push(`mapping-versions:${id}`);
      return [{ id: "mapv-latest", version: 2 }];
    },
    async activateEvalVariableMappingVersion(mappingId, versionId) {
      calls.push(`activate:${mappingId}:${versionId}`);
      return { activeVersion: { id: versionId, version: 2 } };
    },
  };
}

test("resolveRunVersionIds：已有激活版本时直接返回两枚 id", async () => {
  const admin = versionAdmin();
  const ids = await resolveRunVersionIds(admin, { logger: { warn() {} } });
  assert.equal(ids.datasetVersionId, "dsv-1");
  assert.equal(ids.datasetVersion, 2);
  assert.equal(ids.variableMappingVersionId, "mapv-1");
  assert.equal(admin.calls.includes("publish:ds-1"), false);
});

test("resolveRunVersionIds：数据集无激活版本时发布并采用新版本", async () => {
  const admin = versionAdmin({ activeVersion: null });
  const ids = await resolveRunVersionIds(admin, { logger: { warn() {} } });
  assert.equal(ids.datasetVersionId, "dsv-new");
  assert.equal(ids.datasetVersion, 3);
  assert.ok(admin.calls.includes("publish:ds-1"));
});

test("resolveRunVersionIds：映射无激活版本时激活最新版", async () => {
  const admin = versionAdmin({
    mapping: [{ id: "map-1", key: "judge-input-v5", activeVersion: null }],
  });
  const ids = await resolveRunVersionIds(admin, { logger: { warn() {} } });
  assert.equal(ids.variableMappingVersionId, "mapv-latest");
  assert.ok(admin.calls.includes("activate:map-1:mapv-latest"));
});

test("resolveRunVersionIds：数据集或内置映射缺失时明确报错", async () => {
  const noDataset = versionAdmin();
  noDataset.listEvalDatasets = async () => [];
  await assert.rejects(
    () => resolveRunVersionIds(noDataset, { logger: { warn() {} } }),
    /not found.*import-golden/,
  );

  const noMapping = versionAdmin({ mapping: [] });
  await assert.rejects(
    () => resolveRunVersionIds(noMapping, { logger: { warn() {} } }),
    /judge-input-v5 不存在/,
  );
});

test("mapDbCaseToGoldenItem：剥 knowledge: 前缀，字段映射与 JSONL 同形", () => {
  const item = mapDbCaseToGoldenItem(dbRow());
  assert.deepEqual(item, {
    id: "refund-1",
    query: "退款要多久",
    expectedDocIds: ["refund-policy"],
    expectedAnswer: "7 个工作日",
    domain: "refund",
    lang: "zh",
    sourceType: "golden",
    file: "tools/eval/rag/golden.jsonl",
  });

  // 负样本：空 expected 与空白 expectedAnswer 归一
  const negative = mapDbCaseToGoldenItem(
    dbRow({ externalKey: "knowledge:neg-1", expected: [], expectedAnswer: "  " }),
  );
  assert.deepEqual(negative.expectedDocIds, []);
  assert.equal(negative.expectedAnswer, null);

  // 没有 externalKey 的手工用例退回 metadata / id，仍可用于装配
  const manual = mapDbCaseToGoldenItem(
    dbRow({ externalKey: null, metadata: { e2eCaseId: "knowledge:manual-1" } }),
  );
  assert.equal(manual.id, "manual-1");
  assert.throws(() =>
    mapDbCaseToGoldenItem(dbRow({ externalKey: null, metadata: {}, id: "" })),
  );
});

test("fetchDatasetCases：按 casesTotal 分页取全", async () => {
  const api = fakeApi({
    datasets: [
      { id: "other", name: "not-it" },
      { id: "ds-1", name: "golden-kb" },
    ],
    pages: [
      { cases: [dbRow({ externalKey: "knowledge:a" })], casesTotal: 3 },
      { cases: [dbRow({ externalKey: "knowledge:b" })], casesTotal: 3 },
    ],
  });
  const rows = await fetchDatasetCases(api, { datasetName: "golden-kb" });
  assert.equal(rows.length, 2);
  assert.match(api.calls[1], /datasets\/ds-1\?page=1&pageSize=200/);
  assert.match(api.calls[2], /page=2&pageSize=200/);
});

test("fetchDatasetCases：数据集不存在时提示先导入", async () => {
  const api = fakeApi({ datasets: [], pages: [] });
  await assert.rejects(
    () => fetchDatasetCases(api, { datasetName: "golden-kb" }),
    /golden-kb not found.*import-golden/,
  );
});

test("loadDataset：db 成功返回 db 来源且不改写用例", async () => {
  const api = fakeApi({
    datasets: [{ id: "ds-1", name: "golden-kb" }],
    pages: [{ cases: [dbRow()], casesTotal: 1 }],
  });
  const dataset = await loadDataset({ source: "db", api, logger: { warn() {} } });
  assert.equal(dataset.source, "db");
  assert.equal(dataset.degraded, false);
  assert.equal(dataset.items.length, 1);
  assert.equal(dataset.items[0].id, "refund-1");
});

test("loadDataset：db 超时/5xx 回退 JSONL 并标 degraded，带原因", async () => {
  for (const failure of [
    Object.assign(new Error("timeout of 90000ms exceeded"), { code: "TIMEOUT" }),
    Object.assign(new Error("HTTP 500: internal error"), { status: 500 }),
  ]) {
    const api = fakeApi({
      datasets: [{ id: "ds-1", name: "golden-kb" }],
      pages: [],
      failDetail: failure,
    });
    const warnings = [];
    const dataset = await loadDataset({
      source: "db",
      api,
      logger: { warn: (message) => warnings.push(message) },
    });
    assert.equal(dataset.source, "jsonl");
    assert.equal(dataset.degraded, true);
    assert.match(dataset.reason, /db unavailable/);
    assert.match(dataset.reason, new RegExp(failure.message.split(" ")[0]));
    assert.equal(dataset.items.length, loadGoldens().length);
    assert.equal(warnings.length, 1);
  }
});

test("loadDataset：DB 与 JSONL 都失败时抛明确错误，不返回空集", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "eval-dataset-source-"));
  const [first, second] = GOLDEN_FILES;
  fs.mkdirSync(path.dirname(path.join(root, first)), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(root, second)), { recursive: true });
  fs.writeFileSync(path.join(root, first), "not-json\n");
  fs.writeFileSync(path.join(root, second), "");

  const api = fakeApi({
    datasets: [{ id: "ds-1", name: "golden-kb" }],
    pages: [],
    failDetail: new Error("HTTP 503: down"),
  });
  await assert.rejects(
    () => loadDataset({ source: "db", api, root, logger: { warn() {} } }),
    (error) => {
      assert.match(error.message, /dataset load failed/);
      assert.match(error.message, /HTTP 503/);
      assert.match(error.message, /jsonl fallback also failed/);
      return true;
    },
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test("回切演练：显式 jsonl 读 195 条，再切回 db 结果一致且不回写", async () => {
  const all = loadGoldens();
  const rows = all.map((item) => ({
    id: `db-${item.id}`,
    externalKey: `knowledge:${item.id}`,
    question: item.query,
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
  const api = fakeApi({
    datasets: [{ id: "ds-1", name: "golden-kb" }],
    pages: [{ cases: rows, casesTotal: rows.length }],
  });
  const writes = [];
  const originalRequest = api.request;
  api.request = function tracked(route, options) {
    if (options?.method) writes.push(`${options.method} ${route}`);
    return originalRequest.call(this, route, options);
  };

  const jsonl = await loadDataset({
    ...resolveDatasetSource({ [DATASET_SOURCE_ENV]: "jsonl" }),
    api,
    logger: { warn() {} },
  });
  assert.equal(jsonl.source, "jsonl");
  assert.equal(jsonl.items.length, 195);
  assert.equal(api.calls.length, 0);

  const db = await loadDataset({
    ...resolveDatasetSource({}),
    api,
    logger: { warn() {} },
  });
  assert.equal(db.source, "db");
  assert.equal(db.items.length, 195);
  assert.deepEqual(db.items, jsonl.items);
  assert.deepEqual(writes, []);

  // 再切回 jsonl：结果仍与 db 一致（回切不删不改 DB 数据）
  const back = await loadDataset({
    ...resolveDatasetSource({ [DATASET_SOURCE_ENV]: "jsonl" }),
    api,
    logger: { warn() {} },
  });
  assert.deepEqual(back.items, db.items);
});

test("loadGoldensFromJsonl：空题库视为失败", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "eval-dataset-empty-"));
  for (const relative of GOLDEN_FILES) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), "");
  }
  assert.throws(() => loadGoldensFromJsonl(root), /JSONL dataset is empty/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("buildGoldenFingerprintParts：jsonl 用原文，db 用规范化内容且随答案变化", () => {
  const items = loadGoldens();
  const jsonlParts = buildGoldenFingerprintParts({ source: "jsonl", items });
  assert.equal(jsonlParts.length, GOLDEN_FILES.length);
  assert.match(jsonlParts[0], /"id"/);

  const dbParts = buildGoldenFingerprintParts({ source: "db", items: items.slice(0, 2) });
  assert.equal(dbParts.length, 1);
  assert.match(dbParts[0], /^db:/);

  const changed = buildGoldenFingerprintParts({
    source: "db",
    items: items.slice(0, 2).map((item, index) =>
      index === 0 ? { ...item, expectedAnswer: "改过的参照" } : item,
    ),
  });
  assert.notEqual(changed[0], dbParts[0]);
});
