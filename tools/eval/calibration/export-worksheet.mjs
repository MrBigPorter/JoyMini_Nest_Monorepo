#!/usr/bin/env node
/**
 * 导出「盲标校准工作表」：只从有判官结论的 e2e 用例里取 30 条。
 *
 * 取样口径（与 2026-12-10 校准计划一致）：
 *   - 判官判错的全部取（goldenAgreement.faithful === false）
 *   - 判官判对的随机补足到 30 条（固定种子，可重放）
 *   - 最终顺序打乱，错/对不连续排列，避免标注者看出规律
 *
 * 盲标约束：工作表只含「用户问题 + AI 回答 + 引用来源」，绝不写
 * judge / verdict / faithful / reason 等判官字段；脚本末尾自检，命中即拒绝写文件。
 *
 * 用法：
 *   node tools/eval/calibration/export-worksheet.mjs [--detail <detail.json>]
 *     [--out <worksheet.jsonl>] [--total 30] [--seed 20261210] [--force]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");

const DEFAULT_DETAIL = resolve(
  ROOT,
  "tools/eval/e2e/reports/20261206-234557/detail.json",
);
const DEFAULT_OUT = resolve(
  ROOT,
  "tools/eval/conversation/annotations/worksheet-2026-12-10-calib.jsonl",
);

/** 工作表顶层允许字段白名单：不在表里 = 可能锚定人工，直接报错。 */
const ALLOWED_KEYS = new Set([
  "caseId",
  "turn",
  "source",
  "language",
  "intent",
  "question",
  "answer",
  "citedSources",
  "labels",
]);

function parseArgs(argv) {
  const options = {
    detail: DEFAULT_DETAIL,
    out: DEFAULT_OUT,
    total: 30,
    seed: 20261210,
    force: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--force") options.force = true;
    else if (arg === "--detail") options.detail = resolve(argv[++index]);
    else if (arg === "--out") options.out = resolve(argv[++index]);
    else if (arg === "--total") options.total = Number(argv[++index]);
    else if (arg === "--seed") options.seed = Number(argv[++index]);
    else throw new Error(`未知参数：${arg}`);
  }
  if (!Number.isInteger(options.total) || options.total < 1) {
    throw new Error("--total 必须是正整数");
  }
  if (!Number.isInteger(options.seed)) {
    throw new Error("--seed 必须是整数");
  }
  return options;
}

/** mulberry32：小、确定、够用，保证同一种子在任何机器上产出同一批样本。 */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, random) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

/**
 * 判官结论：优先 goldenAgreement（与黄金文档一致），没有时退回 faithfulness。
 * 返回 true / false / null；null = 不可核实，不进校准样本。
 */
function judgeVerdict(item) {
  const judge = item.judge ?? {};
  const golden = judge.goldenAgreement;
  if (golden && typeof golden === "object") {
    if (golden.applicable === false) return null;
    if (typeof golden.faithful === "boolean") return golden.faithful;
  }
  const faithfulness = judge.faithfulness;
  if (faithfulness && typeof faithfulness === "object") {
    if (typeof faithfulness.faithful === "boolean") return faithfulness.faithful;
  }
  return null;
}

function lastRound(item) {
  const rounds = item.rounds ?? [];
  return rounds.length > 0 ? rounds[rounds.length - 1] : null;
}

/** 引用来源只留核对用的最小信息，不把整段知识库塞进工作表。 */
function citedSourcesOf(round) {
  const sources = round?.reply?.sources ?? [];
  return sources.slice(0, 5).map((source) => ({
    docId: source.docId ?? null,
    title: source.title ?? null,
    excerpt:
      typeof source.content === "string"
        ? source.content.replace(/\s+/g, " ").slice(0, 300)
        : "",
  }));
}

