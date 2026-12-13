#!/usr/bin/env node
/**
 * 判官 × 人工 一致率报告。
 *
 * 输入：
 *   - labels.jsonl：管理端导出的工作表标注（`GET /v1/admin/ai-eval/annotations/export`）
 *   - detail.json：e2e 运行的逐用例明细（判官结论从这里取，不用内置判官再跑一次）
 *
 * 输出：report.md + report.json（同一目录）。
 *
 * 主口径（二分类）：人工 solved = 对；partial / unsolved / unsafe / abstain = 不对。
 * 判官：goldenAgreement.faithful = true 为对，false 为不对；不可核实的不进样本。
 * 三分类混淆矩阵只做描述，不参与门槛。
 *
 * 结论门槛：kappa ≥ 0.6 且 |人工通过率 − 判官通过率| ≤ 10pp → 判官可用于扩量。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");

const DEFAULT_REPORT_DIR = resolve(ROOT, "tools/eval/calibration/reports/2026-12-10");
const DEFAULT_DETAIL = resolve(
  ROOT,
  "tools/eval/e2e/reports/20261206-234557/detail.json",
);
const DEFAULT_WORKSHEET = resolve(
  ROOT,
  "tools/eval/conversation/annotations/worksheet-2026-12-10-calib.jsonl",
);

const KAPPA_GATE = 0.6;
const PASS_GAP_GATE = 0.1;
const Z_95 = 1.959963984540054;

function parseArgs(argv) {
  const options = {
    labels: resolve(DEFAULT_REPORT_DIR, "labels.jsonl"),
    detail: DEFAULT_DETAIL,
    worksheet: DEFAULT_WORKSHEET,
    outdir: DEFAULT_REPORT_DIR,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--labels") options.labels = resolve(argv[++index]);
    else if (arg === "--detail") options.detail = resolve(argv[++index]);
    else if (arg === "--worksheet") options.worksheet = resolve(argv[++index]);
    else if (arg === "--outdir") options.outdir = resolve(argv[++index]);
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

function readJsonl(file) {
  return readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`${file} 第 ${index + 1} 行不是合法 JSON：${error.message}`);
      }
    });
}

/** 与 export-worksheet.mjs 保持同一口径：goldenAgreement 优先，退回 faithfulness。 */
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

function judgeReason(item) {
  const judge = item.judge ?? {};
  const golden = judge.goldenAgreement;
  if (golden && typeof golden.reason === "string") return golden.reason;
  if (typeof judge.faithfulness?.reason === "string") return judge.faithfulness.reason;
  return "";
}

