import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DATASET_SOURCE_ENV,
  applyDatasetArgsToEnv,
  assertDatasetSourceEnv,
  buildDatasetReportFields,
  buildGoldenFingerprintParts,
  fetchDatasetCases,
  loadDataset,
  mapDbCaseToGoldenItem,
  parseDatasetArgs,
  resolveDatasetName,
  resolveDatasetVersionId,
  resolveOfflineMode,
  resolveRunVersionIds,
} from "./dataset-source.mjs";

function tempCacheRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "eval-dataset-source-"));
}

function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

function dbRow(overrides = {}) {
  return {
    id: "case-1",
    externalKey: "knowledge:refund-1",
    question: "退款要多久",
    answer: "",
    expect: {},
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

function versionRow(id, version, contentHash = `hash-v${version}`) {
  return { id, version, datasetId: "ds-1", contentHash };
}

/**
 * 假管理端：按共享缓存的真实路由返回数据集/版本/版本用例分页。
 * 所有数据可通过 api.state 在测试中修改（例如模拟后端故障或新版本）。
 */
function fakeCacheApi({
  datasets = [{ id: "ds-1", name: "golden-kb", activeVersionId: "dsv-2" }],
  versionsByDataset = {
    "ds-1": [versionRow("dsv-2", 2), versionRow("dsv-1", 1)],
  },
  casesByVersion = {
    "dsv-2": [dbRow()],
    "dsv-1": [dbRow({ question: "旧版本问题", externalKey: "knowledge:old-1" })],
  },
  failWith = null,
} = {}) {
  const state = { datasets, versionsByDataset, casesByVersion, failWith };
  const calls = [];
  async function request(route) {
    calls.push(route);
    if (state.failWith) throw state.failWith;
    if (route === "/v1/admin/ai-eval/datasets") return state.datasets;
    const versionsActive = route.match(
      /^\/v1\/admin\/ai-eval\/config\/datasets\/([^/]+)\/versions\/active$/,
    );
    if (versionsActive) {
      const dataset = state.datasets.find((item) => item.id === versionsActive[1]);
      const versionId = dataset?.activeVersionId;
      const version = (state.versionsByDataset[versionsActive[1]] ?? []).find(
        (item) => item.id === versionId,
      );
      if (!version) throw new Error("dataset 尚无已发布 active 版本");
      return version;
    }
    const versions = route.match(
      /^\/v1\/admin\/ai-eval\/config\/datasets\/([^/]+)\/versions$/,
    );
    if (versions) {
      return state.versionsByDataset[versions[1]] ?? [];
    }
    const cases = route.match(
      /^\/v1\/admin\/ai-eval\/config\/datasets\/([^/]+)\/versions\/([^/]+)\/cases\?/,
    );
    if (cases) {
      const url = new URL(`http://local${route}`);
      const page = Number(url.searchParams.get("page") ?? 1);
      const pageSize = Number(url.searchParams.get("pageSize") ?? 200);
      const rows = state.casesByVersion[cases[2]] ?? [];
      const start = (page - 1) * pageSize;
      return {
        items: rows.slice(start, start + pageSize),
        total: rows.length,
        page,
        pageSize,
      };
    }
    throw new Error(`unexpected route ${route}`);
  }
  return { state, calls, request };
}

test("resolveDatasetName：显式值优先，默认 golden-kb", () => {
  assert.equal(resolveDatasetName({}), "golden-kb");
  assert.equal(resolveDatasetName({ EVAL_GOLDEN_DATASET: " custom " }), "custom");
});

test("assertDatasetSourceEnv：显式 JSONL 与未知值明确拒绝", () => {
  assert.doesNotThrow(() => assertDatasetSourceEnv({}));
  assert.doesNotThrow(() => assertDatasetSourceEnv({ [DATASET_SOURCE_ENV]: " DB " }));
  assert.throws(
    () => assertDatasetSourceEnv({ [DATASET_SOURCE_ENV]: "jsonl" }),
    /JSONL 仅用于导入\/导出/,
  );
  assert.throws(
    () => assertDatasetSourceEnv({ [DATASET_SOURCE_ENV]: "postgres" }),
    /不支持的 EVAL_DATASET_SOURCE=postgres/,
  );
});

test("版本/离线/缓存目录环境变量解析", () => {
  assert.equal(resolveDatasetVersionId({}), undefined);
  assert.equal(resolveDatasetVersionId({ EVAL_DATASET_VERSION_ID: " dsv-1 " }), "dsv-1");
  assert.equal(resolveDatasetVersionId({ EVAL_VERSION_ID: "dsv-2" }), "dsv-2");

  assert.equal(resolveOfflineMode({}), false);
  assert.equal(resolveOfflineMode({ EVAL_OFFLINE: "1" }), true);
  assert.equal(resolveOfflineMode({ EVAL_OFFLINE: "true" }), true);
  assert.equal(resolveOfflineMode({ EVAL_OFFLINE: "0" }), false);
});

test("parseDatasetArgs：统一 --dataset/--version-id/--offline 语义", () => {
  assert.deepEqual(parseDatasetArgs([]), {
    dataset: undefined,
    versionId: undefined,
    offline: false,
  });
  assert.deepEqual(
    parseDatasetArgs([
      "--dataset",
      "golden-kb",
      "--version-id=dsv-1",
      "--offline",
    ]),
    { dataset: "golden-kb", versionId: "dsv-1", offline: true },
  );
  const env = applyDatasetArgsToEnv(
    { EVAL_GOLDEN_DATASET: "old", EVAL_OFFLINE: "0" },
    { dataset: "custom", versionId: "dsv-9", offline: true },
  );
  assert.equal(env.EVAL_GOLDEN_DATASET, "custom");
  assert.equal(env.EVAL_DATASET_VERSION_ID, "dsv-9");
  assert.equal(env.EVAL_OFFLINE, "1");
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

test("resolveRunVersionIds：已有激活版本时直接返回两枚 id，不发布", async () => {
  const admin = versionAdmin();
  const ids = await resolveRunVersionIds(admin, { logger: { warn() {} } });
  assert.equal(ids.datasetVersionId, "dsv-1");
  assert.equal(ids.datasetVersion, 2);
  assert.equal(ids.variableMappingVersionId, "mapv-1");
  assert.equal(admin.calls.includes("publish:ds-1"), false);
});

test("resolveRunVersionIds：复用缓存解析出的钉住版本，不重新查询 active", async () => {
  const admin = versionAdmin({ activeVersion: { id: "dsv-2", version: 3 } });
  const ids = await resolveRunVersionIds(admin, {
    pinnedVersion: {
      datasetId: "ds-1",
      versionId: "dsv-1",
      version: 1,
      contentHash: "hash-v1",
    },
    logger: { warn() {} },
  });
  assert.equal(ids.datasetVersionId, "dsv-1");
  assert.equal(ids.datasetVersion, 1);
  assert.equal(admin.calls.includes("active:ds-1"), false);
  assert.equal(admin.calls.includes("publish:ds-1"), false);
});

test("resolveRunVersionIds：无激活版本时明确报错，不自动发布", async () => {
  const admin = versionAdmin({ activeVersion: null });
  await assert.rejects(
    () => resolveRunVersionIds(admin, { logger: { warn() {} } }),
    /尚无已发布 active 版本/,
  );
  assert.equal(admin.calls.includes("publish:ds-1"), false);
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
    /not found/,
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
    requiredFacts: null,
    domain: "refund",
    lang: "zh",
    sourceType: "golden",
    file: "tools/eval/rag/golden.jsonl",
  });

  const facts = [
    {
      factId: "refund-7d",
      factText: "退款 7 个工作日",
      sourceRefs: [{ docKey: "refund-policy" }],
    },
  ];
  const withFacts = mapDbCaseToGoldenItem(dbRow({ requiredFacts: facts }));
  assert.deepEqual(withFacts.requiredFacts, facts);

  // 负样本：空 expected 与空白 expectedAnswer 归一
  const negative = mapDbCaseToGoldenItem(
    dbRow({ externalKey: "knowledge:neg-1", expected: [], expectedAnswer: "  " }),
  );
  assert.deepEqual(negative.expectedDocIds, []);
  assert.equal(negative.expectedAnswer, null);

  // 没有 externalKey 的手工用例退回 metadata / caseId，仍可用于装配
  const manual = mapDbCaseToGoldenItem(
    dbRow({
      id: undefined,
      caseId: "case-manual",
      externalKey: null,
      metadata: { e2eCaseId: "knowledge:manual-1" },
    }),
  );
  assert.equal(manual.id, "manual-1");
  const byCaseId = mapDbCaseToGoldenItem(
    dbRow({ id: undefined, caseId: "case-only", externalKey: null, metadata: {} }),
  );
  assert.equal(byCaseId.id, "case-only");
  assert.throws(() =>
    mapDbCaseToGoldenItem(
      dbRow({ id: undefined, caseId: undefined, externalKey: null, metadata: {} }),
    ),
  );
});

test("fetchDatasetCases：通过共享缓存分页取已发布版本的全部行", async () => {
  const root = tempCacheRoot();
  try {
    const api = fakeCacheApi({
      casesByVersion: {
        "dsv-2": [
          dbRow({ externalKey: "knowledge:a" }),
          dbRow({ externalKey: "knowledge:b" }),
          dbRow({ externalKey: "knowledge:c" }),
        ],
      },
    });
    const rows = await fetchDatasetCases(api, {
      datasetName: "golden-kb",
      cacheRoot: root,
      pageSize: 2,
    });
    assert.equal(rows.length, 3);
    const caseCalls = api.calls.filter((route) => route.includes("/cases?"));
    assert.equal(caseCalls.length, 2);
    assert.match(caseCalls[0], /versions\/dsv-2\/cases\?page=1&pageSize=2/);
    assert.match(caseCalls[1], /page=2&pageSize=2/);
    assert.equal(api.calls.some((route) => route.includes("?page=") && route.startsWith("/v1/admin/ai-eval/datasets/")), false);
  } finally {
    cleanup(root);
  }
});

test("fetchDatasetCases：数据集不存在时明确报错", async () => {
  const root = tempCacheRoot();
  try {
    const api = fakeCacheApi({ datasets: [] });
    await assert.rejects(
      () =>
        fetchDatasetCases(api, {
          datasetName: "golden-kb",
          cacheRoot: root,
        }),
      /golden-kb not found/,
    );
  } finally {
    cleanup(root);
  }
});

test("loadDataset：在线读取 active 版本并写缓存，返回完整 provenance", async () => {
  const root = tempCacheRoot();
  try {
    const api = fakeCacheApi();
    const dataset = await loadDataset({
      api,
      datasetName: "golden-kb",
      cacheRoot: root,
      logger: { warn() {} },
    });
    assert.equal(dataset.source, "db");
    assert.equal(dataset.offline, false);
    assert.equal(dataset.degraded, undefined);
    assert.equal(dataset.items.length, 1);
    assert.equal(dataset.items[0].id, "refund-1");
    assert.deepEqual(dataset.provenance, {
      datasetId: "ds-1",
      datasetName: "golden-kb",
      versionId: "dsv-2",
      version: 2,
      contentHash: "hash-v2",
      offline: false,
    });

    const caseCallsBefore = api.calls.filter((route) => route.includes("/cases?")).length;
    const second = await loadDataset({
      api,
      datasetName: "golden-kb",
      cacheRoot: root,
      logger: { warn() {} },
    });
    assert.deepEqual(second.items, dataset.items);
    assert.equal(
      api.calls.filter((route) => route.includes("/cases?")).length,
      caseCallsBefore,
    );
  } finally {
    cleanup(root);
  }
});

test("loadDataset：指定 versionId 只读取该已发布版本（不受 active 影响）", async () => {
  const root = tempCacheRoot();
  try {
    const api = fakeCacheApi();
    const dataset = await loadDataset({
      api,
      datasetName: "golden-kb",
      versionId: "dsv-1",
      cacheRoot: root,
      logger: { warn() {} },
    });
    assert.equal(dataset.provenance.versionId, "dsv-1");
    assert.equal(dataset.provenance.version, 1);
    assert.equal(dataset.items[0].id, "old-1");
    assert.equal(api.calls.some((route) => route.endsWith("/versions/active")), false);
    assert.ok(
      api.calls.some((route) =>
        route.includes("/datasets/ds-1/versions/dsv-1/cases?"),
      ),
    );
    assert.equal(
      api.calls.some((route) => route.includes("/versions/dsv-2/cases?")),
      false,
    );
  } finally {
    cleanup(root);
  }
});

test("loadDataset：指定未发布/不存在的版本明确报错", async () => {
  const root = tempCacheRoot();
  try {
    const api = fakeCacheApi();
    await assert.rejects(
      () =>
        loadDataset({
          api,
          datasetName: "golden-kb",
          versionId: "dsv-draft",
          cacheRoot: root,
          logger: { warn() {} },
        }),
      /不存在或未发布/,
    );
  } finally {
    cleanup(root);
  }
});

test("loadDataset：无 active 版本明确报错，不返回空集", async () => {
  const root = tempCacheRoot();
  try {
    const api = fakeCacheApi({
      datasets: [{ id: "ds-1", name: "golden-kb", activeVersionId: null }],
      versionsByDataset: { "ds-1": [] },
    });
    await assert.rejects(
      () =>
        loadDataset({
          api,
          datasetName: "golden-kb",
          cacheRoot: root,
          logger: { warn() {} },
        }),
      /尚无已发布 active 版本/,
    );
  } finally {
    cleanup(root);
  }
});

test("loadDataset：后端不可用时在线模式明确报错，即使本地已有合法缓存也不回退", async () => {
  const root = tempCacheRoot();
  try {
    const api = fakeCacheApi();
    await loadDataset({
      api,
      datasetName: "golden-kb",
      cacheRoot: root,
      logger: { warn() {} },
    });
    api.state.failWith = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:3000"), {
      code: "ECONNREFUSED",
    });
    await assert.rejects(
      () =>
        loadDataset({
          api,
          datasetName: "golden-kb",
          cacheRoot: root,
          logger: { warn() {} },
        }),
      /ECONNREFUSED/,
    );
  } finally {
    cleanup(root);
  }
});