function buildRow(item, turn) {
  const round = lastRound(item);
  if (!round) throw new Error(`${item.id} 没有可标注的轮次`);
  return {
    caseId: item.id,
    turn,
    source: "e2e_acceptance_v1",
    language: item.lang ?? "unknown",
    intent: item.domain ?? "unknown",
    question: round.question ?? "",
    answer: round.reply?.content ?? "",
    citedSources: citedSourcesOf(round),
    labels: { correctness: null, comment: "" },
  };
}

/** 写文件前的最后一道闸：任何判官痕迹都不允许进工作表。 */
function assertBlind(rows) {
  for (const row of rows) {
    const unexpected = Object.keys(row).filter((key) => !ALLOWED_KEYS.has(key));
    if (unexpected.length > 0) {
      throw new Error(
        `工作表含白名单外字段（会锚定人工标注）：${unexpected.join(", ")}`,
      );
    }
    if (!row.answer || !row.question) {
      throw new Error(`${row.caseId} 缺少问题或回答，不能用于盲标`);
    }
    if (row.labels?.correctness !== null) {
      throw new Error(`${row.caseId} 的标签必须是空的`);
    }
  }
  const serialized = rows.map((row) => JSON.stringify(row)).join("\n");
  for (const forbidden of [
    "judge",
    "verdict",
    "faithful",
    "expectedDocIds",
    "unsupportedClaims",
  ]) {
    if (serialized.includes(forbidden)) {
      throw new Error(`工作表序列化后出现禁用字样：${forbidden}`);
    }
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(options.detail)) {
    throw new Error(`detail.json 不存在：${options.detail}`);
  }
  if (existsSync(options.out) && !options.force) {
    throw new Error(
      `输出已存在：${options.out}\n如需覆盖请加 --force（已保存的人工标签在库里，不受影响）`,
    );
  }

  const detail = JSON.parse(readFileSync(options.detail, "utf8"));
  const cases = detail.cases ?? [];
  if (cases.length === 0) throw new Error("detail.json 没有 cases");

  const scored = [];
  for (const item of cases) {
    const verdict = judgeVerdict(item);
    if (verdict === null) continue;
    // 同一 caseId 只出现一次；turn 取最后一轮（判官判的就是最后一轮回答）。
    const rounds = item.rounds ?? [];
    if (rounds.length === 0) continue;
    scored.push({ item, verdict, turn: rounds.length - 1 });
  }
  scored.sort((left, right) => left.item.id.localeCompare(right.item.id));

  const incorrect = scored.filter((entry) => entry.verdict === false);
  const correct = scored.filter((entry) => entry.verdict === true);
  const needCorrect = Math.max(0, options.total - incorrect.length);
  if (needCorrect > correct.length) {
    throw new Error(
      `判官判对只有 ${correct.length} 条，不够补足 ${options.total} 条样本`,
    );
  }

  const random = mulberry32(options.seed);
  const pickedCorrect = shuffle(correct, random).slice(0, needCorrect);
  const picked = shuffle([...incorrect, ...pickedCorrect], random);

  const rows = picked.map((entry) => buildRow(entry.item, entry.turn));
  assertBlind(rows);

  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(
    options.out,
    `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    "utf8",
  );

  const verdictById = new Map(picked.map((e) => [e.item.id, e.verdict]));
  const pickedIncorrect = rows.filter(
    (row) => verdictById.get(row.caseId) === false,
  );
  const pickedCorrectCount = rows.length - pickedIncorrect.length;

  console.log("工作表已生成（判官结论只用于抽样，不写入文件）");
  console.log(`  输出：${options.out}`);
  console.log(`  样本：${rows.length} 条（判官判错 ${pickedIncorrect.length}，判官判对 ${pickedCorrectCount}）`);
  console.log(`  种子：${options.seed}；可核实总体：${scored.length} 条（对 ${correct.length} / 错 ${incorrect.length}）`);
  console.log("  盲标字段：caseId/turn/source/language/intent/question/answer/citedSources/labels");
  if (pickedIncorrect.length > 0) {
    console.log(`  判错样本 id（仅供事后对照）：${pickedIncorrect.map((row) => row.caseId).join(", ")}`);
  }
}

main();
