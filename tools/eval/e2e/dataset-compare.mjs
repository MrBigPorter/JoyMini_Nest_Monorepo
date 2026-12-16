#!/usr/bin/env node
/**
 * 双读比对（I2）：DB 数据集 vs JSONL，逐条比 judgeInputHash。
 *
 * 用法：
 *   node tools/eval/e2e/dataset-compare.mjs --file <迁移前 JSONL> [--dataset golden-kb]
 *
 * 仓库在用题集 JSONL 已删除，必须用 `--file` 指定对照文件（可从 git 历史恢复）。
 *
 * 一致退出 0；有差异逐条列出 id 并退出非零。
 *
 * 哈希口径与服务端 judge-input-spec v5 一致：
 *   QUESTION / ANSWER / EXPECTED_ANSWER 三段，答案与预期先脱敏再截断 4000。
 * 数据集本身不含「本轮回答」，这里用固定假答案 `answer-<id>` 计算，
 * 只用于比对两侧数据集内容是否完全相同，不代表某次真实运行的 hash。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAdminApi } from "./admin.mjs";
import { parseGoldenLines } from "./cases.mjs";
import { loadConfig } from "./config.mjs";
import {
  fetchDatasetCases,
  mapDbCaseToGoldenItem,
} from "./dataset-source.mjs";
import { DEFAULT_DATASET_NAME } from "./import-golden.mjs";

const MAX_VARIABLE_CHARS = 4000;
/** 与服务端 judge-input-spec 等价的脱敏；两侧同样处理，不影响一致性判定。 */
export function redactForCompare(text) {
  const value = String(text ?? "");
  return value
    .replace(/(?<!\d)((?:\+63|0)9\d{9})(?!\d)/g, (phone) => {
      const digits = phone.replace(/\D/g, "");
      const prefix = phone.startsWith("+63") ? "+63" : "0";
      return `${prefix}9****${digits.slice(-3)}`;
    })
    .replace(/(?<!\d)(1[3-9]\d{9})(?!\d)/g, (phone) => {
      return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
    })
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, (email) => {
      const at = email.lastIndexOf("@");
      const local = email.slice(0, at);
      const domain = email.slice(at + 1);
      if (local.length <= 1) return email;
      return `${local[0]}***@${domain}`;
    })
    .replace(
      /(?<!\d)(\d{4})\d{10}(\d{3}[\dXx])(?!\d)/g,
      "$1**********$2",
    );
}

/** 与服务端 buildV5Input 同形的判官输入。 */
export function buildCompareJudgeInput({ question, answer, expectedAnswer }) {
  return [
    `QUESTION:\n${question ?? ""}`,
    `ANSWER:\n${redactForCompare(answer).slice(0, MAX_VARIABLE_CHARS)}`,
    `EXPECTED_ANSWER:\n${redactForCompare(expectedAnswer).slice(
      0,
      MAX_VARIABLE_CHARS,
    )}`,
  ].join("\n\n");
}

export function compareJudgeInputHash(item) {
  const input = buildCompareJudgeInput({
    question: item.query,
    answer: `answer-${item.id}`,
    expectedAnswer: item.expectedAnswer ?? "",
  });
  return createHash("sha256").update(input).digest("hex");
}

/**
 * 双向逐条比对。返回结构：
 * { ok, compared, dbOnly: [id], jsonlOnly: [id], changed: [{id, dbHash, jsonlHash}] }
 */
export function compareDatasets(dbItems, jsonlItems) {
  const dbById = new Map(dbItems.map((item) => [item.id, item]));
  const jsonlById = new Map(jsonlItems.map((item) => [item.id, item]));
  const dbOnly = [];
  const jsonlOnly = [];
  const changed = [];
  let compared = 0;

  for (const [id, dbItem] of dbById) {
    const jsonlItem = jsonlById.get(id);
    if (!jsonlItem) {
      dbOnly.push(id);
      continue;
    }
    compared += 1;
    const dbHash = compareJudgeInputHash(dbItem);
    const jsonlHash = compareJudgeInputHash(jsonlItem);
    if (dbHash !== jsonlHash) changed.push({ id, dbHash, jsonlHash });
  }
  for (const id of jsonlById.keys()) {
    if (!dbById.has(id)) jsonlOnly.push(id);
  }

  dbOnly.sort();
  jsonlOnly.sort();
  changed.sort((a, b) => a.id.localeCompare(b.id));
  return {
    ok: dbOnly.length === 0 && jsonlOnly.length === 0 && changed.length === 0,
    compared,
    dbOnly,
    jsonlOnly,
    changed,
  };
}

/**
 * 从已发布数据集版本与显式指定的迁移前 JSONL 取两侧数据并比对。
 * 仅用于存量迁移的规范化逐行验证，不是运行期数据源。
 */
export async function compareDatasetSources({
  admin,
  datasetName = DEFAULT_DATASET_NAME,
  jsonlPath,
  versionId,
  cacheRoot,
  offline = false,
} = {}) {
  if (!jsonlPath) {
    throw new Error(
      "compareDatasetSources 需要 jsonlPath；仓库在用题集 JSONL 已删除，请显式指定对照文件",
    );
  }
  const dbItems = (
    await fetchDatasetCases(admin, {
      datasetName,
      versionId,
      cacheRoot,
      offline,
    })
  ).map(mapDbCaseToGoldenItem);
  const jsonlItems = parseGoldenLines(fs.readFileSync(jsonlPath, "utf8"), {
    file: jsonlPath,
  });
  if (!Array.isArray(jsonlItems) || jsonlItems.length === 0) {
    throw new Error("JSONL migration source is empty");
  }
  return { ...compareDatasets(dbItems, jsonlItems), dbCount: dbItems.length, jsonlCount: jsonlItems.length };
}

export function parseCompareArgs(argv = []) {
  const args = { dataset: null, file: null };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--dataset") args.dataset = argv[++index] ?? null;
    if (argv[index] === "--file") args.file = argv[++index] ?? null;
  }
  return args;
}

export async function main(env = process.env, argv = process.argv.slice(2)) {
  const args = parseCompareArgs(argv);
  const config = loadConfig(env);
  const datasetName =
    args.dataset ?? env.EVAL_GOLDEN_DATASET?.trim() ?? DEFAULT_DATASET_NAME;
  if (!args.file) {
    throw new Error(
      "缺少 --file：仓库在用题集 JSONL 已删除，请指定迁移前 JSONL 对照文件",
    );
  }
  const admin = createAdminApi(config, { logger: console });
  const result = await compareDatasetSources({
    admin,
    datasetName,
    jsonlPath: args.file,
  });
  const summary = {
    dataset: datasetName,
    ok: result.ok,
    compared: result.compared,
    dbCount: result.dbCount,
    jsonlCount: result.jsonlCount,
    dbOnly: result.dbOnly,
    jsonlOnly: result.jsonlOnly,
    changed: result.changed.map((item) => item.id),
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!result.ok) {
    for (const item of result.changed.slice(0, 20)) {
      console.error(`hash 不一致：${item.id}`);
    }
    process.exitCode = 1;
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
