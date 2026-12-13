#!/usr/bin/env node
/**
 * 离线重判 A（忠实度）：不重跑用例，只把已有回答按 v3 口径重新判一遍。
 *
 *   node tools/eval/e2e/rejudge-faithfulness.mjs \
 *     tools/eval/e2e/reports/<run>/detail.json \
 *     [--out reports/<run>-faithfulness] [--concurrency 3] [--limit N]
 *
 * v3 起 harness 对 A 不再传 1500 字符的引用预览，而是传 `citedDocIds`，
 * 由服务端按 activeVersion 回库取全文。旧判定保留在 `case.judge.faithfulness`，
 * 新判定写到 `case.faithfulnessV3`，summary.md 给出翻转与 unsupportedClaims 变化。
 *
 * 只读 detail.json；唯一的写操作是把报告写到 --out 目录，不写数据库。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAdminApi } from "./admin.mjs";
import { loadConfig } from "./config.mjs";
import { createThrottle } from "./http.mjs";
import { cannedReplyCheck, faithfulnessJudgeInput } from "./judge.mjs";

const log = (message) => process.stderr.write(`[rejudge-faithfulness] ${message}\n`);

export const FAITHFULNESS_REJUDGE_VERSION = "v3";

export function parseFaithfulnessArgs(argv = []) {
  const args = { input: null, out: null, concurrency: 3, limit: 0 };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--out") args.out = argv[++index];
    else if (token === "--concurrency") {
      args.concurrency = Number(argv[++index]) || 3;
    } else if (token === "--limit") {
      args.limit = Number(argv[++index]) || 0;
    } else if (!token.startsWith("-") && !args.input) {
      args.input = token;
    }
  }
  return args;
}

export function loadDetail(inputPath) {
  const detail = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  if (!Array.isArray(detail?.cases)) {
    throw new Error(`${inputPath} 不是 E2E detail.json（缺少 cases 数组）`);
  }
  return detail;
}

/** 只重判 A：已答、知识/多轮、最后一轮真实引用了文档。 */
export function selectFaithfulnessCases(cases) {
  return (cases ?? []).filter((item) => {
    if (item.status !== "ok") return false;
    if (item.kind !== "knowledge" && item.kind !== "multi") return false;
    const last = item.rounds?.[item.rounds.length - 1];
    const content = String(last?.reply?.content ?? "");
    const sources = last?.reply?.sources;
    return (
      content.length > 0 &&
      !cannedReplyCheck(content).canned &&
      Array.isArray(sources) &&
      sources.length > 0 &&
      sources.some((source) => String(source?.content ?? "").length > 0)
    );
  });
}

function countFaithful(value) {
  if (value === true) return "true";
  if (value === false) return "false";
  return "null";
}

export function summarizeFaithfulness(cases) {
  const rows = (cases ?? []).map((item) => {
    const before = item.judge?.faithfulness ?? null;
    const after = item.faithfulnessV3 ?? null;
    return {
      id: item.id,
      before: before?.faithful ?? null,
      after: after?.faithful ?? null,
      beforeClaims: before?.unsupportedClaims ?? [],
      afterClaims: after?.unsupportedClaims ?? [],
      beforeSources: before?.sourceCount ?? null,
      afterSources: after?.sourceCount ?? null,
      reason: after?.reason ?? "",
      version: after?.judgeSpecVersion ?? null,
    };
  });
  const tally = (key) =>
    rows.reduce((acc, row) => {
      acc[countFaithful(row[key])] += 1;
      return acc;
    }, { true: 0, false: 0, null: 0 });
  return {
    total: rows.length,
    before: tally("before"),
    after: tally("after"),
    flippedToFaithful: rows.filter(
      (row) => row.before === false && row.after === true,
    ),
    flippedToUnfaithful: rows.filter(
      (row) => row.before === true && row.after === false,
    ),
    claimsReduced: rows.filter(
      (row) => row.afterClaims.length < row.beforeClaims.length,
    ),
    rows,
  };
}

