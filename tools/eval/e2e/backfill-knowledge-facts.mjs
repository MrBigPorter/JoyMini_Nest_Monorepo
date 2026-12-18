#!/usr/bin/env node
/**
 * 知识文档结构化事实集回填。
 *
 *   node tools/eval/e2e/backfill-knowledge-facts.mjs [--out DIR] [--doc ID ...] [--concurrency N]
 *
 * 对当前激活（activeVersion > 0 且未停用）的知识文档逐份触发事实抽取，
 * 再读取版本事实集状态做二次确认，输出成功/失败清单：
 *   - success：事实集 ready 且至少一条事实；
 *   - failed：事实集 failed 且有显式错误记录，或缺少可用记录（显式标出）。
 *
 * 通过管理端只读列表 + 回填端点执行；报告写入独立目录
 * `tools/eval/e2e/reports/knowledge-facts-backfill-<ts>/`。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAdminApi } from "./admin.mjs";
import { loadConfig } from "./config.mjs";

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const log = (message) => process.stderr.write(`[facts-backfill] ${message}\n`);

export const BACKFILL_VERSION = "v1";

function isActiveDocument(doc) {
  if (!doc || typeof doc !== "object") return false;
  if (doc.deletedAt) return false;
  if (doc.isActive === false) return false;
  return Number.isInteger(doc.activeVersion) && doc.activeVersion > 0;
}

/**
 * 选出需要回填的激活文档；按 docId/locale/id 排序保证报告顺序稳定。
 * 指定 docIds 时只处理命中的文档。
 */
export function selectBackfillDocuments(documents = [], { docIds = [] } = {}) {
  const requested = new Set(
    (docIds ?? []).filter((value) => typeof value === "string" && value.trim()),
  );
  return (documents ?? [])
    .filter(isActiveDocument)
    .filter(
      (doc) =>
        requested.size === 0 ||
        requested.has(doc.docId) ||
        requested.has(doc.id),
    )
    .sort(
      (a, b) =>
        String(a.docId ?? "").localeCompare(String(b.docId ?? "")) ||
        String(a.locale ?? "").localeCompare(String(b.locale ?? "")) ||
        String(a.id ?? "").localeCompare(String(b.id ?? "")),
    );
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error ?? "unknown error");
}

/** 回填单篇文档并二次校验事实集状态。 */
export async function backfillDocument(doc, api) {
  const base = {
    documentId: doc.id,
    docId: doc.docId ?? null,
    locale: doc.locale ?? null,
    title: doc.title ?? null,
    activeVersion: doc.activeVersion,
  };

  let extract = null;
  let extractError = null;
  try {
    extract = await api.extractVersionFacts(doc.id, doc.activeVersion);
  } catch (error) {
    extractError = errorMessage(error);
  }

  let verify = null;
  let verifyError = null;
  try {
    verify = await api.getVersionFacts(doc.id, doc.activeVersion);
  } catch (error) {
    verifyError = errorMessage(error);
  }

  const facts = Array.isArray(verify?.facts) ? verify.facts : [];
  const status = verify?.status ?? extract?.status ?? "none";
  const factCount =
    verify?.status === "ready"
      ? facts.length
      : Number.isInteger(extract?.factCount)
        ? extract.factCount
        : facts.length;
  const ready = status === "ready" && factCount > 0;
  const failedRecord =
    Boolean(verify) && status === "failed" && Boolean(verify?.error);
  const explicitRecord = ready || failedRecord;
  const error = ready
    ? null
    : verify?.error ??
      extract?.error ??
      extractError ??
      verifyError ??
      (status === "none"
        ? "no fact set record after extraction"
        : status === "ready"
          ? "ready fact set has no facts"
          : `fact set status ${status} has no explicit failure record`);

  return {
    ...base,
    outcome: ready ? "success" : "failed",
    explicitRecord,
    status,
    factCount,
    reused: typeof extract?.reused === "boolean" ? extract.reused : null,
    factSetId: extract?.factSetId ?? null,
    extractStatus: extract?.status ?? null,
    extractError,
    verification: verify
      ? {
          status: verify.status,
          factCount: facts.length,
          error: verify.error ?? null,
          extractorVersion: verify.extractorVersion ?? null,
          contentHash: verify.contentHash ?? null,
          readyAt: verify.readyAt ?? null,
        }
      : null,
    verifyError,
    error,
  };
}

/** 并发执行回填，但结果顺序始终与输入文档顺序一致。 */
export async function runBackfill({
  documents = [],
  api,
  concurrency = 2,
  logger = () => {},
} = {}) {
  if (!api || typeof api.extractVersionFacts !== "function" || typeof api.getVersionFacts !== "function") {
    throw new Error(
      "runBackfill 需要提供 api.extractVersionFacts 与 api.getVersionFacts",
    );
  }
  const workers = Math.max(1, Math.floor(Number(concurrency) || 1));
  const results = new Array(documents.length);
  let cursor = 0;
  async function worker() {
    while (cursor < documents.length) {
      const index = cursor;
      cursor += 1;
      const doc = documents[index];
      const entry = await backfillDocument(doc, api);
      results[index] = entry;
      logger(
        `${entry.outcome === "success" ? "OK" : "FAIL"} ${entry.docId ?? entry.documentId} v${entry.activeVersion}: ` +
          `${entry.status}, ${entry.factCount} facts` +
          (entry.error ? `, reason: ${entry.error}` : ""),
      );
    }
  }
  const workerCount = Math.min(workers, Math.max(documents.length, 1));
  await Promise.all(
    Array.from({ length: workerCount }, () => worker()),
  );
  return results;
}

