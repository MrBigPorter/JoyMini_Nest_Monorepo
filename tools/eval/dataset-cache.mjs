/**
 * 评测数据集共享物化器（Node 唯一实现，Python 通过子进程复用）。
 *
 * 职责：
 * - 在线：按 name/id 查管理端数据集 → 解析已发布 active 版本或 --version-id 指定版本
 *   → 命中本地缓存（校验 versionId + cacheSha256）则复用，否则分页下载用例、
 *   按公共契约校验 → 原子写入 `<cacheRoot>/<datasetId>/<versionId>/`；
 * - 离线：仅读已存在的合法缓存并标记 offline=true；无缓存/损坏直接报错；
 * - 在线失败：默认直接报错，绝不静默回退旧缓存或仓库 JSONL。
 *
 * 缓存是只读派生：可随时删除重建，不是第二套配置。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CACHE_ROOT = path.join(HERE, ".runtime", "datasets");
/** 服务端分页上限（EVAL_RUN_RESULTS_LIMITS.maxPageSize）。 */
export const PAGE_SIZE = 200;
const DEFAULT_API_BASE = "http://localhost:3000/api";

export class DatasetCacheError extends Error {
  constructor(message, { code = "DATASET_CACHE_ERROR", issues, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "DatasetCacheError";
    this.code = code;
    if (issues) this.issues = issues;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function safeSegment(value, label) {
  if (
    typeof value !== "string" ||
    !value ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("\0")
  ) {
    throw new DatasetCacheError(`非法${label}: ${String(value)}`, {
      code: "INVALID_PATH_SEGMENT",
    });
  }
  return value;
}

export function cachePaths(cacheRoot, datasetId, versionId) {
  safeSegment(datasetId, " datasetId");
  safeSegment(versionId, " versionId");
  const dir = path.join(cacheRoot, datasetId, versionId);
  return {
    dir,
    casesPath: path.join(dir, "cases.jsonl"),
    metaPath: path.join(dir, "meta.json"),
  };
}

export function computeSha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** 单行公共契约校验；返回问题列表，空数组表示合法。 */
export function validateContractCase(row, index = 0) {
  const issues = [];
  const push = (fieldPath, code, message) =>
    issues.push({ row: index + 1, path: fieldPath, code, message });

  if (!isPlainObject(row)) {
    push("", "INVALID_ROW", "用例必须是对象");
    return issues;
  }

  if (!nonEmptyString(row.externalKey)) {
    push("externalKey", "REQUIRED", "externalKey 必须是非空字符串");
  } else if (row.externalKey.length > 128) {
    push("externalKey", "TOO_LONG", "externalKey 不能超过 128 个字符");
  }
  if (!nonEmptyString(row.question)) {
    push("question", "REQUIRED", "question 必须是非空字符串");
  }
  if (typeof row.answer !== "string") {
    push("answer", "INVALID_TYPE", "answer 必须是字符串");
  }
  if (!isPlainObject(row.expect)) {
    push("expect", "INVALID_TYPE", "expect 必须是对象");
  }
  if (row.tags !== undefined && row.tags !== null) {
    if (!Array.isArray(row.tags)) {
      push("tags", "INVALID_TYPE", "tags 必须是字符串数组");
    } else {
      row.tags.forEach((tag, i) => {
        if (typeof tag !== "string") {
          push(`tags[${i}]`, "INVALID_TYPE", "tags 元素必须是字符串");
        }
      });
    }
  }
  if (
    row.expectedAnswer !== undefined &&
    row.expectedAnswer !== null &&
    typeof row.expectedAnswer !== "string"
  ) {
    push("expectedAnswer", "INVALID_TYPE", "expectedAnswer 必须是字符串或 null");
  }
  if (
    row.metadata !== undefined &&
    row.metadata !== null &&
    !isPlainObject(row.metadata)
  ) {
    push("metadata", "INVALID_TYPE", "metadata 必须是对象或 null");
  }
  return issues;
}

/** 整批契约校验；有错误直接抛出带行号/字段路径的稳定错误。 */
export function validateContractRows(rows, { context = "" } = {}) {
  if (!Array.isArray(rows)) {
    throw new DatasetCacheError("用例列表必须是数组", {
      code: "INVALID_CONTRACT",
    });
  }
  const allIssues = [];
  rows.forEach((row, index) => {
    allIssues.push(...validateContractCase(row, index));
  });
  if (allIssues.length > 0) {
    const details = allIssues
      .map(
        (issue) =>
          `row ${issue.row} ${issue.path || "<row>"}: ${issue.message} [${issue.code}]`,
      )
      .join("; ");
    throw new DatasetCacheError(
      `公共契约校验失败${context ? `（${context}）` : ""}：${details}`,
      { code: "INVALID_CONTRACT", issues: allIssues },
    );
  }
  return rows;
}

async function requestDatasetList(request) {
  const datasets = await request("/v1/admin/ai-eval/datasets");
  if (!Array.isArray(datasets)) {
    throw new DatasetCacheError("数据集列表响应非法（应为数组）", {
      code: "INVALID_RESPONSE",
    });
  }
  return datasets;
}

export async function resolveDataset(request, selector) {
  if (!nonEmptyString(selector)) {
    throw new DatasetCacheError("dataset 不能为空", {
      code: "INVALID_ARGUMENT",
    });
  }
  const datasets = await requestDatasetList(request);
  const found =
    datasets.find((item) => item?.id === selector) ??
    datasets.find((item) => item?.name === selector);
  if (!found?.id) {
    throw new DatasetCacheError(
      `dataset ${selector} not found（运行前需先在管理端创建/发布数据集，不做本地 JSONL 回退）`,
      { code: "DATASET_NOT_FOUND" },
    );
  }
  return found;
}

/**
 * 解析目标版本：只认已发布版本（版本列表/active 均为不可变发布快照）。
 */
export async function resolveVersion(request, dataset, versionId) {
  const base = `/v1/admin/ai-eval/config/datasets/${encodeURIComponent(dataset.id)}`;
  if (versionId) {
    const versions = await request(`${base}/versions`);
    if (!Array.isArray(versions)) {
      throw new DatasetCacheError("数据集版本列表响应非法（应为数组）", {
        code: "INVALID_RESPONSE",
      });
    }
    const version = versions.find((item) => item?.id === versionId);
    if (!version) {
      throw new DatasetCacheError(
        `数据集 ${dataset.name ?? dataset.id} 的版本 ${versionId} 不存在或未发布`,
        { code: "VERSION_NOT_FOUND" },
      );
    }
    return {
      version,
      active: dataset.activeVersionId === versionId,
    };
  }
  const activeVersion = await request(`${base}/versions/active`);
  if (!activeVersion?.id) {
    throw new DatasetCacheError(
      `数据集 ${dataset.name ?? dataset.id} 尚无已发布 active 版本`,
      { code: "NO_ACTIVE_VERSION" },
    );
  }
  return { version: activeVersion, active: true };
}

export async function fetchVersionCases(
  request,
  datasetId,
  versionId,
  { pageSize = PAGE_SIZE } = {},
) {
  if (
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > PAGE_SIZE
  ) {
    throw new DatasetCacheError(
      `pageSize 必须是 1..${PAGE_SIZE} 的整数，收到 ${pageSize}`,
      { code: "INVALID_PAGE_SIZE" },
    );
  }
  safeSegment(datasetId, " datasetId");
  safeSegment(versionId, " versionId");
  const base =
    `/v1/admin/ai-eval/config/datasets/${encodeURIComponent(datasetId)}` +
    `/versions/${encodeURIComponent(versionId)}/cases`;
  const rows = [];
  let total = null;
  let page = 1;
  const maxPages = 100_000;
  for (; page <= maxPages; page += 1) {
    const query = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
    });
    const data = await request(`${base}?${query.toString()}`);
    if (!isPlainObject(data) || !Array.isArray(data.items)) {
      throw new DatasetCacheError("版本用例分页响应非法（缺少 items）", {
        code: "INVALID_RESPONSE",
      });
    }
    if (!Number.isInteger(data.total) || data.total < 0) {
      throw new DatasetCacheError("版本用例分页响应非法（total 非整数）", {
        code: "INVALID_RESPONSE",
      });
    }
    if (total === null) total = data.total;
    if (data.total !== total) {
      throw new DatasetCacheError(
        `版本用例下载期间 total 发生变化（${total} → ${data.total}）`,
        { code: "INCONSISTENT_PAGINATION" },
      );
    }
    rows.push(...data.items);
    if (rows.length > total) {
      throw new DatasetCacheError(
        `版本用例分页返回条数超过 total（${rows.length} > ${total}）`,
        { code: "INCONSISTENT_PAGINATION" },
      );
    }
    if (rows.length >= total || data.items.length === 0) break;
  }
  if (rows.length !== total) {
    throw new DatasetCacheError(
      `版本用例分页下载不完整：expected ${total}, got ${rows.length}`,
      { code: "INCOMPLETE_DOWNLOAD" },
    );
  }
  return rows;
}

function parseMetaAndRows(metaText, casesText) {
  if (typeof metaText !== "string" || typeof casesText !== "string") {
    return { ok: false, reason: "缓存文件缺失" };
  }
  let meta;
  try {
    meta = JSON.parse(metaText);
  } catch {
    return { ok: false, reason: "meta.json 不是合法 JSON" };
  }
  if (!isPlainObject(meta)) {
    return { ok: false, reason: "meta.json 不是对象" };
  }
  if (
    typeof meta.datasetId !== "string" ||
    typeof meta.name !== "string" ||
    typeof meta.versionId !== "string" ||
    !Number.isInteger(meta.version) ||
    typeof meta.contentHash !== "string" ||
    !Number.isInteger(meta.rowCount) ||
    typeof meta.cacheSha256 !== "string" ||
    typeof meta.fetchedAt !== "string"
  ) {
    return { ok: false, reason: "meta.json 缺少必要字段" };
  }
  if (computeSha256(casesText) !== meta.cacheSha256) {
    return { ok: false, reason: "cases.jsonl 的 sha256 与 meta.cacheSha256 不一致" };
  }
  const lines = casesText.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === "") {
      return { ok: false, reason: `cases.jsonl 第 ${i + 1} 行为空` };
    }
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      return { ok: false, reason: `cases.jsonl 第 ${i + 1} 行不是合法 JSON` };
    }
    rows.push(row);
  }
  if (rows.length !== meta.rowCount) {
    return {
      ok: false,
      reason: `cases.jsonl 行数 ${rows.length} 与 meta.rowCount ${meta.rowCount} 不一致`,
    };
  }
  return { ok: true, meta, rows };
}