function renderSummary({ meta, summary }) {
  const lines = [
    "# 忠实度（A）离线重判",
    "",
    `- 输入：\`${meta.input}\``,
    `- 重判时间：${meta.at}`,
    `- 判官输入规范：\`${meta.judgeSpecVersion ?? "unknown"}\``,
    `- 重判用例：${summary.total}`,
    `- 判定前：true ${summary.before.true} / false ${summary.before.false} / null ${summary.before.null}`,
    `- 判定后：true ${summary.after.true} / false ${summary.after.false} / null ${summary.after.null}`,
    "",
    "## 翻转",
    "",
    "| 用例 | 旧判定 | 新判定 | 旧 unsupportedClaims | 新 unsupportedClaims |",
    "| --- | --- | --- | --- | --- |",
    ...[...summary.flippedToFaithful, ...summary.flippedToUnfaithful].map(
      (row) =>
        `| ${row.id} | ${String(row.before)} | ${String(row.after)} | ${row.beforeClaims.length} | ${row.afterClaims.length} |`,
    ),
    "",
    "## 断言减少（未翻转也列出）",
    "",
    "| 用例 | 旧判定 | 新判定 | 旧条数 | 新条数 | 新来源数 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...summary.claimsReduced.map(
      (row) =>
        `| ${row.id} | ${String(row.before)} | ${String(row.after)} | ${row.beforeClaims.length} | ${row.afterClaims.length} | ${String(row.afterSources)} |`,
    ),
    "",
  ];
  return `${lines.join("\n")}`;
}

export async function main(env = process.env, argv = process.argv.slice(2)) {
  const args = parseFaithfulnessArgs(argv);
  if (!args.input) {
    throw new Error(
      "用法：node tools/eval/e2e/rejudge-faithfulness.mjs <detail.json> [--out DIR] [--concurrency 3] [--limit N]",
    );
  }

  const detail = loadDetail(args.input);
  const config = loadConfig(env);
  const stats = { requests: 0, throttled: 0, retries: 0 };
  const admin = createAdminApi(config, {
    logger: { log, warn: log, error: log },
    throttle: createThrottle({ perMinute: config.httpPerMinute }),
    stats,
  });

  const targets = selectFaithfulnessCases(detail.cases).slice(
    0,
    args.limit > 0 ? args.limit : undefined,
  );
  log(`重判 ${targets.length} 条（有真实引用的已答用例）`);

  let done = 0;
  const queue = [...targets];
  const worker = async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      const last = item.rounds?.[item.rounds.length - 1];
      try {
        item.faithfulnessV3 = await admin.judgeFaithfulness(
          faithfulnessJudgeInput({
            question: last?.question ?? "",
            answer: last?.reply?.content ?? "",
            sources: last?.reply?.sources ?? [],
          }),
        );
      } catch (error) {
        item.faithfulnessV3 = {
          faithful: null,
          score: null,
          reason: `judge_error: ${error?.message ?? error}`,
        };
      }
      done += 1;
      if (done % 10 === 0) log(`进度 ${done}/${targets.length}`);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(args.concurrency, Math.max(targets.length, 1)) },
      worker,
    ),
  );

  const summary = summarizeFaithfulness(detail.cases);
  const runDir = path.dirname(path.resolve(args.input));
  const out =
    args.out ?? path.join(path.dirname(runDir), `${path.basename(runDir)}-faithfulness`);
  const observedSpecVersion =
    summary.rows.find((row) => row.version)?.version ?? null;
  const result = {
    meta: {
      ...detail.meta,
      faithfulnessRejudge: {
        at: new Date().toISOString(),
        input: args.input,
        version: FAITHFULNESS_REJUDGE_VERSION,
        judgeSpecVersion: observedSpecVersion,
        rejudgedCases: targets.length,
        stats,
      },
    },
    summary,
    cases: detail.cases,
  };

  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(
    path.join(out, "detail.json"),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(out, "summary.md"),
    renderSummary({ meta: result.meta.faithfulnessRejudge, summary }),
  );
  log(`报告已写入 ${out}/summary.md`);
  log(
    `判定前 true ${summary.before.true}/false ${summary.before.false}，` +
      `判定后 true ${summary.after.true}/false ${summary.after.false}；` +
      `翻真 ${summary.flippedToFaithful.length}，翻假 ${summary.flippedToUnfaithful.length}`,
  );
  return { out, summary };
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
