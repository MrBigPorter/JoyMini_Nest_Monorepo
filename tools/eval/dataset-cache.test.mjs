import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import {
  CACHE_ROOT,
  PAGE_SIZE,
  cachePaths,
  loadDataset,
  validateContractCase,
  validateContractRows,
} from "./dataset-cache.mjs";

const execFileAsync = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("./dataset-cache.mjs", import.meta.url));
const SECRET = "eval-token-should-never-leak-92831";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "eval-dataset-cache-"));
}

function row(index, overrides = {}) {
  return {
    caseId: `case-${index}`,
    caseVersion: 1,
    externalKey: `knowledge:q-${index}`,
    question: `问题 ${index}`,
    answer: "",
    expect: {},
    tags: ["kb"],
    expected: [`doc-${index}`],
    expectedAnswer: `答案 ${index}`,
    metadata: {
      domain: "refund",
      lang: "zh",
      customUnknownKey: { nested: true },
    },
    ...overrides,
  };
}

const DATASET = {
  id: "ds-1",
  name: "golden-kb",
  metadata: { status: "active", purpose: "rag-e2e" },
};

/**
 * 模拟管理端 API；记录每次请求，便于断言分页与缓存命中行为。
 */
function fakeApi({
  datasets = [DATASET],
  versions = [{ id: "ver-1", version: 1, contentHash: "hash-1" }],
  active = "ver-1",
  casesByVersion = { "ver-1": [row(1), row(2)] },
  delayMs = 0,
} = {}) {
  const state = { datasets, versions, active, casesByVersion };
  const calls = [];
  async function request(route) {
    calls.push(route);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (route === "/v1/admin/ai-eval/datasets") return state.datasets;
    const activeMatch = route.match(
      /^\/v1\/admin\/ai-eval\/config\/datasets\/([^/]+)\/versions\/active$/,
    );
    if (activeMatch) {
      const datasetId = decodeURIComponent(activeMatch[1]);
      if (!state.active) throw new Error("HTTP 404 数据集尚未发布任何版本");
      const version = state.versions.find(
        (item) => item.id === state.active && (item.datasetId ?? datasetId) === datasetId,
      );
      if (!version) throw new Error("HTTP 404 数据集版本不存在");
      return version;
    }
    const listMatch = route.match(
      /^\/v1\/admin\/ai-eval\/config\/datasets\/([^/]+)\/versions$/,
    );
    if (listMatch) {
      return state.versions.filter(
        (item) => !item.datasetId || item.datasetId === decodeURIComponent(listMatch[1]),
      );
    }
    const casesMatch = route.match(
      /^\/v1\/admin\/ai-eval\/config\/datasets\/([^/]+)\/versions\/([^/]+)\/cases\?(.*)$/,
    );
    if (casesMatch) {
      const versionId = decodeURIComponent(casesMatch[2]);
      const query = new URLSearchParams(casesMatch[3]);
      const page = Number(query.get("page") ?? 1);
      const pageSize = Number(query.get("pageSize") ?? PAGE_SIZE);
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > PAGE_SIZE) {
        throw new Error("HTTP 400 pageSize 非法");
      }
      const rows = state.casesByVersion[versionId] ?? [];
      const start = (page - 1) * pageSize;
      return {
        items: rows.slice(start, start + pageSize),
        total: rows.length,
        page,
        pageSize,
      };
    }
    throw new Error(`unexpected route: ${route}`);
  }
  return { calls, request, state };
}

function casesDownloadCalls(calls) {
  return calls.filter((route) => /\/cases\?/.test(route));
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function listAllFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listAllFiles(full));
    else out.push(full);
  }
  return out;
}

