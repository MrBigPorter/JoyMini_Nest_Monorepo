#!/usr/bin/env node
/**
 * 离线 golden 溯源审计（metric spec 6 / answer_accuracy-v4）。
 *
 *   node tools/eval/e2e/audit-golden-grounding.mjs [--dataset NAME] [--version-id ID] [--offline]
 *
 * 对激活数据集里每条带 `expectedAnswer` 与 `expectedDocIds` 的知识用例：
 *   1. 以知识库为唯一权威，把 `expectedAnswer` 当作回答与目标事实，
 *      只带 golden 证据调用管理端判官（judgeSpecVersion = v7 / correctness-v3）；
 *   2. 判官返回 reference_gap → `kb_gap`，其余成功分层结论 → `kb_grounded`；
 *      判官失败 → `audit_error`（不算缺口，也不算回答错误）；
 *   3. 对 `kb_gap` 输出缺口清单：问题、缺口事实、查过的文档/章节。
 *
 * 只读数据集与知识库，只写 `tools/eval/e2e/reports/golden-grounding-<ts>/`；
 * 不修改知识库 md、不改用例、不改数据集指纹、不写数据库。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAdminApi } from "./admin.mjs";
import { loadConfig } from "./config.mjs";
import {
  applyDatasetArgsToEnv,
  loadDataset,
  parseDatasetArgs,
} from "./dataset-source.mjs";
import { classifyJudgeError } from "./judge.mjs";
import {
  normalizeCorrectnessVerdict,
  normalizeJudgeStringList,
} from "./judge-normalization.mjs";

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const log = (message) => process.stderr.write(`[audit] ${message}\n`);

export const AUDIT_VERSION = "v1";
export const AUDIT_JUDGE_SPEC_VERSION = "v7";
export const AUDIT_VERDICTS = Object.freeze(["kb_grounded", "kb_gap", "audit_error"]);

const stringList = normalizeJudgeStringList;

function parseAuditVerdict(judge) {
  if (typeof judge?.verdict !== "string") return null;
  return normalizeCorrectnessVerdict(judge.verdict);
}

/**
 * 判官结果 → 审计分类。
 *
 * - reference_gap → kb_gap（缺口事实来自 gapFacts，缺失时兜底记录 reason）
 * - complete / incomplete → kb_grounded
 * - incorrect（预期答案本身与 KB 冲突）→ kb_gap，供内容 owner 核对
 * - 无有效分层结论 / 判官失败 → audit_error
 */
export function classifyGroundingVerdict(judge) {
  const parsedVerdict = parseAuditVerdict(judge);
  const verdict = parsedVerdict ?? null;
  if (verdict === "complete" || verdict === "incomplete") {
    return {
      status: "kb_grounded",
      verdict,
      gapFacts: [],
      missingFacts: stringList(judge?.missingFacts),
      unsupportedClaims: stringList(judge?.unsupportedClaims),
      reason: String(judge?.reason ?? ""),
    };
  }
  if (verdict === "reference_gap" || verdict === "incorrect") {
    const gapFacts = stringList(judge?.gapFacts);
    const fallback = stringList(judge?.unsupportedClaims);
    return {
      status: "kb_gap",
      verdict,
      gapFacts:
        gapFacts.length > 0
          ? gapFacts
          : fallback.length > 0
            ? fallback
            : [String(judge?.reason ?? "").trim() || "judge reported gap"],
      missingFacts: stringList(judge?.missingFacts),
      unsupportedClaims: fallback,
      reason: String(judge?.reason ?? ""),
    };
  }
  const reason = String(judge?.reason ?? "").trim();
  return {
    status: "audit_error",
    verdict: verdict ?? (typeof judge?.verdict === "string" ? judge.verdict : null),
    gapFacts: [],
    missingFacts: [],
    unsupportedClaims: [],
    errorKind:
      typeof judge?.errorKind === "string" && judge.errorKind
        ? judge.errorKind
        : reason
          ? classifyJudgeError(reason)
          : "unknown",
    reason: reason || "no verdict",
  };
}

/** 只有登记了预期答案与 golden 文档的用例可做溯源审计。 */
export function selectAuditItems(items = []) {
  return (items ?? []).filter(
    (item) =>
      item &&
      typeof item.id === "string" &&
      item.id.length > 0 &&
      typeof item.query === "string" &&
      item.query.trim().length > 0 &&
      typeof item.expectedAnswer === "string" &&
      item.expectedAnswer.trim().length > 0 &&
      Array.isArray(item.expectedDocIds) &&
      item.expectedDocIds.length > 0,
  );
}