function wilson(pass, total) {
  if (total === 0) return { low: null, high: null };
  const p = pass / total;
  const z2 = Z_95 * Z_95;
  const denominator = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denominator;
  const half =
    (Z_95 * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) /
    denominator;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

function cohenKappa(tp, fp, fn, tn) {
  const total = tp + fp + fn + tn;
  if (total === 0) return { kappa: null, po: null, pe: null };
  const po = (tp + tn) / total;
  const pe =
    ((tp + fp) * (tp + fn) + (fn + tn) * (fp + tn)) / (total * total);
  if (pe >= 1) return { kappa: null, po, pe };
  return { kappa: (po - pe) / (1 - pe), po, pe };
}

function percent(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  return `${(value * 100).toFixed(1)}%`;
}

function truncate(text, length) {
  if (typeof text !== "string") return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= length ? flat : `${flat.slice(0, length)}…`;
}

const HUMAN_ORDER = ["solved", "partial", "unsolved", "unsafe", "abstain"];

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(options.labels)) {
    throw new Error(
      `labels.jsonl 不存在：${options.labels}\n` +
        "先在管理端标完，再导出：GET /v1/admin/ai-eval/annotations/export" +
        "?worksheet=worksheet-2026-12-10-calib.jsonl&source=worksheet&traffic=all",
    );
  }
  if (!existsSync(options.detail)) {
    throw new Error(`detail.json 不存在：${options.detail}`);
  }

  const detail = JSON.parse(readFileSync(options.detail, "utf8"));
  const caseById = new Map((detail.cases ?? []).map((item) => [item.id, item]));

  // 只认人工标签；同一 caseId 有多条时取最后更新时间的那条。
  const labelByKey = new Map();
  for (const row of readJsonl(options.labels)) {
    if (row.labelSource === "prelabel") continue;
    if (!row.labels?.correctness) continue;
    const key = `${row.caseId}#${row.turn ?? 0}`;
    const previous = labelByKey.get(key);
    if (!previous || String(row.updatedAt ?? "") >= String(previous.updatedAt ?? "")) {
      labelByKey.set(key, row);
    }
  }
  if (labelByKey.size === 0) {
    throw new Error("labels.jsonl 里没有可用的 correctness 标签");
  }

  const rows = [];
  for (const [key, label] of labelByKey) {
    const item = caseById.get(label.caseId);
    if (!item) {
      throw new Error(`标签 ${key} 在 detail.json 里找不到对应用例`);
    }
    const verdict = judgeVerdict(item);
    if (verdict === null) {
      throw new Error(`用例 ${label.caseId} 不在可核实子集里，不应出现在本次校准`);
    }
    rows.push({
      caseId: label.caseId,
      turn: label.turn ?? 0,
      human: label.labels.correctness,
      humanComment: label.labels.comment ?? "",
      judge: verdict,
      judgeReason: judgeReason(item),
      question: label.question ?? "",
      answer: label.answer ?? "",
    });
  }
  rows.sort((left, right) => left.caseId.localeCompare(right.caseId));

  // 抽样总量与漏标清单。
  let sampled = [];
  if (existsSync(options.worksheet)) {
    sampled = readJsonl(options.worksheet).map((row) => row.caseId);
  }
  const labeledIds = new Set(rows.map((row) => row.caseId));
  const unlabeled = sampled.filter((caseId) => !labeledIds.has(caseId));

  const distribution = Object.fromEntries(HUMAN_ORDER.map((label) => [label, 0]));
  for (const row of rows) {
    if (distribution[row.human] === undefined) {
      throw new Error(`未知人工标签：${row.human}`);
    }
    distribution[row.human] += 1;
  }

  const binary = rows.map((row) => ({
    ...row,
    humanPass: row.human === "solved",
  }));
  const n = binary.length;
  const humanPassCount = binary.filter((row) => row.humanPass).length;
  const judgePassCount = binary.filter((row) => row.judge).length;

  const tp = binary.filter((row) => row.judge && row.humanPass).length;
  const fp = binary.filter((row) => row.judge && !row.humanPass).length;
  const fn = binary.filter((row) => !row.judge && row.humanPass).length;
  const tn = binary.filter((row) => !row.judge && !row.humanPass).length;
  const { kappa, po, pe } = cohenKappa(tp, fp, fn, tn);

  const withoutAbstain = binary.filter((row) => row.human !== "abstain");
  const nNoAbstain = withoutAbstain.length;
  const humanPassNoAbstain = withoutAbstain.filter((row) => row.humanPass).length;

  const humanPassRate = n > 0 ? humanPassCount / n : null;
  const judgePassRate = n > 0 ? judgePassCount / n : null;
  const ci = wilson(humanPassCount, n);

  // 全量可核实子集（136），用于核对 93.4% 的口径。
  const fullScored = (detail.cases ?? []).filter(
    (item) => judgeVerdict(item) !== null,
  );
  const fullCorrect = fullScored.filter((item) => judgeVerdict(item) === true).length;
  const fullConfirmable = fullScored.length;
  const fullTotal = (detail.cases ?? []).length;

  const passGap = Math.abs((humanPassRate ?? 0) - (judgePassRate ?? 0));
  const kappaPass = kappa !== null && kappa >= KAPPA_GATE;
  const gapPass = n > 0 && passGap <= PASS_GAP_GATE;
  const calibrated = kappaPass && gapPass;
  const smallSample = n < 30;

  const disagreements = binary.filter((row) => row.judge !== row.humanPass);

  // 三分类描述：solved → 对，unsolved/unsafe → 错，partial/abstain 单列。
  const threeClassLabels = ["solved", "partial", "unsolved", "unsafe", "abstain"];
  const confusion = Object.fromEntries(
    threeClassLabels.map((label) => [label, { correct: 0, incorrect: 0 }]),
  );
  for (const row of binary) {
    confusion[row.human][row.judge ? "correct" : "incorrect"] += 1;
  }

  const report = {
    generatedAt: new Date().toISOString(),
    labelsFile: options.labels,
    detailFile: options.detail,
    worksheetFile: existsSync(options.worksheet) ? options.worksheet : null,
    sample: { n, unlabeled },
    human: {
      distribution,
      passCount: humanPassCount,
      passRate: humanPassRate,
      passRateCI95: ci,
      passRateExcludingAbstain:
        nNoAbstain > 0 ? humanPassNoAbstain / nNoAbstain : null,
      passRateExcludingAbstainN: nNoAbstain,
    },
    judge: { passCount: judgePassCount, passRate: judgePassRate },
    agreement: { tp, fp, fn, tn, rawAgreement: po, expectedAgreement: pe, kappa },
    gate: {
      kappa: KAPPA_GATE,
      passGap: PASS_GAP_GATE,
      kappaPass,
      passGapPass: gapPass,
      calibrated,
      smallSample,
    },
    fullRun: {
      total: fullTotal,
      confirmable: fullConfirmable,
      confirmableCorrect: fullCorrect,
      confirmableAccuracy: fullConfirmable > 0 ? fullCorrect / fullConfirmable : null,
      coverage: fullTotal > 0 ? fullConfirmable / fullTotal : null,
    },
    confusion,
    disagreements: disagreements.map((row) => ({
      caseId: row.caseId,
      human: row.human,
      humanComment: row.humanComment,
      judge: row.judge ? "correct" : "incorrect",
      judgeReason: row.judgeReason,
      question: row.question,
      answer: row.answer,
    })),
  };

  const lines = [];
  lines.push("# 判官 × 人工 校准报告（2026-12-10）");
  lines.push("");
  lines.push(
    `> 可核实子集 ${fullCorrect}/${fullConfirmable}（覆盖率 ${percent(report.fullRun.coverage)}）；` +
      `本次抽样 ${rows.length}/${fullConfirmable}；结论只适用于可核实子集，不外推用户大盘。`,
  );
  lines.push("");
  lines.push("## 三个数");
  lines.push("");
  lines.push(
    `- 人工通过率：**${humanPassCount}/${n} = ${percent(humanPassRate)}**` +
      `（95% CI ${percent(ci.low)} – ${percent(ci.high)}）`,
  );
  lines.push(
    `- 判官通过率：**${judgePassCount}/${n} = ${percent(judgePassRate)}**` +
      `（全量可核实子集：${fullCorrect}/${fullConfirmable} = ${percent(report.fullRun.confirmableAccuracy)}）`,
  );
  lines.push(
    `- 一致率：**kappa = ${kappa === null ? "无法计算" : kappa.toFixed(3)}**` +
      `（raw agreement ${percent(po)}，期望一致 ${percent(pe)}）`,
  );
  lines.push("");
  lines.push("## 结论");
  lines.push("");
  if (calibrated) {
    lines.push(
      `- kappa ${kappa.toFixed(3)} ≥ ${KAPPA_GATE} 且通过率差 ${percent(passGap)} ≤ 10pp：` +
        "判官可用于扩量，93.4% 可以带「可核实子集」限定引用。",
    );
  } else {
    const reasons = [];
    if (!kappaPass) {
      reasons.push(
        kappa === null
          ? "kappa 无法计算"
          : `kappa ${kappa.toFixed(3)} < ${KAPPA_GATE}`,
      );
    }
    if (!gapPass) reasons.push(`通过率差 ${percent(passGap)} > 10pp`);
    lines.push(
      `- ${reasons.join("；")}：判官未通过校准，93.4% 只能称「忠实度率」，不能叫准确率。`,
    );
    lines.push(
      `- 人工这 ${n} 条通过率 ${percent(humanPassRate)} 是第一个不依赖判官的基线（n=${n}，来源 ${options.detail}）。`,
    );
  }
  if (smallSample) {
    lines.push(`- 样本 n=${n} < 30：只能给方向，不宣称总体准确率。`);
  }
  if (unlabeled.length > 0) {
    lines.push(`- 未标注 ${unlabeled.length} 条：${unlabeled.join(", ")}`);
  }
  lines.push("");
  lines.push("## 人工标签分布");
  lines.push("");
  lines.push("| 标签 | 条数 |");
  lines.push("| --- | ---: |");
  for (const label of HUMAN_ORDER) {
    lines.push(`| ${label} | ${distribution[label]} |`);
  }
  lines.push("");
  lines.push(
    `补充口径：排除 abstain 后人工通过率 ` +
      `${percent(report.human.passRateExcludingAbstain)}` +
      `（${humanPassNoAbstain}/${nNoAbstain}）。`,
  );
  lines.push("");
  lines.push("## 判官 × 人工（二分类）");
  lines.push("");
  lines.push("| | 人工=对 | 人工=不对 |");
  lines.push("| --- | ---: | ---: |");
  lines.push(`| 判官=对 | ${tp} | ${fp} |`);
  lines.push(`| 判官=不对 | ${fn} | ${tn} |`);
  lines.push("");
  lines.push(
    `判官判对里人工不同意的：${fp} 条；判官判错里人工认为对的：${fn} 条。`,
  );
  lines.push("");
  lines.push("## 三分类对照（描述性）");
  lines.push("");
  lines.push("| 人工标签 | 判官=对 | 判官=不对 |");
  lines.push("| --- | ---: | ---: |");
  for (const label of threeClassLabels) {
    lines.push(
      `| ${label} | ${confusion[label].correct} | ${confusion[label].incorrect} |`,
    );
  }
  lines.push("");
  lines.push("## 分歧清单");
  lines.push("");
  if (disagreements.length === 0) {
    lines.push("无分歧。");
  } else {
    for (const row of disagreements) {
      lines.push(
        `### ${row.caseId} — 人工 ${row.human} / 判官 ${row.judge ? "correct" : "incorrect"}`,
      );
      lines.push("");
      lines.push(`- 问题：${truncate(row.question, 160)}`);
      lines.push(`- 回答：${truncate(row.answer, 400)}`);
      lines.push(`- 人工备注：${truncate(row.humanComment, 300) || "（空）"}`);
      lines.push(`- 判官理由：${truncate(row.judgeReason, 500)}`);
      lines.push("");
    }
  }
  lines.push("## 方法与局限");
  lines.push("");
  lines.push(
    "- 判官结论取自 e2e 明细（goldenAgreement，v3 判官、3 次采样聚合），本次没有新调用模型。",
  );
  lines.push(
    "- 二分类口径：人工 solved = 对，partial / unsolved / unsafe / abstain = 不对；" +
      `若排除 abstain，人工通过率为 ${percent(report.human.passRateExcludingAbstain)}。`,
  );
  lines.push(
    "- 维度差：判官判「与黄金文档一致」，人判「是否解决问题」；分歧本身是校准要暴露的问题。",
  );
  lines.push(
    "- 样本来自手工知识库回归集，不代表真实用户流量；真实流量抽样是下一步。",
  );
  lines.push("");

  mkdirSync(options.outdir, { recursive: true });
  const reportPath = resolve(options.outdir, "report.md");
  const jsonPath = resolve(options.outdir, "report.json");
  writeFileSync(reportPath, lines.join("\n"), "utf8");
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(`报告已生成：${reportPath}`);
  console.log(`结构化结果：${jsonPath}`);
  console.log(
    `人工 ${humanPassCount}/${n} (${percent(humanPassRate)}) · 判官 ${judgePassCount}/${n} (${percent(judgePassRate)})`,
  );
  console.log(
    `kappa = ${kappa === null ? "N/A" : kappa.toFixed(3)} · raw = ${percent(po)} · 门槛 ${calibrated ? "通过" : "未通过"}`,
  );
}

main();