test("首次下载：分页拉取已发布 active 版本并写入缓存与 meta", async () => {
  const cacheRoot = tmpDir();
  const rows = [row(1), row(2), row(3), row(4), row(5)];
  const api = fakeApi({ casesByVersion: { "ver-1": rows } });

  const result = await loadDataset({
    request: api.request,
    dataset: "golden-kb",
    cacheRoot,
    pageSize: 2,
  });

  assert.equal(result.offline, false);
  assert.equal(result.cases.length, 5);
  assert.deepEqual(result.cases, rows);
  assert.deepEqual(result.cases[0].metadata, rows[0].metadata);
  assert.equal(result.meta.datasetId, "ds-1");
  assert.equal(result.meta.name, "golden-kb");
  assert.equal(result.meta.versionId, "ver-1");
  assert.equal(result.meta.version, 1);
  assert.equal(result.meta.contentHash, "hash-1");
  assert.equal(result.meta.rowCount, 5);
  assert.equal(result.meta.active, true);
  assert.ok(Date.parse(result.meta.fetchedAt) > 0);

  const { dir, casesPath, metaPath } = cachePaths(cacheRoot, "ds-1", "ver-1");
  assert.equal(result.path, dir);
  assert.equal(sha256File(casesPath), result.meta.cacheSha256);

  const onDiskMeta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  assert.deepEqual(onDiskMeta, result.meta);
  const lines = fs
    .readFileSync(casesPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(lines, rows);
  assert.equal(casesDownloadCalls(api.calls).length, 3);

  assert.deepEqual(result.provenance, {
    datasetId: "ds-1",
    datasetName: "golden-kb",
    versionId: "ver-1",
    version: 1,
    contentHash: "hash-1",
    offline: false,
  });
});

test("二次命中：版本未变时不下载用例，沿用已有 meta", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi();
  const first = await loadDataset({
    request: api.request,
    dataset: "golden-kb",
    cacheRoot,
  });
  assert.equal(casesDownloadCalls(api.calls).length, 1);

  const second = await loadDataset({
    request: api.request,
    dataset: "ds-1",
    cacheRoot,
  });
  assert.equal(casesDownloadCalls(api.calls).length, 1, "第二次应命中缓存");
  assert.equal(second.offline, false);
  assert.equal(second.meta.fetchedAt, first.meta.fetchedAt);
  assert.deepEqual(second.cases, first.cases);
  assert.equal(second.path, first.path);
});

test("新版本切换：下载新版本且旧版本缓存保持可钉住", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi({ casesByVersion: { "ver-1": [row(1)] } });
  const v1 = await loadDataset({
    request: api.request,
    dataset: "golden-kb",
    cacheRoot,
  });
  assert.equal(v1.meta.versionId, "ver-1");

  api.state.casesByVersion["ver-2"] = [row(1), row(2, { question: "新题" })];
  api.state.versions = [
    { id: "ver-2", version: 2, contentHash: "hash-2" },
    { id: "ver-1", version: 1, contentHash: "hash-1" },
  ];
  api.state.active = "ver-2";
  const v2 = await loadDataset({
    request: api.request,
    dataset: "golden-kb",
    cacheRoot,
  });
  assert.equal(v2.meta.versionId, "ver-2");
  assert.equal(v2.meta.version, 2);
  assert.equal(v2.cases.length, 2);
  assert.ok(fs.existsSync(cachePaths(cacheRoot, "ds-1", "ver-1").casesPath));

  const before = casesDownloadCalls(api.calls).length;
  const pinned = await loadDataset({
    request: api.request,
    dataset: "golden-kb",
    versionId: "ver-1",
    cacheRoot,
  });
  assert.equal(pinned.meta.versionId, "ver-1");
  assert.deepEqual(pinned.cases, [row(1)]);
  assert.equal(casesDownloadCalls(api.calls).length, before, "钉旧版本应命中旧缓存");
  assert.equal(pinned.provenance.version, 1);
  assert.equal(pinned.provenance.offline, false);
});

test("指定版本不是已发布版本时明确报错", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi();
  await assert.rejects(
    loadDataset({
      request: api.request,
      dataset: "golden-kb",
      versionId: "draft-not-published",
      cacheRoot,
    }),
    /版本.*不存在|未发布/,
  );
});

test("缓存损坏：cases.jsonl 与 meta 不一致时重新下载修复", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi();
  const first = await loadDataset({
    request: api.request,
    dataset: "golden-kb",
    cacheRoot,
  });
  const { casesPath } = cachePaths(cacheRoot, "ds-1", "ver-1");
  fs.writeFileSync(casesPath, "{not json\n", "utf8");

  const repaired = await loadDataset({
    request: api.request,
    dataset: "golden-kb",
    cacheRoot,
  });
  assert.equal(casesDownloadCalls(api.calls).length, 2);
  assert.equal(sha256File(casesPath), repaired.meta.cacheSha256);
  assert.equal(casesDownloadCalls(api.calls).length, 2);
  assert.deepEqual(repaired.cases, first.cases);
  assert.equal(listAllFiles(cacheRoot).filter((f) => f.includes(".tmp")).length, 0);
});

test("缓存损坏：只改 meta 的 cacheSha256 也会判定未命中并重下", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi();
  await loadDataset({ request: api.request, dataset: "golden-kb", cacheRoot });
  const { metaPath } = cachePaths(cacheRoot, "ds-1", "ver-1");
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  meta.cacheSha256 = "0".repeat(64);
  fs.writeFileSync(metaPath, JSON.stringify(meta), "utf8");

  const second = await loadDataset({
    request: api.request,
    dataset: "golden-kb",
    cacheRoot,
  });
  assert.equal(casesDownloadCalls(api.calls).length, 2);
  assert.equal(second.meta.cacheSha256, sha256File(cachePaths(cacheRoot, "ds-1", "ver-1").casesPath));
});