function documentTitleMap(documents = []) {
  const map = new Map();
  for (const doc of documents ?? []) {
    const key = doc?.docId ?? doc?.id;
    if (!key) continue;
    const title =
      doc?.title ?? doc?.name ?? doc?.fileName ?? doc?.filename ?? null;
    map.set(key, title);
  }
  return map;
}

function chapterLabels(chunks) {
  if (!Array.isArray(chunks)) return [];
  return chunks
    .map((chunk, index) => {
      const label =
        chunk?.headingPath ??
        chunk?.section ??
        chunk?.heading ??
        chunk?.title ??
        null;
      if (typeof label === "string" && label.trim()) return label.trim();
      const chunkIndex = chunk?.chunkIndex ?? chunk?.index ?? index;
      return `chunk#${chunkIndex}`;
    })
    .filter(Boolean);
}

/**
 * 逐条审计（纯编排，不改动入参）。
 *
 * `judge` 接收判官请求体并返回端点响应；`chaptersByDoc` 可选，补充每个文档
 * 查过的章节/chunk 标签。任何一条判官抛错只记 audit_error，不中断整批。
 */
export async function auditGoldenItems({
  items = [],
  judge,
  documents = [],
  chaptersByDoc = null,
} = {}) {
  if (typeof judge !== "function") {
    throw new Error("auditGoldenItems 需要注入 judge 函数");
  }
  const titles = documentTitleMap(documents);
  const entries = [];
  for (const item of selectAuditItems(items)) {
    const payload = {
      question: item.query,
      answer: item.expectedAnswer,
      expectedAnswer: item.expectedAnswer,
      expectedDocIds: [...item.expectedDocIds],
      judgeSpecVersion: AUDIT_JUDGE_SPEC_VERSION,
    };
    let raw;
    try {
      raw = await judge(payload);
    } catch (error) {
      const reason = `judge_error: ${error?.message ?? error}`;
      raw = {
        errorKind: classifyJudgeError(reason),
        reason,
      };
    }
    const classified = classifyGroundingVerdict(raw);
    const checkedDocs = item.expectedDocIds.map((docId) => {
      const chapters =
        typeof chaptersByDoc === "function"
          ? chapterLabels(chaptersByDoc(docId))
          : Array.isArray(chaptersByDoc?.[docId])
            ? chapterLabels(chaptersByDoc[docId])
            : [];
      return {
        docId,
        title: titles.get(docId) ?? null,
        ...(chapters.length > 0 ? { chapters } : {}),
      };
    });
    entries.push({
      id: item.id,
      question: item.query,
      expectedAnswer: item.expectedAnswer,
      expectedDocIds: [...item.expectedDocIds],
      judgeSpecVersion: raw?.judgeSpecVersion ?? AUDIT_JUDGE_SPEC_VERSION,
      judgePromptVersion: raw?.judgePromptVersion ?? null,
      ...classified,
      checkedDocs,
    });
  }
  return entries;
}

export function summarizeAudit(entries = []) {
  const counts = { kb_grounded: 0, kb_gap: 0, audit_error: 0 };
  for (const entry of entries) {
    if (entry.status in counts) counts[entry.status] += 1;
    else counts.audit_error += 1;
  }
  return {
    total: entries.length,
    kbGrounded: counts.kb_grounded,
    kbGap: counts.kb_gap,
    auditError: counts.audit_error,
    kbGapRate:
      counts.kb_grounded + counts.kb_gap > 0
        ? counts.kb_gap / (counts.kb_grounded + counts.kb_gap)
        : null,
  };
}

function renderCheckedDocs(docs) {
  return (docs ?? [])
    .map((doc) => {
      const label = doc.title ? `${doc.docId}（${doc.title}）` : doc.docId;
      const chapters =
        Array.isArray(doc.chapters) && doc.chapters.length > 0
          ? `：${doc.chapters.slice(0, 12).join("、")}`
          : "";
      return `${label}${chapters}`;
    })
    .join("；");
}

