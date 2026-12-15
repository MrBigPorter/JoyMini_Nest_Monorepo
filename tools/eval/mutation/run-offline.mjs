#!/usr/bin/env node
/**
 * 变异检查（离线回答层）——验证「判官 + 指标尺子」不是摆设。
 *
 * 做法：从一份 detail.json 里挑出判官基线判对的知识题，把答案轮换成
 * 另一道题的答案（等价于「换错文档」后系统答了错误内容），再调用同一个
 * judge 端点重新判定；变异后的通过率必须严格下降，否则说明尺子失灵。
 *
 * 用法：
 *   node tools/eval/mutation/run-offline.mjs \
 *     --detail tools/eval/e2e/reports/<run>/detail.json \
 *     [--limit 10] [--out tools/eval/mutation/reports/<timestamp>]
 *
 * 只读 detail.json 与 DB（取 admin 令牌），唯一的写操作是把报告写到 --out。
 * 不改业务代码、不改配置、不写数据库。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAdminApi, readBackendEnv } from "../e2e/admin.mjs";
import { loadConfig } from "../e2e/config.mjs";
import { createThrottle } from "../e2e/http.mjs";
import { judgeGoldenAgreement } from "../e2e/judge.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");

export const MUTATION_VERSION = "offline-answer-swap-v1";
const DEFAULT_LIMIT = 10;
const DEFAULT_DETAIL = path.join(
  ROOT,
  "tools/eval/e2e/reports/20261216-004820/detail.json",
);

const log = (message) => process.stderr.write(`[mutation] ${message}\n`);

function timestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function parseArgs(argv = []) {
  const options = {
    detail: DEFAULT_DETAIL,
    limit: DEFAULT_LIMIT,
    out: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--detail") options.detail = path.resolve(argv[++index]);
    else if (arg === "--limit") options.limit = Number(argv[++index]);
    else if (arg === "--out") options.out = path.resolve(argv[++index]);
    else throw new Error(`未知参数：${arg}`);
  }
  if (!Number.isInteger(options.limit) || options.limit < 2) {
    throw new Error("--limit 必须是 ≥ 2 的整数（至少两条才能互相轮换答案）");
  }
  return options;
}

function lastRound(item) {
  const rounds = item?.rounds ?? [];
  return rounds.length > 0 ? rounds[rounds.length - 1] : null;
}

/** 取基线判官判对、有真实答案和 expectedAnswer 的知识题。 */
export function selectBaselineCases(cases, limit = DEFAULT_LIMIT) {
  const eligible = (cases ?? [])
    .filter((item) => {
      if (item.status !== "ok" || item.kind !== "knowledge") return false;
      const judge = item.judge?.goldenAgreement;
      if (!judge || judge.applicable === false || judge.faithful !== true) {
        return false;
      }
      const round = lastRound(item);
      const answer = String(round?.reply?.content ?? "").trim();
      return (
        answer.length > 0 &&
        String(item.expectedAnswer ?? "").trim().length > 0 &&
        String(round?.question ?? "").trim().length > 0
      );
    })
    .sort((left, right) => left.id.localeCompare(right.id));
  if (eligible.length < limit) {
    throw new Error(
      `基线判对的知识题只有 ${eligible.length} 条，不够选 ${limit} 条做变异检查`,
    );
  }
  // 按 id 排序后均匀取样，避免只覆盖同一个 doc/domain 的相邻题。
  if (eligible.length === limit) return eligible;
  const step = eligible.length / limit;
  return Array.from({ length: limit }, (_, index) =>
    eligible[Math.floor(index * step)],
  );
}

/** 把每条答案轮换成下一条的答案，模拟「换错文档/答了另一题」。 */
export function buildMutations(items) {
  return items.map((item, index) => {
    const next = items[(index + 1) % items.length];
    const round = lastRound(item);
    const nextRound = lastRound(next);
    return {
      caseId: item.id,
      question: round.question ?? "",
      baselineAnswer: round.reply?.content ?? "",
      mutatedAnswer: nextRound.reply?.content ?? "",
      mutatedFrom: next.id,
      expectedAnswer: item.expectedAnswer ?? null,
      expectedDocIds: item.expectedDocIds ?? [],
      citedDocIds: item.judge?.retrieval?.citedDocIds ?? [],
      baseline: item.judge?.goldenAgreement ?? null,
    };
  });
}

function truncate(text, length) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length <= length ? flat : `${flat.slice(0, length)}…`;
}

function percent(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  return `${(value * 100).toFixed(1)}%`;
}