test("loadDataset：显式 offline 读取合法缓存并标记 offline=true", async () => {
  const root = tempCacheRoot();
  try {
    const api = fakeCacheApi();
    const online = await loadDataset({
      api,
      datasetName: "golden-kb",
      cacheRoot: root,
    });
    const offline = await loadDataset({
      datasetName: "golden-kb",
      cacheRoot: root,
      offline: true,
    });
    assert.equal(offline.offline, true);
    assert.equal(offline.provenance.offline, true);
    assert.deepEqual(offline.items, online.items);
    assert.equal(offline.provenance.versionId, "dsv-2");

    await loadDataset({
      api,
      datasetName: "golden-kb",
      versionId: "dsv-1",
      cacheRoot: root,
    });
    const pinned = await loadDataset({
      datasetName: "golden-kb",
      versionId: "dsv-1",
      cacheRoot: root,
      offline: true,
    });
    assert.equal(pinned.provenance.versionId, "dsv-1");
  } finally {
    cleanup(root);
  }
});

test("loadDataset：offline 无合法缓存明确报错，不返回空集", async () => {
  const root = tempCacheRoot();
  try {
    await assert.rejects(
      () =>
        loadDataset({
          datasetName: "golden-kb",
          cacheRoot: root,
          offline: true,
        }),
      /没有合法缓存|offline/,
    );
  } finally {
    cleanup(root);
  }
});