test("并发写：同一版本并发请求只下载一次且双方拿到合法缓存", async () => {
  const cacheRoot = tmpDir();
  const rows = [row(1), row(2), row(3)];
  const api = fakeApi({
    casesByVersion: { "ver-1": rows },
    delayMs: 15,
  });
  const [a, b] = await Promise.all([
    loadDataset({ request: api.request, dataset: "golden-kb", cacheRoot }),
    loadDataset({ request: api.request, dataset: "golden-kb", cacheRoot }),
  ]);
  assert.equal(casesDownloadCalls(api.calls).length, 1);
  assert.deepEqual(a.cases, rows);
  assert.deepEqual(b.cases, rows);
  assert.equal(a.meta.cacheSha256, b.meta.cacheSha256);
  const { casesPath, metaPath } = cachePaths(cacheRoot, "ds-1", "ver-1");
  assert.ok(fs.existsSync(casesPath));
  assert.ok(fs.existsSync(metaPath));
  const leftovers = listAllFiles(cacheRoot).filter(
    (file) => file.includes(".tmp") || file.includes(".broken"),
  );
  assert.deepEqual(leftovers, []);
});

test("离线离线且有缓存：不发请求并返回 offline=true", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi({ casesByVersion: { "ver-1": [row(1)], "ver-2": [row(1), row(2)] } });
  await loadDataset({ request: api.request, dataset: "golden-kb", cacheRoot });
  api.state.versions = [
    { id: "ver-2", version: 2, contentHash: "hash-2" },
    { id: "ver-1", version: 1, contentHash: "hash-1" },
  ];
  api.state.active = "ver-2";
  await loadDataset({ request: api.request, dataset: "golden-kb", cacheRoot });

  const offline = await loadDataset({
    offline: true,
    dataset: "golden-kb",
    cacheRoot,
  });
  assert.equal(offline.offline, true);
  assert.equal(offline.meta.versionId, "ver-2");
  assert.equal(offline.provenance.offline, true);
  assert.equal(offline.cases.length, 2);

  const pinnedOffline = await loadDataset({
    offline: true,
    dataset: "golden-kb",
    versionId: "ver-1",
    cacheRoot,
  });
  assert.equal(pinnedOffline.meta.versionId, "ver-1");
  assert.equal(pinnedOffline.cases.length, 1);
});

test("离线且无缓存或指定版本不在缓存时报错", async () => {
  const cacheRoot = tmpDir();
  await assert.rejects(
    loadDataset({ offline: true, dataset: "golden-kb", cacheRoot }),
    /offline|离线/i,
  );
  const api = fakeApi();
  await loadDataset({ request: api.request, dataset: "golden-kb", cacheRoot });
  await assert.rejects(
    loadDataset({
      offline: true,
      dataset: "golden-kb",
      versionId: "missing-version",
      cacheRoot,
    }),
    /missing-version|版本/,
  );
});

test("离线且缓存损坏时明确报错，不静默返回坏数据", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi();
  await loadDataset({ request: api.request, dataset: "golden-kb", cacheRoot });
  const { casesPath } = cachePaths(cacheRoot, "ds-1", "ver-1");
  fs.writeFileSync(casesPath, "corrupted\n", "utf8");
  await assert.rejects(
    loadDataset({ offline: true, dataset: "golden-kb", cacheRoot }),
    /cache|缓存|sha256|损坏/i,
  );
});

test("在线失败：即使已有合法缓存也报错，绝不静默回退", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi();
  await loadDataset({ request: api.request, dataset: "golden-kb", cacheRoot });
  const broken = {
    async request() {
      throw new Error("connect ECONNREFUSED 127.0.0.1:3000");
    },
  };
  await assert.rejects(
    loadDataset({ request: broken.request, dataset: "golden-kb", cacheRoot }),
    /ECONNREFUSED/,
  );
});

test("公共契约校验：缺失/非法字段给出行号与字段路径", () => {
  const invalid = row(1, { question: "   ", externalKey: "" });
  const issues = validateContractCase(invalid, 0);
  assert.ok(issues.length >= 2);
  assert.ok(issues.some((issue) => issue.path === "question" && issue.code === "REQUIRED"));
  assert.ok(issues.some((issue) => issue.path === "externalKey" && issue.code === "REQUIRED"));

  const badTypes = row(2, {
    tags: ["ok", 3],
    metadata: [],
    expect: ["not-object"],
    expectedAnswer: 123,
    answer: null,
  });
  const typeIssues = validateContractCase(badTypes, 1);
  const paths = typeIssues.map((issue) => issue.path);
  assert.ok(paths.includes("tags[1]"));
  assert.ok(paths.includes("metadata"));
  assert.ok(paths.includes("expect"));
  assert.ok(paths.includes("expectedAnswer"));
  assert.ok(paths.includes("answer"));

  assert.throws(
    () => validateContractRows([row(1), row(2, { question: "" })]),
    (error) => {
      assert.match(error.message, /row 2/);
      assert.match(error.message, /question/);
      assert.equal(error.code, "INVALID_CONTRACT");
      return true;
    },
  );
});