async function readCacheDir(dir, expected = {}) {
  let metaText;
  let casesText;
  try {
    [metaText, casesText] = await Promise.all([
      fsp.readFile(path.join(dir, "meta.json"), "utf8"),
      fsp.readFile(path.join(dir, "cases.jsonl"), "utf8"),
    ]);
  } catch (error) {
    if (error?.code === "ENOENT") return { ok: false, missing: true };
    return { ok: false, reason: error?.message ?? String(error) };
  }
  const parsed = parseMetaAndRows(metaText, casesText);
  if (!parsed.ok) return parsed;
  if (expected.datasetId && parsed.meta.datasetId !== expected.datasetId) {
    return { ok: false, reason: "meta.datasetId 与缓存目录不一致" };
  }
  if (expected.versionId && parsed.meta.versionId !== expected.versionId) {
    return { ok: false, reason: "meta.versionId 与缓存目录不一致" };
  }
  const dirName = path.basename(path.dirname(dir));
  if (expected.datasetId && dirName !== expected.datasetId) {
    return { ok: false, reason: "缓存路径与 datasetId 不一致" };
  }
  return parsed;
}

/**
 * 读取指定数据集/版本的合法缓存；缺失或损坏返回 null（离线调用方需自行报错）。
 */
export async function readValidCache(
  cacheRoot,
  datasetId,
  versionId,
  { version, contentHash } = {},
) {
  const { dir } = cachePaths(cacheRoot, datasetId, versionId);
  const parsed = await readCacheDir(dir, { datasetId, versionId });
  if (!parsed.ok) return null;
  if (version !== undefined && parsed.meta.version !== version) return null;
  if (contentHash !== undefined && parsed.meta.contentHash !== contentHash) {
    return null;
  }
  return { path: dir, meta: parsed.meta, cases: parsed.rows };
}

