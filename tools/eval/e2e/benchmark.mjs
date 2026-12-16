#!/usr/bin/env node
/**
 * 用冻结的 landing-50 题集跑 e2e。
 *
 * 不复制 run.mjs 的逻辑：读取 ids.txt，把「语料全集里不在 ids.txt 的题」算成
 * E2E_SKIP，固定 E2E_KINDS=knowledge（该值同时放行 kind=negative），再原样
 * 调用 run.mjs。账号、限流、报告目录等全部沿用 run.mjs 现有配置。
 *
 * 语料来自 DB 已发布数据集（默认 golden-kb），经共享缓存物化。
 *
 * 用法：
 *   node tools/eval/e2e/benchmark.mjs
 *   node tools/eval/e2e/benchmark.mjs --dry-run   # 只打印题数与 skip 大小
 *   node tools/eval/e2e/benchmark.mjs --dataset golden-kb --version-id <id> --offline
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  CACHE_DIR_ENV,
  DATASET_NAME_ENV,
  DATASET_VERSION_ENV,
  OFFLINE_ENV,
  loadDataset,
  parseDatasetArgs,
} from "./dataset-source.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const IDS_PATH = path.join(ROOT, "tools/eval/benchmarks/landing-50/ids.txt");
const CORPUS_PIN_PATH = path.join(
  ROOT,
  "tools/eval/benchmarks/landing-50/corpus.json",
);
const RUN_PATH = path.join(HERE, "run.mjs");
const DEFAULT_DATASET = "golden-kb";

function loadCorpusPin() {
  let pin;
  try {
    pin = JSON.parse(fs.readFileSync(CORPUS_PIN_PATH, "utf8"));
  } catch {
    throw new Error(
      `读取不到冻结语料文件 ${path.relative(ROOT, CORPUS_PIN_PATH)}；` +
        "先按 landing-50/README.md 恢复语料并重新固定指纹",
    );
  }
  if (!pin?.fingerprint) {
    throw new Error(
      `${path.relative(ROOT, CORPUS_PIN_PATH)} 缺少 fingerprint；` +
        "先按 landing-50/README.md 重新固定指纹",
    );
  }
  return pin;
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const datasetArgs = parseDatasetArgs(argv);
  const datasetName = datasetArgs.dataset || DEFAULT_DATASET;
  const dataset = await loadDataset({
    datasetName,
    versionId: datasetArgs.versionId,
    offline: datasetArgs.offline,
    env: process.env,
  });
  const frozen = fs.readFileSync(IDS_PATH, "utf8").split("\n").map((s) => s.trim()).filter(Boolean);
  const all = dataset.items.map((item) => item.id);
  const pin = loadCorpusPin();
  const prov = dataset.provenance;
  console.log(
    `数据集：${prov.datasetName} v${prov.version} (${prov.versionId}, ` +
      `hash ${String(prov.contentHash ?? "").slice(0, 12)}, ` +
      `${prov.offline ? "offline" : "online"})`,
  );

  const unknown = frozen.filter((id) => !all.includes(id));
  if (unknown.length) {
    throw new Error(`ids.txt 里有 ${unknown.length} 个 id 不在语料中: ${unknown.join(", ")}`);
  }

  const frozenSet = new Set(frozen);
  const complement = all.filter((id) => !frozenSet.has(id));

  const inherited = (process.env.E2E_SKIP ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const skip = [...new Set([...inherited, ...complement])];

  console.log(
    `landing-50: 冻结 ${frozen.length} 题（语料 ${all.length} 题，屏蔽 ${complement.length} 题）`,
  );
  console.log(
    `固定语料：${pin.documentCount ?? "?"} 份，指纹 ${pin.fingerprint}`,
  );
  if (dryRun) {
    console.log(`E2E_SKIP=${skip.length} 项；E2E_KINDS=knowledge`);
    return;
  }

  const env = {
    ...process.env,
    [DATASET_NAME_ENV]: datasetName,
    [DATASET_VERSION_ENV]: prov.versionId,
    [OFFLINE_ENV]: prov.offline ? "1" : process.env[OFFLINE_ENV] ?? "",
    ...(process.env[CACHE_DIR_ENV] ? { [CACHE_DIR_ENV]: process.env[CACHE_DIR_ENV] } : {}),
    E2E_SKIP: skip.join(","),
    // 冻结集同时含 knowledge 与 negative；run.mjs 里 E2E_KINDS=knowledge 会放行两者。
    E2E_KINDS: "knowledge",
    // 防止外部 E2E_LIMIT 截断冻结集。
    E2E_LIMIT: "0",
    // 语料指纹固定：不一致时 run.mjs 在开跑前直接失败并列出漂移文档。
    E2E_REQUIRE_CORPUS_FINGERPRINT: pin.fingerprint,
    E2E_CORPUS_PIN_FILE: CORPUS_PIN_PATH,
  };
  if (process.env.E2E_LIMIT && process.env.E2E_LIMIT !== "0") {
    console.log(`忽略外部 E2E_LIMIT=${process.env.E2E_LIMIT}，benchmark 不做截断`);
  }

  const child = spawn(process.execPath, [RUN_PATH], { cwd: ROOT, env, stdio: "inherit" });
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exitCode = code ?? 1;
  });
}

main().catch((error) => {
  console.error(`❌ benchmark 失败：${error.message}`);
  process.exit(1);
});