test("buildGoldenFingerprintParts：使用规范化内容且随答案变化", () => {
  const items = loadDatasetItems();
  const parts = buildGoldenFingerprintParts({ items: items.slice(0, 2) });
  assert.equal(parts.length, 1);
  assert.match(parts[0], /^db:/);

  const changed = buildGoldenFingerprintParts({
    items: items.slice(0, 2).map((item, index) =>
      index === 0 ? { ...item, expectedAnswer: "改过的参照" } : item,
    ),
  });
  assert.notEqual(changed[0], parts[0]);

  const facts = [
    {
      factId: "f1",
      factText: "事实一",
      sourceRefs: [{ docKey: "refund-policy" }],
    },
  ];
  const withFacts = buildGoldenFingerprintParts({
    items: items.slice(0, 2).map((item, index) =>
      index === 0 ? { ...item, requiredFacts: facts } : item,
    ),
  });
  assert.notEqual(withFacts[0], parts[0]);
  const changedFacts = buildGoldenFingerprintParts({
    items: items.slice(0, 2).map((item, index) =>
      index === 0
        ? { ...item, requiredFacts: [{ ...facts[0], factText: "事实二" }] }
        : item,
    ),
  });
  assert.notEqual(changedFacts[0], withFacts[0]);
});

test("buildDatasetReportFields：报告包含完整 provenance 且不含 degraded", () => {
  const fields = buildDatasetReportFields({
    dataset: {
      source: "db",
      offline: true,
      provenance: {
        datasetId: "ds-1",
        datasetName: "golden-kb",
        versionId: "dsv-1",
        version: 1,
        contentHash: "hash-v1",
        offline: true,
      },
    },
    runVersions: { datasetVersionId: "dsv-1", datasetVersion: 1 },
  });
  assert.deepEqual(fields, {
    datasetSource: "db",
    datasetProvenance: {
      datasetId: "ds-1",
      datasetName: "golden-kb",
      versionId: "dsv-1",
      version: 1,
      contentHash: "hash-v1",
      offline: true,
    },
    datasetVersionId: "dsv-1",
    datasetVersion: 1,
    datasetContentHash: "hash-v1",
    datasetOffline: true,
  });
  assert.equal("datasetDegraded" in fields, false);
  assert.equal("datasetDegradedReason" in fields, false);
});

function loadDatasetItems() {
  return [
    dbRow(),
    dbRow({ externalKey: "knowledge:second", question: "第二个问题" }),
  ].map(mapDbCaseToGoldenItem);
}