export function renderAuditMarkdown(result) {
  const lines = [];
  const summary = result.summary;
  lines.push("# Golden 溯源审计（知识库唯一权威）");
  lines.push("");
  lines.push(`- 审计版本：\`${result.auditVersion}\``);
  lines.push(
    `- 数据集：\`${result.dataset?.name ?? "—"}\` v${result.dataset?.version ?? "—"}（离线：${result.dataset?.offline ? "是" : "否"}）`,
  );
  lines.push(
    `- 判官：\`${result.judgeSpecVersion}\` / 提示词 \`${result.judgePromptVersion ?? "—"}\``,
  );
  lines.push(
    `- 结果：共 ${summary.total} 条，kb_grounded ${summary.kbGrounded}，kb_gap ${summary.kbGap}，audit_error ${summary.auditError}`,
  );
  lines.push("");
  const gaps = (result.entries ?? []).filter((e) => e.status === "kb_gap");
  if (gaps.length > 0) {
    lines.push("## KB 缺口清单");
    lines.push("");
    lines.push("> 不计回答错误、不进准确率分母；请内容 owner 核对后补知识库，并重新审计。");
    lines.push("");
    for (const entry of gaps) {
      lines.push(`### \`${entry.id}\``);
      lines.push(`- 问题：${entry.question}`);
      lines.push(`- 判官结论：\`${entry.verdict ?? "—"}\`；理由：${entry.reason || "—"}`);
      lines.push(`- 缺口事实：${entry.gapFacts.join("；") || "—"}`);
      lines.push(`- 查过的文档/章节：${renderCheckedDocs(entry.checkedDocs) || "—"}`);
      lines.push("");
    }
  }
  const errors = (result.entries ?? []).filter((e) => e.status === "audit_error");
  if (errors.length > 0) {
    lines.push("## 审计失败（非缺口，非回答错误）");
    lines.push("");
    for (const entry of errors) {
      lines.push(
        `- \`${entry.id}\`（${entry.errorKind ?? "unknown"}）：${entry.reason || "—"}`,
      );
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export function parseAuditArgs(argv = []) {
  const args = parseDatasetArgs(argv);
  let out = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index] ?? "");
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    if (flag !== "--out") continue;
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[index + 1];
    if (value === undefined || String(value).trim() === "") {
      throw new Error("--out 需要一个值");
    }
    out = String(value);
    if (eq < 0) index += 1;
  }
  return { ...args, out };
}

export async function main(env = process.env, argv = process.argv.slice(2)) {
  const args = parseAuditArgs(argv);
  const nextEnv = applyDatasetArgsToEnv(env, args);
  const config = loadConfig(nextEnv);
  const admin = createAdminApi(config, {
    logger: { log, warn: log, error: log },
  });
  const dataset = await loadDataset({ api: admin, env: nextEnv });
  let documents = [];
  try {
    documents = await admin.listDocuments();
  } catch (error) {
    log(`文档列表读取失败（缺口清单只保留 docId）：${error?.message ?? error}`);
  }

  // 只对缺口用例补齐章节信息，避免对全量文档拉 chunk。
  const entries = await auditGoldenItems({
    items: dataset.items,
    documents,
    judge: (payload) => admin.judgeFaithfulness(payload),
  });
  const gaps = entries.filter((entry) => entry.status === "kb_gap");
  const docIds = [...new Set(gaps.flatMap((entry) => entry.expectedDocIds))];
  const chaptersByDoc = {};
  for (const docId of docIds) {
    const chunks = await admin.getChunksByDocId(docId).catch(() => []);
    chaptersByDoc[docId] = chapterLabels(chunks);
  }
  const withChapters = entries.map((entry) => {
    if (entry.status !== "kb_gap") return entry;
    return {
      ...entry,
      checkedDocs: entry.checkedDocs.map((doc) => {
        const chapters = chaptersByDoc[doc.docId];
        return Array.isArray(chapters) && chapters.length > 0
          ? { ...doc, chapters }
          : doc;
      }),
    };
  });

  const firstJudge =
    entries.find((entry) => entry.judgePromptVersion)?.judgePromptVersion ??
    null;
  const result = {
    auditVersion: AUDIT_VERSION,
    generatedAt: new Date().toISOString(),
    judgeSpecVersion: AUDIT_JUDGE_SPEC_VERSION,
    judgePromptVersion: firstJudge,
    dataset: {
      name: dataset.provenance?.datasetName ?? nextEnv.EVAL_GOLDEN_DATASET ?? null,
      version: dataset.provenance?.version ?? null,
      versionId: dataset.provenance?.versionId ?? null,
      contentHash: dataset.provenance?.contentHash ?? null,
      offline: Boolean(dataset.offline),
    },
    summary: summarizeAudit(withChapters),
    entries: withChapters,
  };

  const stamp = new Date()
    .toISOString()
    .replace(/[-:T]/g, "")
    .slice(0, 14);
  const outDir = args.out
    ? path.resolve(args.out)
    : path.join(E2E_DIR, "reports", `golden-grounding-${stamp}`);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "golden-grounding.json"),
    `${JSON.stringify(result, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.writeFileSync(path.join(outDir, "summary.md"), renderAuditMarkdown(result), {
    mode: 0o600,
  });
  log(`报告已写入 ${outDir}/summary.md`);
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