async function writeCacheAtomically(cacheRoot, datasetId, versionId, meta, rows) {
  const { dir, casesPath, metaPath } = cachePaths(cacheRoot, datasetId, versionId);
  const existing = await readValidCache(cacheRoot, datasetId, versionId);
  if (existing) return existing;

  const parent = path.dirname(dir);
  await fsp.mkdir(parent, { recursive: true });
  const nonce = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
  const tmpDir = path.join(parent, `.tmp-${versionId}-${nonce}`);
  const casesText = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  const finalMeta = { ...meta, cacheSha256: computeSha256(casesText) };
  await fsp.mkdir(tmpDir, { recursive: true });
  try {
    await fsp.writeFile(path.join(tmpDir, "cases.jsonl"), casesText, "utf8");
    await fsp.writeFile(
      path.join(tmpDir, "meta.json"),
      `${JSON.stringify(finalMeta, null, 2)}\n`,
      "utf8",
    );
    try {
      await fsp.rename(tmpDir, dir);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(error?.code)) {
        throw error;
      }
      const winner = await readValidCache(cacheRoot, datasetId, versionId);
      if (winner) return winner;

      // 目标目录存在但损坏：挪走后重试原子替换
      const brokenDir = path.join(parent, `.broken-${versionId}-${nonce}`);
      try {
        await fsp.rename(dir, brokenDir);
      } catch {
        // 可能被其它进程清理；继续尝试
      }
      try {
        await fsp.rename(tmpDir, dir);
      } catch (retryError) {
        const winner2 = await readValidCache(cacheRoot, datasetId, versionId);
        if (winner2) return winner2;
        throw retryError;
      }
      await fsp.rm(brokenDir, { recursive: true, force: true }).catch(() => undefined);
    }
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }

  const written = await readValidCache(
    cacheRoot,
    datasetId,
    versionId,
    { version: finalMeta.version, contentHash: finalMeta.contentHash },
  );
  if (!written) {
    throw new DatasetCacheError("缓存写入后校验失败", {
      code: "CACHE_WRITE_VERIFY_FAILED",
    });
  }
  // 返回精确写入的 meta（避免并发时拿错）
  if (
    written.meta.versionId !== versionId ||
    written.meta.cacheSha256 !== finalMeta.cacheSha256
  ) {
    throw new DatasetCacheError("缓存写入后 meta 不一致", {
      code: "CACHE_WRITE_VERIFY_FAILED",
    });
  }
  return {
    path: written.path,
    meta: { ...finalMeta, cacheSha256: finalMeta.cacheSha256 },
    cases: rows,
  };
}