test("公共契约校验失败时不写缓存目录", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi({ casesByVersion: { "ver-1": [row(1), row(2, { externalKey: null })] } });
  await assert.rejects(
    loadDataset({ request: api.request, dataset: "golden-kb", cacheRoot }),
    /externalKey/,
  );
  assert.equal(fs.existsSync(cachePaths(cacheRoot, "ds-1", "ver-1").dir), false);
  assert.equal(listAllFiles(cacheRoot).length, 0);
});

test("pageSize 超出服务端上限时直接报错", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi();
  await assert.rejects(
    loadDataset({
      request: api.request,
      dataset: "golden-kb",
      cacheRoot,
      pageSize: PAGE_SIZE + 1,
    }),
    /pageSize/,
  );
});

test("CLI：输出 JSON provenance，token 不出现在 stdout/stderr", async () => {
  const cacheRoot = tmpDir();
  const seenAuth = [];
  const server = http.createServer((req, res) => {
    seenAuth.push(req.headers.authorization ?? "");
    const url = new URL(req.url, "http://127.0.0.1");
    const pathname = url.pathname.replace(/^\/api/, "");
    if (pathname === "/v1/admin/ai-eval/datasets") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ code: 10000, data: [{ id: "ds-cli", name: "cli-set" }] }));
      return;
    }
    if (
      pathname ===
      "/v1/admin/ai-eval/config/datasets/ds-cli/versions/active"
    ) {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          code: 10000,
          data: { id: "ver-cli", version: 1, contentHash: "hash-cli" },
        }),
      );
      return;
    }
    if (
      pathname ===
      "/v1/admin/ai-eval/config/datasets/ds-cli/versions/ver-cli/cases"
    ) {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          code: 10000,
          data: { items: [row(1)], total: 1, page: 1, pageSize: 200 },
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ code: 40400, message: "not found" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [
        SCRIPT,
        "--dataset",
        "cli-set",
        "--cache-dir",
        cacheRoot,
        "--api-base",
        `http://127.0.0.1:${port}/api`,
      ],
      { env: { ...process.env, EVAL_TOKEN: SECRET } },
    );
    const output = JSON.parse(stdout.trim());
    assert.equal(output.offline, false);
    assert.equal(output.meta.datasetId, "ds-cli");
    assert.equal(output.meta.versionId, "ver-cli");
    assert.equal(output.meta.rowCount, 1);
    assert.deepEqual(output.provenance, {
      datasetId: "ds-cli",
      datasetName: "cli-set",
      versionId: "ver-cli",
      version: 1,
      contentHash: "hash-cli",
      offline: false,
    });
    assert.ok(output.path.includes(path.join("ds-cli", "ver-cli")));
    assert.ok(seenAuth.every((value) => value === `Bearer ${SECRET}`));
    assert.equal(stdout.includes(SECRET), false);
    assert.equal(stderr.includes(SECRET), false);
  } finally {
    server.close();
  }
});

test("CLI：后端不可达时退出非零且不读离线缓存", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi();
  await loadDataset({ request: api.request, dataset: "golden-kb", cacheRoot });
  let failure = null;
  try {
    await execFileAsync(
      process.execPath,
      [
        SCRIPT,
        "--dataset",
        "golden-kb",
        "--cache-dir",
        cacheRoot,
        "--api-base",
        "http://127.0.0.1:1/api",
      ],
      { env: { ...process.env, EVAL_TOKEN: SECRET } },
    );
  } catch (error) {
    failure = error;
  }
  assert.ok(failure, "应失败");
  assert.notEqual(failure.code, 0);
  assert.equal(String(failure.stdout ?? "").trim(), "");
  assert.equal(String(failure.stderr ?? "").includes(SECRET), false);
});

test("CLI：--offline 使用合法缓存并输出 offline=true", async () => {
  const cacheRoot = tmpDir();
  const api = fakeApi();
  await loadDataset({ request: api.request, dataset: "golden-kb", cacheRoot });
  const { stdout } = await execFileAsync(
    process.execPath,
    [SCRIPT, "--dataset", "golden-kb", "--cache-dir", cacheRoot, "--offline"],
    { env: { ...process.env, EVAL_TOKEN: SECRET } },
  );
  const output = JSON.parse(stdout.trim());
  assert.equal(output.offline, true);
  assert.equal(output.meta.versionId, "ver-1");
  assert.equal(output.casesCount ?? output.meta.rowCount, 2);
});
