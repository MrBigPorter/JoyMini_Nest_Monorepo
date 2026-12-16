#!/usr/bin/env node
/**
 * DB → 规范 JSONL 导出（I2：JSONL 只用于导入导出）。
 *
 * 用法：
 *   node tools/eval/e2e/export-golden.mjs [--out file.jsonl]
 *
 * 默认打印到 stdout；`--out` 写文件。
 * 导出按 id 排序，字段顺序固定，保证同一份数据集多次导出字节一致。
 * 导出的行可被 import-golden.mjs 重新导入：externalKey 仍是
 * `knowledge:<id>`，服务端按它去重，不会产生重复用例。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAdminApi } from "./admin.mjs";
import { loadConfig } from "./config.mjs";
import {
  fetchDatasetCases,
  mapDbCaseToGoldenItem,
  parseDatasetArgs,
  resolveCacheRoot,
  resolveDatasetVersionId,
  resolveOfflineMode,
} from "./dataset-source.mjs";
import { DEFAULT_DATASET_NAME } from "./import-golden.mjs";

/** 单行 JSONL：字段顺序固定，预期答案为空时省略该键。 */
export function toGoldenRow(item) {
  const row = {
    id: item.id,
    query: item.query,
    expectedDocIds: item.expectedDocIds ?? [],
    domain: item.domain ?? "unknown",
    lang: item.lang ?? "mixed",
    sourceType: item.sourceType ?? "golden",
  };
  if (typeof item.expectedAnswer === "string" && item.expectedAnswer.trim()) {
    row.expectedAnswer = item.expectedAnswer;
  }
  return row;
}

/** 规范化导出文本：按 id 排序，一行一例，末尾换行。 */
export function buildGoldenExportText(items) {
  const sorted = [...items].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return `${sorted.map((item) => JSON.stringify(toGoldenRow(item))).join("\n")}\n`;
}

/**
 * 从 DB 读数据集并导出 JSONL。
 * 返回 { datasetId, datasetName, rows: number, text }。
 */
export async function exportGolden({
  admin,
  datasetName = DEFAULT_DATASET_NAME,
  versionId,
  offline = false,
  cacheRoot,
  pageSize,
  logger = console,
} = {}) {
  const dbRows = await fetchDatasetCases(admin, {
    datasetName,
    versionId,
    offline,
    cacheRoot,
    pageSize,
  });
  const items = dbRows.map(mapDbCaseToGoldenItem);
  const text = buildGoldenExportText(items);
  logger.log?.(
    `已导出 ${items.length} 条用例（${datasetName} → 规范 JSONL）`,
  );
  return { datasetName, rows: items.length, text };
}

export function parseExportArgs(argv = []) {
  const args = { out: null };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--out") args.out = argv[++index] ?? null;
  }
  return args;
}

export async function main(env = process.env, argv = process.argv.slice(2)) {
  const args = parseExportArgs(argv);
  const datasetArgs = parseDatasetArgs(argv);
  const config = loadConfig(env);
  const datasetName =
    datasetArgs.dataset ?? env.EVAL_GOLDEN_DATASET?.trim() ?? DEFAULT_DATASET_NAME;
  const admin = createAdminApi(config, { logger: console });
  const result = await exportGolden({
    admin,
    datasetName,
    versionId: datasetArgs.versionId ?? resolveDatasetVersionId(env),
    offline: datasetArgs.offline || resolveOfflineMode(env),
    cacheRoot: resolveCacheRoot(env),
  });
  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(args.out, result.text);
    console.log(`已写入 ${args.out}（${result.rows} 条）`);
  } else {
    process.stdout.write(result.text);
  }
  return result;
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`失败：${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}