function provenanceOf(meta, offline) {
  return {
    datasetId: meta.datasetId,
    datasetName: meta.name,
    versionId: meta.versionId,
    version: meta.version,
    contentHash: meta.contentHash,
    offline: Boolean(offline),
  };
}

const inFlight = new Map();

async function loadOnline({
  request,
  dataset,
  versionId,
  cacheRoot,
  pageSize,
}) {
  const datasetMeta = await resolveDataset(request, dataset);
  const { version, active } = await resolveVersion(request, datasetMeta, versionId);

  const hit = await readValidCache(
    cacheRoot,
    datasetMeta.id,
    version.id,
    { version: version.version, contentHash: version.contentHash },
  );
  if (hit) {
    return {
      path: hit.path,
      meta: hit.meta,
      cases: hit.cases,
      offline: false,
      provenance: provenanceOf(hit.meta, false),
    };
  }

  const rows = await fetchVersionCases(request, datasetMeta.id, version.id, {
    pageSize,
  });
  if (rows.length === 0) {
    throw new DatasetCacheError(
      `数据集 ${datasetMeta.name} 版本 v${version.version} 没有用例（不能拿空集开跑）`,
      { code: "EMPTY_DATASET" },
    );
  }
  validateContractRows(rows, {
    context: `${datasetMeta.name} v${version.version} (${version.id})`,
  });
  const createdAt = new Date().toISOString();
  const meta = {
    datasetId: datasetMeta.id,
    name: datasetMeta.name,
    versionId: version.id,
    version: version.version,
    contentHash: version.contentHash,
    rowCount: rows.length,
    fetchedAt: createdAt,
    active,
  };
  const written = await writeCacheAtomically(
    cacheRoot,
    datasetMeta.id,
    version.id,
    meta,
    rows,
  );
  return {
    path: written.path,
    meta: written.meta,
    cases: written.cases,
    offline: false,
    provenance: provenanceOf(written.meta, false),
  };
}