export function summarizeBackfill(entries = []) {
  const success = entries.filter((entry) => entry.outcome === "success");
  const failed = entries.filter((entry) => entry.outcome !== "success");
  const missingExplicit = entries
    .filter((entry) => !entry.explicitRecord)
    .map((entry) => entry.docId ?? entry.documentId);
  return {
    total: entries.length,
    success: success.length,
    failed: failed.length,
    explicitRecords: entries.length - missingExplicit.length,
    missingExplicit,
    totalFacts: success.reduce(
      (sum, entry) => sum + (entry.factCount ?? 0),
      0,
    ),
  };
}

export function renderBackfillMarkdown(result) {
  const lines = [];
  const entries = result?.entries ?? [];
  const summary = result?.summary ?? summarizeBackfill(entries);
  const success = entries.filter((entry) => entry.outcome === "success");
  const failed = entries.filter((entry) => entry.outcome !== "success");
  lines.push("# 知识文档事实集回填清单");
  lines.push("");
  lines.push(`- 回填版本：\`${result?.backfillVersion ?? "—"}\``);
  lines.push(`- 生成时间：${result?.generatedAt ?? "—"}`);
  lines.push(
    `- 激活文档：共 ${summary.total} 份，成功 ${summary.success}，失败 ${summary.failed}（显式记录 ${summary.explicitRecords} 份，事实总数 ${summary.totalFacts}）`,
  );
  if (Array.isArray(result?.missingRequestedDocs) && result.missingRequestedDocs.length > 0) {
    lines.push(
      `- 请求但未找到的激活文档：${result.missingRequestedDocs.join("、")}`,
    );
  }
  lines.push("");
  lines.push("## 成功清单");
  lines.push("");
  if (success.length === 0) {
    lines.push("- （无）");
  } else {
    for (const entry of success) {
      const reused = entry.reused ? "（复用已有 ready）" : "";
      lines.push(
        `- \`${entry.docId}\`${entry.locale ? ` [${entry.locale}]` : ""} v${entry.activeVersion}：${entry.factCount} 条事实${reused}`,
      );
    }
  }
  lines.push("");
  lines.push("## 失败清单");
  lines.push("");
  if (failed.length === 0) {
    lines.push("- （无）");
  } else {
    for (const entry of failed) {
      const explicit = entry.explicitRecord
        ? "显式失败记录"
        : "缺少显式失败记录";
      lines.push(
        `- \`${entry.docId}\`${entry.locale ? ` [${entry.locale}]` : ""} v${entry.activeVersion}（${entry.status}，${explicit}）：${entry.error ?? "—"}`,
      );
    }
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function writeBackfillReport(outDir, result) {
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, "backfill.json");
  const mdPath = path.join(outDir, "summary.md");
  fs.writeFileSync(jsonPath, `${JSON.stringify(result, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.writeFileSync(mdPath, renderBackfillMarkdown(result), { mode: 0o600 });
  return { jsonPath, mdPath };
}

export function parseBackfillArgs(argv = []) {
  let out = null;
  const docIds = [];
  let concurrency = 2;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index] ?? "");
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    if (flag === "--out") {
      const value = eq >= 0 ? arg.slice(eq + 1) : argv[index + 1];
      if (value === undefined || String(value).trim() === "") {
        throw new Error("--out 需要一个值");
      }
      out = String(value);
      if (eq < 0) index += 1;
      continue;
    }
    if (flag === "--doc") {
      const value = eq >= 0 ? arg.slice(eq + 1) : argv[index + 1];
      if (value === undefined || String(value).trim() === "") {
        throw new Error("--doc 需要一个值");
      }
      docIds.push(String(value).trim());
      if (eq < 0) index += 1;
      continue;
    }
    if (flag === "--concurrency") {
      const value = eq >= 0 ? arg.slice(eq + 1) : argv[index + 1];
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error("--concurrency 需要正整数");
      }
      concurrency = parsed;
      if (eq < 0) index += 1;
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }
  return { out, docIds, concurrency };
}

export async function main(env = process.env, argv = process.argv.slice(2)) {
  const args = parseBackfillArgs(argv);
  const config = loadConfig(env);
  const admin = createAdminApi(config, {
    logger: { log, warn: log, error: log },
  });
  const documents = await admin.listDocuments();
  const selected = selectBackfillDocuments(documents, { docIds: args.docIds });
  const missingRequestedDocs = args.docIds.filter(
    (requested) =>
      !documents.some(
        (doc) => doc?.docId === requested || doc?.id === requested,
      ),
  );
  log(
    `激活文档 ${selected.length} 份，并发 ${args.concurrency}${missingRequestedDocs.length > 0 ? `，未找到 ${missingRequestedDocs.join(",")}` : ""}`,
  );
  const entries = await runBackfill({
    documents: selected,
    api: admin,
    concurrency: args.concurrency,
    logger: log,
  });
  const summary = summarizeBackfill(entries);
  const result = {
    backfillVersion: BACKFILL_VERSION,
    generatedAt: new Date().toISOString(),
    summary,
    missingRequestedDocs,
    entries,
  };
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T]/g, "")
    .slice(0, 14);
  const outDir = args.out
    ? path.resolve(args.out)
    : path.join(E2E_DIR, "reports", `knowledge-facts-backfill-${stamp}`);
  writeBackfillReport(outDir, result);
  log(
    `回填完成：成功 ${summary.success}，失败 ${summary.failed}，报告 ${outDir}/summary.md`,
  );
  return { out: outDir, result };
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((error) => {
    log(`失败：${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}