function renderReport({ meta, summary, rows }) {
  const lines = [
    "# 变异检查（离线回答层）",
    "",
    `- 输入：\`${meta.detail}\``,
    `- 运行时间：${meta.at}`,
    `- 变异版本：\`${meta.mutationVersion}\``,
    `- 判官规范：\`${meta.judgeSpecVersion ?? "unknown"}\``,
    `- 样本：${summary.total} 条基线判对知识题；把答案轮换为另一题答案后重判`,
    "",
    "## 结果",
    "",
    `| 指标 | 基线 | 变异后 |`,
    `| --- | ---: | ---: |`,
    `| 判官判对 | ${summary.baselinePass}/${summary.total} = ${percent(summary.baselineRate)} | ${summary.mutatedPass}/${summary.total} = ${percent(summary.mutatedRate)} |`,
    `| 判官错误 | 0 | ${summary.judgeErrors} |`,
    "",
    `- 下降幅度：${percent(summary.dropRate)}（${summary.baselinePass} → ${summary.mutatedPass}）`,
    `- 结论：**${summary.verdict === "PASS" ? "通过（分数下降，尺子有效）" : "未通过（分数未下降，先修尺子）"}**`,
    "",
    "## 逐条",
    "",
    "| 用例 | 答案换成 | 基线 faithful / score | 变异 faithful / score | 判官理由 |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${row.caseId} | ${row.mutatedFrom} | ${row.baselineFaithful} / ${row.baselineScore ?? "-"} | ${row.mutatedFaithful} / ${row.mutatedScore ?? "-"} | ${truncate(row.reason, 120)} |`,
    ),
    "",
  ];
  return `${lines.join("\n")}\n`;
}

export async function runMutationCheck(env = process.env, options = {}) {
  const detailPath = options.detail ?? DEFAULT_DETAIL;
  if (!fs.existsSync(detailPath)) {
    throw new Error(`detail.json 不存在：${detailPath}`);
  }
  const detail = JSON.parse(fs.readFileSync(detailPath, "utf8"));
  if (!Array.isArray(detail.cases)) {
    throw new Error(`${detailPath} 缺少 cases 数组`);
  }

  const selected = selectBaselineCases(detail.cases, options.limit ?? DEFAULT_LIMIT);
  const mutations = buildMutations(selected);
  const config = loadConfig(env);
  const stats = { requests: 0, throttled: 0, retries: 0 };
  const admin = createAdminApi(config, {
    logger: { log, warn: log, error: log },
    throttle: createThrottle({ perMinute: config.httpPerMinute }),
    stats,
  });

  const reportedSpec = readBackendEnv("EVAL_JUDGE_SPEC") ?? "v5";
  const results = [];
  for (const mutation of mutations) {
    const verdict = await judgeGoldenAgreement({
      admin,
      question: mutation.question,
      answer: mutation.mutatedAnswer,
      expectedAnswer: mutation.expectedAnswer,
      expectedDocIds: mutation.expectedDocIds,
      citedDocIds: mutation.citedDocIds,
    });
    results.push({
      caseId: mutation.caseId,
      mutatedFrom: mutation.mutatedFrom,
      baselineFaithful: mutation.baseline?.faithful ?? null,
      baselineScore: mutation.baseline?.score ?? null,
      mutatedFaithful: verdict?.faithful ?? null,
      mutatedScore: verdict?.score ?? null,
      reason: verdict?.reason ?? "",
      errorKind: verdict?.errorKind ?? null,
      judgeSpecVersion: verdict?.judgeSpecVersion ?? reportedSpec,
    });
    log(
      `${mutation.caseId} ← ${mutation.mutatedFrom}: baseline=${mutation.baseline?.faithful} mutated=${verdict?.faithful} score=${verdict?.score ?? "-"}`,
    );
  }

  const total = results.length;
  const baselinePass = results.filter((row) => row.baselineFaithful === true).length;
  const mutatedPass = results.filter((row) => row.mutatedFaithful === true).length;
  const judgeErrors = results.filter(
    (row) => row.mutatedFaithful === null && row.errorKind && row.errorKind !== "not_applicable",
  ).length;
  const baselineRate = total === 0 ? null : baselinePass / total;
  const mutatedRate = total === 0 ? null : mutatedPass / total;
  const dropRate =
    baselineRate === null || mutatedRate === null ? null : baselineRate - mutatedRate;
  const verdict =
    judgeErrors === 0 && mutatedRate !== null && baselineRate !== null && mutatedRate < baselineRate
      ? "PASS"
      : "FAIL";
  const summary = {
    total,
    baselinePass,
    baselineRate,
    mutatedPass,
    mutatedRate,
    dropRate,
    judgeErrors,
    verdict,
  };
  const meta = {
    detail: detailPath,
    at: new Date().toISOString(),
    mutationVersion: MUTATION_VERSION,
    judgeSpecVersion: results[0]?.judgeSpecVersion ?? reportedSpec,
    stats,
  };
  return { meta, summary, results };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = await runMutationCheck(process.env, options);
  const outDir =
    options.out ?? path.join(HERE, "reports", timestamp());
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "report.json"),
    `${JSON.stringify(result, null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(outDir, "report.md"),
    renderReport({ ...result, rows: result.results }),
    "utf8",
  );
  console.log(
    `变异检查：${result.summary.verdict}；基线 ${result.summary.baselinePass}/${result.summary.total} → 变异 ${result.summary.mutatedPass}/${result.summary.total}；报告 ${path.relative(ROOT, outDir)}/report.md`,
  );
  if (result.summary.verdict !== "PASS") process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.stack ?? error);
    process.exitCode = 1;
  });
}