async function findOfflineEntry(cacheRoot, dataset, versionId) {
  let datasetDirs;
  try {
    datasetDirs = await fsp.readdir(cacheRoot, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new DatasetCacheError(
        `offline 模式下没有缓存目录（${cacheRoot}），且未找到数据集 ${dataset} 的合法缓存`,
        { code: "OFFLINE_CACHE_MISSING" },
      );
    }
    throw error;
  }

  const valid = [];
  const invalid = [];
  for (const dsEntry of datasetDirs) {
    if (!dsEntry.isDirectory() || dsEntry.name.startsWith(".")) continue;
    const dsDir = path.join(cacheRoot, dsEntry.name);
    let versionDirs;
    try {
      versionDirs = await fsp.readdir(dsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const verEntry of versionDirs) {
      if (!verEntry.isDirectory() || verEntry.name.startsWith(".")) continue;
      const dir = path.join(dsDir, verEntry.name);
      const parsed = await readCacheDir(dir, {
        datasetId: dsEntry.name,
        versionId: verEntry.name,
      });
      const metaRaw = parsed.ok ? parsed.meta : null;
      let maybeMeta = metaRaw;
      if (!maybeMeta) {
        try {
          maybeMeta = JSON.parse(
            await fsp.readFile(path.join(dir, "meta.json"), "utf8"),
          );
        } catch {
          maybeMeta = null;
        }
      }
      if (
        !maybeMeta ||
        (maybeMeta.datasetId !== dataset && maybeMeta.name !== dataset)
      ) {
        continue;
      }
      if (versionId && maybeMeta.versionId !== versionId) continue;
      if (!parsed.ok) {
        invalid.push({ dir, reason: parsed.reason ?? "损坏" });
        continue;
      }
      valid.push({ path: dir, meta: parsed.meta, cases: parsed.rows });
    }
  }

  if (valid.length === 0) {
    if (invalid.length > 0) {
      throw new DatasetCacheError(
        `offline 缓存损坏，无法读取数据集 ${dataset}` +
          `${versionId ? ` 版本 ${versionId}` : ""}：` +
          invalid.map((item) => `${item.dir} (${item.reason})`).join("; "),
        { code: "OFFLINE_CACHE_CORRUPT" },
      );
    }
    throw new DatasetCacheError(
      `offline 模式下数据集 ${dataset}${versionId ? ` 版本 ${versionId}` : ""} 没有合法缓存（${cacheRoot}）；先在线运行一次或去掉 --offline`,
      { code: "OFFLINE_CACHE_MISSING" },
    );
  }

  if (versionId) {
    // 指定版本：只认该版本缓存
    return valid.find((item) => item.meta.versionId === versionId) ?? valid[0];
  }
  valid.sort((a, b) => {
    if (Boolean(a.meta.active) !== Boolean(b.meta.active)) {
      return a.meta.active ? -1 : 1;
    }
    const timeDiff = Date.parse(b.meta.fetchedAt) - Date.parse(a.meta.fetchedAt);
    if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
    return b.meta.version - a.meta.version;
  });
  return valid[0];
}

/**
 * 读取/物化数据集缓存。
 *
 * @returns {Promise<{
 *   path: string,
 *   meta: object,
 *   cases: object[],
 *   offline: boolean,
 *   provenance: {datasetId:string,datasetName:string,versionId:string,version:number,contentHash:string,offline:boolean}
 * }>}
 */
export async function loadDataset({
  request,
  dataset,
  versionId,
  cacheRoot = CACHE_ROOT,
  offline = false,
  pageSize = PAGE_SIZE,
} = {}) {
  if (!nonEmptyString(dataset)) {
    throw new DatasetCacheError("dataset 不能为空", {
      code: "INVALID_ARGUMENT",
    });
  }
  if (offline) {
    const entry = await findOfflineEntry(cacheRoot, dataset, versionId);
    return {
      path: entry.path,
      meta: entry.meta,
      cases: entry.cases,
      offline: true,
      provenance: provenanceOf(entry.meta, true),
    };
  }
  if (typeof request !== "function") {
    throw new DatasetCacheError("在线模式需要 request 函数", {
      code: "INVALID_ARGUMENT",
    });
  }
  const key = `${cacheRoot}\0${dataset}\0${versionId ?? "active"}`;
  if (inFlight.has(key)) return inFlight.get(key);
  const promise = loadOnline({
    request,
    dataset,
    versionId,
    cacheRoot,
    pageSize,
  }).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

// ── HTTP / CLI ──────────────────────────────────────────────────────────────

function redact(text, secrets = []) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) {
      out = out.split(secret).join("[redacted]");
    }
  }
  return out;
}

