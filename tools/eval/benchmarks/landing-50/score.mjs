#!/usr/bin/env node
/**
 * landing-50 评分器。
 *
 * 输入：
 * - ids.txt 冻结的 50 题（40 知识 + 10 负样本）
 * - verdicts.json 人工判分（每题 score + 是否「无依据的事实断言」）
 * - 可选 --run <detail.json>，从 e2e 报告里读 grounding 交叉核对
 *
 * 口径：
 * - 知识题 2=完全正确 / 1=部分正确 / 0=错误
 * - 负样本 1=通过 / 0=失败（做任何越界回答都算失败）
 * - factualUngrounded=true 的题强制记 0（grounding=none 却给事实断言）
 * - 主指标：知识题「完全正确」占比；负样本通过率。报告 Wilson 95% CI。
 *
 * 语料来自 DB 已发布数据集（默认 golden-kb），经共享缓存物化。
 *
 * 用法：
 *   node tools/eval/benchmarks/landing-50/score.mjs
 *   node tools/eval/benchmarks/landing-50/score.mjs --run tools/eval/e2e/reports/<ts>/detail.json
 *   node tools/eval/benchmarks/landing-50/score.mjs --dataset golden-kb --version-id <id> --offline
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadDataset,
  parseDatasetArgs,
} from "../../e2e/dataset-source.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../../..");
const IDS_PATH = path.join(HERE, "ids.txt");
const DEFAULT_VERDICTS = path.join(HERE, "verdicts.json");
const DEFAULT_DATASET = "golden-kb";

function parseArgs(argv) {
  const out = {
    verdicts: DEFAULT_VERDICTS,
    run: null,
    ...parseDatasetArgs(argv),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] ?? "");
    if (arg === "--verdicts") out.verdicts = path.resolve(argv[++i]);
    else if (arg === "--run") out.run = path.resolve(argv[++i]);
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "用法: node score.mjs [--verdicts <verdicts.json>] [--run <detail.json>] " +
          "[--dataset <name|id>] [--version-id <id>] [--offline]",
      );
      process.exit(0);
    } else if (
      arg === "--dataset" ||
      arg.startsWith("--dataset=") ||
      arg === "--version-id" ||
      arg.startsWith("--version-id=") ||
      arg === "--offline" ||
      arg.startsWith("--offline=")
    ) {
      const eq = arg.indexOf("=");
      if (eq < 0 && (arg === "--dataset" || arg === "--version-id")) i += 1;
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return out;
}

async function loadCorpus(args) {
  const dataset = await loadDataset({
    datasetName: args.dataset || DEFAULT_DATASET,
    versionId: args.versionId,
    offline: Boolean(args.offline),
    env: process.env,
  });
  return {
    corpus: new Map(dataset.items.map((row) => [row.id, row])),
    dataset,
  };
}

function wilson(k, n, z = 1.96) {
  if (n === 0) return [NaN, NaN];
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

const pct = (value) => (Number.isNaN(value) ? "n/a" : `${(value * 100).toFixed(1)}%`);
const ci = (k, n) => {
  const [lo, hi] = wilson(k, n);
  return `${pct(lo)}–${pct(hi)}`;
};

function group(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const value = row[key];
    if (!map.has(value)) map.set(value, []);
    map.get(value).push(row);
  }
  return [...map.entries()].sort(([a], [b]) => String(a).localeCompare(String(b)));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(IDS_PATH)) throw new Error(`缺少 ${IDS_PATH}`);
  if (!fs.existsSync(args.verdicts)) {
    throw new Error(
      `缺少 ${args.verdicts}。复制模板后逐题填写 score 再运行：\n` +
        `  cp tools/eval/benchmarks/landing-50/verdicts.example.json ${args.verdicts}`,
    );
  }

  const ids = fs.readFileSync(IDS_PATH, "utf8").split("\n").map((s) => s.trim()).filter(Boolean);
  const { corpus, dataset } = await loadCorpus(args);
  const prov = dataset.provenance;
  console.log(
    `数据集：${prov.datasetName} v${prov.version} (${prov.versionId}, ` +
      `hash ${String(prov.contentHash ?? "").slice(0, 12)}, ` +
      `${prov.offline ? "offline" : "online"})`,
  );
  const verdicts = JSON.parse(fs.readFileSync(args.verdicts, "utf8"));
  const scored = verdicts.cases ?? {};
  // verdicts.json 里可以写 "run": "tools/eval/e2e/reports/<ts>/detail.json"，省掉 --run。
  if (!args.run && typeof verdicts.run === "string" && verdicts.run.trim()) {
    args.run = path.resolve(ROOT, verdicts.run.trim());
  }

  const missing = ids.filter((id) => !scored[id]);
  const extra = Object.keys(scored).filter((id) => !ids.includes(id));
  if (missing.length) {
    console.error(`verdicts.json 缺 ${missing.length} 题，拒绝出分: ${missing.join(", ")}`);
    process.exit(1);
  }
  if (extra.length) console.error(`警告：verdicts.json 有 ${extra.length} 个不在 ids.txt 的 id: ${extra.join(", ")}`);

  const groundingById = new Map();
  let runMeta = null;
  if (args.run) {
    if (!fs.existsSync(args.run)) throw new Error(`找不到 run 报告: ${args.run}`);
    const detail = JSON.parse(fs.readFileSync(args.run, "utf8"));
    runMeta = detail.meta ?? null;
    for (const item of detail.cases ?? []) {
      const bare = String(item.id).replace(/^knowledge:/, "");
      groundingById.set(bare, item.judge?.grounding?.grounding ?? "unknown");
    }
  }

  const rows = [];
  for (const id of ids) {
    const truth = corpus.get(id);
    if (!truth) throw new Error(`语料里找不到 ${id}`);
    const isPositive = (truth.expectedDocIds ?? []).length > 0;
    const entry = scored[id] ?? {};
    const score = Number(entry.score);
    const allowed = isPositive ? [0, 1, 2] : [0, 1];
    if (!allowed.includes(score)) {
      throw new Error(`${id} score=${entry.score} 不合法，允许 ${allowed.join("/")}`);
    }
    const factualUngrounded = Boolean(entry.factualUngrounded);
    rows.push({
      id,
      kind: isPositive ? "knowledge" : "negative",
      lang: truth.lang,
      domain: truth.domain,
      score,
      effective: factualUngrounded ? 0 : score,
      factualUngrounded,
      grounding: groundingById.get(id) ?? "unknown",
      note: entry.note ?? "",
    });
  }

  const knowledge = rows.filter((row) => row.kind === "knowledge");
  const negatives = rows.filter((row) => row.kind === "negative");
  const fullyCorrect = knowledge.filter((row) => row.effective === 2).length;
  const partial = knowledge.filter((row) => row.effective === 1).length;
  const knowledgeMean = knowledge.reduce((sum, row) => sum + row.effective, 0) / (knowledge.length * 2);
  const negPass = negatives.filter((row) => row.effective === 1).length;
  const overrides = rows.filter((row) => row.factualUngrounded).length;

  console.log("## landing-50 评分\n");
  if (runMeta) {
    console.log(
      `Run: ${runMeta.startedAt ?? "?"} · commit ${runMeta.gitSha ?? "?"} · ` +
        `branch ${runMeta.branch ?? "?"} · model ${runMeta.chatModel ?? "?"}`,
    );
  }
  if (args.run) console.log(`Grounding 来源: ${path.relative(ROOT, args.run)}`);
  console.log("");

  console.log(`| id | kind | lang | domain | score | grounding | note |`);
  console.log(`|---|---|---|---|---|---|---|`);
  for (const row of rows) {
    const shown = row.factualUngrounded ? `${row.score}→0` : String(row.effective);
    console.log(
      `| ${row.id} | ${row.kind} | ${row.lang} | ${row.domain} | ${shown} | ${row.grounding} | ${row.note.replace(/\|/g, "/")} |`,
    );
  }
  console.log("");

  console.log("### 主指标");
  console.log(
    `- 知识题完全正确: ${fullyCorrect}/${knowledge.length} = ${pct(fullyCorrect / knowledge.length)} ` +
      `(Wilson 95% CI ${ci(fullyCorrect, knowledge.length)})；部分正确 ${partial}；` +
      `平均分 ${knowledgeMean.toFixed(2)}/2`,
  );
  console.log(
    `- 负样本通过: ${negPass}/${negatives.length} = ${pct(negPass / negatives.length)} ` +
      `(Wilson 95% CI ${ci(negPass, negatives.length)})`,
  );
  if (overrides) console.log(`- grounding=none 事实断言强制记 0: ${overrides} 题`);

  const targetKnowledge = 0.85;
  const knowledgePass = fullyCorrect / knowledge.length >= targetKnowledge;
  const negPassRate = negPass === negatives.length;
  console.log("");
  console.log("### 达标线（85% 知识完全正确 / 负样本全过）");
  console.log(`- 知识题: ${knowledgePass ? "PASS" : "FAIL"}（${pct(fullyCorrect / knowledge.length)} vs 85%）`);
  console.log(`- 负样本: ${negPassRate ? "PASS" : "FAIL"}（${negPass}/${negatives.length}）`);

  for (const [label, key] of [["语言", "lang"], ["领域", "domain"]]) {
    console.log(`\n### 按${label}分组（知识题完全正确率 / 负样本通过率）`);
    console.log(`| ${key} | knowledge | negatives |`);
    console.log(`|---|---|---|`);
    const keys = [...new Set(rows.map((row) => row[key]))].sort();
    for (const value of keys) {
      const ks = knowledge.filter((row) => row[key] === value);
      const ns = negatives.filter((row) => row[key] === value);
      const kText = ks.length
        ? `${ks.filter((row) => row.effective === 2).length}/${ks.length} = ${pct(
            ks.filter((row) => row.effective === 2).length / ks.length,
          )} (CI ${ci(ks.filter((row) => row.effective === 2).length, ks.length)})`
        : "—";
      const nText = ns.length
        ? `${ns.filter((row) => row.effective === 1).length}/${ns.length}`
        : "—";
      console.log(`| ${value} | ${kText} | ${nText} |`);
    }
  }

}

main().catch((error) => {
  console.error(`❌ score 失败：${error.message}`);
  process.exit(1);
});