function createDirectRequest({ apiBaseUrl, token, fetchImpl }) {
  const base = String(apiBaseUrl || DEFAULT_API_BASE).replace(/\/+$/, "");
  return async function request(route, options = {}) {
    const url = `${base}${route.startsWith("/") ? route : `/${route}`}`;
    const headers = {
      accept: "application/json",
      "user-agent": "JoyMiniEvalDatasetCache/1.0",
    };
    if (token) headers.authorization = `Bearer ${token}`;
    const method = options.method ?? "GET";
    if (options.body !== undefined) headers["content-type"] = "application/json";
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new DatasetCacheError(
        `请求 ${route} 失败：${error?.message ?? String(error)}`,
        { code: "NETWORK_ERROR", cause: error },
      );
    }
    const text = await response.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      throw new DatasetCacheError(
        `请求 ${route} 失败：HTTP ${response.status}` +
          (payload?.message ? ` ${payload.message}` : ""),
        { code: "HTTP_ERROR" },
      );
    }
    if (payload && typeof payload === "object" && "code" in payload) {
      if (payload.code !== 10000) {
        throw new DatasetCacheError(
          `请求 ${route} 失败：code ${payload.code}` +
            (payload.message ? ` ${payload.message}` : ""),
          { code: "API_ERROR" },
        );
      }
      return payload.data;
    }
    return payload;
  };
}

async function createDefaultRequest({ apiBaseUrl, env, fetchImpl }) {
  const token =
    (env.EVAL_TOKEN && String(env.EVAL_TOKEN).trim()) ||
    (env.E2E_ADMIN_TOKEN && String(env.E2E_ADMIN_TOKEN).trim()) ||
    "";
  if (token) {
    return createDirectRequest({ apiBaseUrl, token, fetchImpl });
  }
  // 复用 e2e 既有令牌解析（test-login / 容器里签发），不重复实现鉴权
  const { createAdminApi } = await import("./e2e/admin.mjs");
  const config = { apiBaseUrl };
  const admin = createAdminApi(config, {
    logger: { log() {}, warn() {}, error() {} },
    fetchImpl,
  });
  return (route, options) => admin.request(route, options);
}

export function parseCliArgs(argv) {
  const args = {
    dataset: undefined,
    versionId: undefined,
    offline: false,
    cacheDir: undefined,
    apiBase: undefined,
    pageSize: undefined,
    help: false,
  };
  const takeValue = (flag, index) => {
    const inline = argv[index];
    const eq = inline.indexOf("=");
    if (eq >= 0) return { value: inline.slice(eq + 1), consumed: 0 };
    const next = argv[index + 1];
    if (next === undefined) {
      throw new DatasetCacheError(`${flag} 需要一个值`, {
        code: "INVALID_ARGS",
      });
    }
    return { value: next, consumed: 1 };
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      args.help = true;
      continue;
    }
    if (arg === "--offline") {
      args.offline = true;
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    if (flag === "--dataset") {
      const { value, consumed } = takeValue(flag, i);
      args.dataset = value;
      i += consumed;
    } else if (flag === "--version-id") {
      const { value, consumed } = takeValue(flag, i);
      args.versionId = value;
      i += consumed;
    } else if (flag === "--cache-dir") {
      const { value, consumed } = takeValue(flag, i);
      args.cacheDir = value;
      i += consumed;
    } else if (flag === "--api-base") {
      const { value, consumed } = takeValue(flag, i);
      args.apiBase = value;
      i += consumed;
    } else if (flag === "--page-size") {
      const { value, consumed } = takeValue(flag, i);
      args.pageSize = Number(value);
      i += consumed;
    } else {
      throw new DatasetCacheError(`未知参数: ${arg}`, {
        code: "INVALID_ARGS",
      });
    }
  }
  return args;
}

const HELP_TEXT = [
  "用法: node tools/eval/dataset-cache.mjs --dataset <name|id> [选项]",
  "",
  "选项:",
  "  --version-id <id>    钉住已发布版本（默认取 active 版本）",
  "  --offline            仅使用本地合法缓存（或 EVAL_OFFLINE=1）",
  "  --cache-dir <dir>    缓存根目录（默认 tools/eval/.runtime/datasets）",
  "  --api-base <url>     后端 API 基址（默认 EVAL_API_BASE_URL / E2E_API_BASE_URL / http://localhost:3000/api）",
  "  --page-size <n>      分页大小，1..200（默认 200）",
  "  --help               显示帮助",
  "",
  "鉴权: EVAL_TOKEN（或 E2E_ADMIN_TOKEN）；均未设置时复用 e2e/admin.mjs 的令牌解析。",
  "stdout 仅输出一行 JSON：{ path, meta, casesCount, offline, provenance }",
].join("\n");

export async function runCli(
  argv,
  {
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    fetchImpl = globalThis.fetch,
    requestFactory,
  } = {},
) {
  const secrets = [
    env.EVAL_TOKEN,
    env.E2E_ADMIN_TOKEN,
    env.E2E_ADMIN_TEST_CODE,
  ].filter(Boolean);
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    stderr.write(`dataset-cache: ${redact(error?.message ?? error, secrets)}\n`);
    return 2;
  }
  if (args.help) {
    stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }
  if (!nonEmptyString(args.dataset)) {
    stderr.write("dataset-cache: 缺少 --dataset <name|id>\n");
    return 2;
  }
  const envOffline = String(env.EVAL_OFFLINE ?? "").trim().toLowerCase();
  const offline =
    Boolean(args.offline) || envOffline === "1" || envOffline === "true";
  const apiBaseUrl =
    args.apiBase ||
    (env.EVAL_API_BASE_URL && String(env.EVAL_API_BASE_URL).trim()) ||
    (env.E2E_API_BASE_URL && String(env.E2E_API_BASE_URL).trim()) ||
    DEFAULT_API_BASE;
  const cacheRoot =
    args.cacheDir ||
    (env.EVAL_DATASET_CACHE_DIR && String(env.EVAL_DATASET_CACHE_DIR).trim()) ||
    CACHE_ROOT;

  try {
    let request;
    if (!offline) {
      request = requestFactory
        ? await requestFactory({ apiBaseUrl, env })
        : await createDefaultRequest({ apiBaseUrl, env, fetchImpl });
    }
    const result = await loadDataset({
      ...(request ? { request } : {}),
      dataset: args.dataset,
      versionId: args.versionId,
      cacheRoot,
      offline,
      ...(args.pageSize !== undefined ? { pageSize: args.pageSize } : {}),
    });
    stdout.write(
      `${JSON.stringify({
        path: result.path,
        meta: result.meta,
        casesCount: result.cases.length,
        offline: result.offline,
        provenance: result.provenance,
      })}\n`,
    );
    return 0;
  } catch (error) {
    const message = redact(error?.message ?? String(error), secrets);
    stderr.write(`dataset-cache: ${message}\n`);
    return 1;
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
