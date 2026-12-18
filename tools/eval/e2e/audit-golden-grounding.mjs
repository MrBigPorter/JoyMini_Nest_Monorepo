#!/usr/bin/env node
/**
 * 离线 golden 溯源审计（metric spec 7 / answer_accuracy-v5）。
 *
 *   node tools/eval/e2e/audit-golden-grounding.mjs [--dataset NAME] [--version-id ID] [--offline]
 *   node tools/eval/e2e/audit-golden-grounding.mjs --propose-required-facts [--propose-out DIR]
 *
 * 默认以用例结构化 `requiredFacts` 为审计对象：
 *   1. 把每条事实与来源引用交给管理端判官（judgeSpecVersion = v8 /
 *      correctness-v4）；golden 文档由服务端按当前激活版本解析成 chunk 证据，
 *      来源 chunk 以 cited 角色补充；
 *   2. 判官返回 reference_gap / incorrect → 逐 factId 标记 `kb_gap`，
 *      其余成功分层结论 → `kb_grounded`；判官失败 → `audit_error`；
 *   3. 输出缺口清单：caseId、factId、factText、查过的文档/章节。
 *
 * `--propose-required-facts` 为草案模式：从 `expectedAnswer` + 当前激活 KB chunk
 * 生成候选 `requiredFacts` 草案（`draft: true`），写入独立目录
 * `tools/eval/e2e/reports/required-facts-drafts-<ts>/`，不调用判官/写接口。
 *
 * 只读数据集与知识库，只写对应报告目录；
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

export const AUDIT_VERSION = "v2";
export const AUDIT_JUDGE_SPEC_VERSION = "v8";
export const AUDIT_VERDICTS = Object.freeze([
  "kb_grounded",
  "kb_gap",
  "audit_error",
]);
export const FACT_GROUNDING_VERDICTS = Object.freeze([
  "kb_grounded",
  "kb_gap",
  "audit_error",
]);

const stringList = normalizeJudgeStringList;
const SOURCE_REF_FIELDS = [
  "documentVersionId",
  "docKey",
  "chunkId",
  "sectionPath",
];

function parseAuditVerdict(judge) {
  if (typeof judge?.verdict !== "string") return null;
  return normalizeCorrectnessVerdict(judge.verdict);
}

function normalizeSourceRefs(value) {
  if (!Array.isArray(value)) return [];
  const refs = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const normalized = {};
    for (const field of SOURCE_REF_FIELDS) {
      const text = typeof raw[field] === "string" ? raw[field].trim() : "";
      if (text) normalized[field] = text;
    }
    if (Object.keys(normalized).length > 0) refs.push(normalized);
  }
  return refs;
}

/**
 * 归一 requiredFacts：
 * - 只保留同时具备非空 factId / factText 的对象；
 * - factId 重复时保留第一条，避免同一事实被重复计数；
 * - sourceRefs 只保留已知字段的非空字符串，顺序保持输入顺序。
 */
export function normalizeAuditFacts(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const facts = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const factId = typeof raw.factId === "string" ? raw.factId.trim() : "";
    const factText =
      typeof raw.factText === "string" ? raw.factText.trim() : "";
    if (!factId || !factText || seen.has(factId)) continue;
    seen.add(factId);
    facts.push({
      factId,
      factText,
      sourceRefs: normalizeSourceRefs(raw.sourceRefs),
    });
  }
  return facts;
}

/** 只有登记了结构化 requiredFacts 的用例可做溯源审计。 */
export function selectAuditItems(items = []) {
  return (items ?? []).filter(
    (item) =>
      item &&
      typeof item.id === "string" &&
      item.id.length > 0 &&
      typeof item.query === "string" &&
      item.query.trim().length > 0 &&
      normalizeAuditFacts(item.requiredFacts).length > 0,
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
 * 审计一条用例时查过的文档集合：用例 golden 文档 + 必答事实 sourceRefs 里
 * 的 docKey（去重并保持顺序）。
 */
export function collectCheckedDocIds(item, facts) {
  const docIds = [];
  const seen = new Set();
  const add = (value) => {
    const docId = typeof value === "string" ? value.trim() : "";
    if (!docId || seen.has(docId)) return;
    seen.add(docId);
    docIds.push(docId);
  };
  if (Array.isArray(item?.expectedDocIds)) {
    for (const docId of item.expectedDocIds) add(docId);
  }
  for (const fact of facts ?? []) {
    for (const ref of fact?.sourceRefs ?? []) add(ref?.docKey);
  }
  return docIds;
}

function collectSourceChunkIds(facts) {
  const chunkIds = [];
  const seen = new Set();
  for (const fact of facts ?? []) {
    for (const ref of fact?.sourceRefs ?? []) {
      const chunkId =
        typeof ref?.chunkId === "string" ? ref.chunkId.trim() : "";
      if (!chunkId || seen.has(chunkId)) continue;
      seen.add(chunkId);
      chunkIds.push(chunkId);
    }
  }
  // 判官 DTO 最多 20 条 cited chunkId。
  return chunkIds.slice(0, 20);
}

function validFactIds(values, facts) {
  const allowed = new Set(facts.map((fact) => fact.factId));
  const ids = [];
  const seen = new Set();
  for (const value of stringList(values)) {
    if (allowed.has(value) && !seen.has(value)) {
      seen.add(value);
      ids.push(value);
    }
  }
  return ids;
}

function matchGapTextToFactIds(texts, facts) {
  const matched = [];
  for (const fact of facts) {
    if (
      texts.some(
        (text) =>
          text === fact.factText ||
          text.includes(fact.factText) ||
          (text.length >= 4 && fact.factText.includes(text)),
      )
    ) {
      matched.push(fact.factId);
    }
  }
  return matched;
}

/**
 * 判官结果 → 逐条事实与用例级分类。
 *
 * - complete / incomplete：事实全部 kb_grounded（防御性优先采用 gapFactIds）；
 * - reference_gap / incorrect：按 gapFactIds 标记缺口；判官没给有效 factId 时，
 *   依次尝试 gapFacts/unsupportedClaims 文本匹配，仍无法定位则整题事实记缺口；
 * - 无有效分层结论 / 判官失败：整题与事实都记 audit_error。
 */
export function classifyFactGrounding(judge, rawFacts = []) {
  const facts = normalizeAuditFacts(rawFacts);
  const verdict = parseAuditVerdict(judge);
  const reason = String(judge?.reason ?? "");

  if (!verdict) {
    const trimmed = reason.trim();
    const errorKind =
      typeof judge?.errorKind === "string" && judge.errorKind
        ? judge.errorKind
        : trimmed
          ? classifyJudgeError(trimmed)
          : "unknown";
    return {
      status: "audit_error",
      verdict:
        typeof judge?.verdict === "string" && judge.verdict
          ? judge.verdict
          : null,
      reason: trimmed || "no verdict",
      errorKind,
      gapFactIds: [],
      gapFacts: [],
      missingFactIds: [],
      facts: facts.map((fact) => ({
        ...fact,
        status: "audit_error",
      })),
    };
  }

  const missingFactIds = validFactIds(judge?.missingFactIds, facts);
  if (verdict === "complete" || verdict === "incomplete") {
    const gapIds = validFactIds(judge?.gapFactIds, facts);
    const gapSet = new Set(gapIds);
    const status = gapIds.length > 0 ? "kb_gap" : "kb_grounded";
    return {
      status,
      verdict,
      reason,
      gapFactIds: gapIds,
      gapFacts: facts
        .filter((fact) => gapSet.has(fact.factId))
        .map((fact) => fact.factText),
      missingFactIds,
      facts: facts.map((fact) => ({
        ...fact,
        status: gapSet.has(fact.factId) ? "kb_gap" : "kb_grounded",
      })),
    };
  }

  if (verdict === "reference_gap" || verdict === "incorrect") {
    let gapIds = validFactIds(judge?.gapFactIds, facts);
    if (gapIds.length === 0) {
      const gapTexts = [
        ...stringList(judge?.gapFacts),
        ...stringList(judge?.unsupportedClaims),
      ];
      gapIds = matchGapTextToFactIds(gapTexts, facts);
    }
    if (gapIds.length === 0) {
      gapIds = facts.map((fact) => fact.factId);
    }
    const gapSet = new Set(gapIds);
    return {
      status: "kb_gap",
      verdict,
      reason,
      gapFactIds: gapIds,
      gapFacts: facts
        .filter((fact) => gapSet.has(fact.factId))
        .map((fact) => fact.factText),
      missingFactIds,
      facts: facts.map((fact) => ({
        ...fact,
        status: gapSet.has(fact.factId) ? "kb_gap" : "kb_grounded",
      })),
    };
  }

  return {
    status: "audit_error",
    verdict,
    reason: reason.trim() || "unknown verdict",
    errorKind: "unknown_verdict",
    gapFactIds: [],
    gapFacts: [],
    missingFactIds,
    facts: facts.map((fact) => ({
      ...fact,
      status: "audit_error",
    })),
  };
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
    const facts = normalizeAuditFacts(item.requiredFacts);
    const checkedDocIds = collectCheckedDocIds(item, facts);
    const citedChunkIds = collectSourceChunkIds(facts);
    const payload = {
      question: item.query,
      // 审计只校验事实能否在 KB 中找到支持：用必答事实本身构造回答，
      // 避免 expectedAnswer 缺项/额外断言干扰 reference_gap 的判定。
      answer: facts.map((fact) => fact.factText).join("\n"),
      requiredFacts: facts.map((fact) => ({
        factId: fact.factId,
        factText: fact.factText,
        ...(fact.sourceRefs.length > 0
          ? { sourceRefs: fact.sourceRefs }
          : {}),
      })),
      ...(checkedDocIds.length > 0 ? { expectedDocIds: checkedDocIds } : {}),
      ...(citedChunkIds.length > 0 ? { citedChunkIds } : {}),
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
    const classified = classifyFactGrounding(raw, facts);
    const checkedDocs = checkedDocIds.map((docId) => {
      const chapters =
        typeof chaptersByDoc === "function"
          ? chapterLabels(chaptersByDoc(docId))
          : Array.isArray(chaptersByDoc?.[docId])
            ? chapterLabels(chaptersByDoc[docId])
            : [];
      const sourceSections = [
        ...new Set(
          facts.flatMap((fact) =>
            fact.sourceRefs
              .filter((ref) => ref.docKey === docId && ref.sectionPath)
              .map((ref) => ref.sectionPath),
          ),
        ),
      ];
      const mergedChapters = [
        ...new Set([...chapters, ...sourceSections]),
      ];
      return {
        docId,
        title: titles.get(docId) ?? null,
        ...(mergedChapters.length > 0 ? { chapters: mergedChapters } : {}),
      };
    });
    entries.push({
      id: item.id,
      caseId: item.id,
      question: item.query,
      expectedAnswer:
        typeof item.expectedAnswer === "string" && item.expectedAnswer.trim()
          ? item.expectedAnswer
          : null,
      expectedDocIds: [...checkedDocIds],
      judgeSpecVersion: raw?.judgeSpecVersion ?? AUDIT_JUDGE_SPEC_VERSION,
      judgePromptVersion: raw?.judgePromptVersion ?? null,
      ...classified,
      checkedDocs,
    });
  }
  return entries;
}

/** 从审计条目汇总缺口清单（每条缺口事实一行，含查过的文档/章节）。 */
export function collectGapItems(entries = []) {
  const gaps = [];
  for (const entry of entries ?? []) {
    for (const fact of entry?.facts ?? []) {
      if (fact?.status !== "kb_gap") continue;
      gaps.push({
        caseId: entry.caseId ?? entry.id,
        question: entry.question,
        factId: fact.factId,
        factText: fact.factText,
        ...(Array.isArray(fact.sourceRefs) && fact.sourceRefs.length > 0
          ? { sourceRefs: fact.sourceRefs }
          : {}),
        checkedDocs: Array.isArray(entry.checkedDocs)
          ? entry.checkedDocs
          : [],
      });
    }
  }
  return gaps;
}

export function summarizeAudit(entries = []) {
  const counts = { kb_grounded: 0, kb_gap: 0, audit_error: 0 };
  const factCounts = {
    kb_grounded: 0,
    kb_gap: 0,
    audit_error: 0,
  };
  for (const entry of entries) {
    if (entry.status in counts) counts[entry.status] += 1;
    else counts.audit_error += 1;
    for (const fact of entry.facts ?? []) {
      if (fact?.status in factCounts) factCounts[fact.status] += 1;
      else factCounts.audit_error += 1;
    }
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
    totalFacts:
      factCounts.kb_grounded + factCounts.kb_gap + factCounts.audit_error,
    groundedFacts: factCounts.kb_grounded,
    gapFacts: factCounts.kb_gap,
    auditErrorFacts: factCounts.audit_error,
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

function renderSourceRefs(refs) {
  return (refs ?? [])
    .map((ref) => {
      const parts = SOURCE_REF_FIELDS.map((field) =>
        ref?.[field] ? `${field}=${ref[field]}` : null,
      ).filter(Boolean);
      return parts.join(" / ");
    })
    .filter(Boolean)
    .join("；");
}

export function renderAuditMarkdown(result) {
  const lines = [];
  const summary = result.summary;
  const entries = result.entries ?? [];
  const gaps = Array.isArray(result.gaps)
    ? result.gaps
    : collectGapItems(entries);
  lines.push("# Golden 溯源审计（结构化 requiredFacts）");
  lines.push("");
  lines.push(`- 审计版本：\`${result.auditVersion}\``);
  lines.push(
    `- 数据集：\`${result.dataset?.name ?? "—"}\` v${result.dataset?.version ?? "—"}（离线：${result.dataset?.offline ? "是" : "否"}）`,
  );
  lines.push(
    `- 判官：\`${result.judgeSpecVersion}\` / 提示词 \`${result.judgePromptVersion ?? "—"}\``,
  );
  lines.push(
    `- 用例：共 ${summary.total} 条，kb_grounded ${summary.kbGrounded}，kb_gap ${summary.kbGap}，audit_error ${summary.auditError}`,
  );
  if (typeof summary.totalFacts === "number") {
    lines.push(
      `- 事实：共 ${summary.totalFacts} 条，kb_grounded ${summary.groundedFacts}，kb_gap ${summary.gapFacts}，audit_error ${summary.auditErrorFacts}`,
    );
  }
  lines.push("");
  if (gaps.length > 0) {
    lines.push("## KB 缺口清单");
    lines.push("");
    lines.push("> 不计回答错误、不进准确率分母；请内容 owner 核对后补知识库，并重新审计。");
    lines.push("");
    for (const gap of gaps) {
      lines.push(`### \`${gap.caseId}\` · \`${gap.factId}\``);
      if (gap.question) lines.push(`- 问题：${gap.question}`);
      lines.push(`- 缺口事实：${gap.factText || "—"}`);
      const refs = renderSourceRefs(gap.sourceRefs);
      if (refs) lines.push(`- 来源引用：${refs}`);
      lines.push(
        `- 查过的文档/章节：${renderCheckedDocs(gap.checkedDocs) || "—"}`,
      );
      lines.push("");
    }
  }
  const errors = entries.filter((entry) => entry.status === "audit_error");
  if (errors.length > 0) {
    lines.push("## 审计失败（非缺口，非回答错误）");
    lines.push("");
    for (const entry of errors) {
      lines.push(
        `- \`${entry.caseId ?? entry.id}\`（${entry.errorKind ?? "unknown"}）：${entry.reason || "—"}`,
      );
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export const DRAFT_PROPOSAL_VERSION = "v1";

/**
 * 把 expectedAnswer 切成确定性事实片段：
 * 按行、中英文句末标点（。；;！!？?）与英文句号+空白切分，去掉列表前缀并去重。
 */
export function splitExpectedAnswerFacts(answer) {
  if (typeof answer !== "string") return [];
  const text = answer.replace(/\r\n?/g, "\n");
  const facts = [];
  const seen = new Set();
  for (const rawLine of text.split("\n")) {
    const line = rawLine
      .replace(/^\s*(?:[-*•]+|\d+[.)、])\s+/, "")
      .trim();
    if (!line) continue;
    for (const rawPiece of line.split(
      /[。；;！!？?]+|(?<=[A-Za-z0-9)\]”"'])\.\s+/,
    )) {
      const piece = rawPiece
        .replace(/^[\s,，、:：-]+|[\s,，、:：.-]+$/g, "")
        .trim();
      if (!piece || seen.has(piece)) continue;
      seen.add(piece);
      facts.push(piece);
    }
  }
  return facts;
}

function factTokens(text) {
  const lowered = String(text ?? "").toLowerCase();
  const tokens = new Set();
  for (const match of lowered.matchAll(/[a-z0-9]+/g)) {
    if (match[0].length >= 2) tokens.add(match[0]);
  }
  for (const match of lowered.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = match[0];
    if (run.length === 1) tokens.add(run);
    else {
      for (let index = 0; index < run.length - 1; index += 1) {
        tokens.add(run.slice(index, index + 2));
      }
    }
  }
  return [...tokens];
}

function normalizeKbChunks(chunksByDoc = {}) {
  const chunks = [];
  for (const [docKey, list] of Object.entries(chunksByDoc ?? {})) {
    if (!Array.isArray(list)) continue;
    list.forEach((chunk, index) => {
      if (!chunk || typeof chunk !== "object" || Array.isArray(chunk)) return;
      const content = typeof chunk.content === "string" ? chunk.content : "";
      const heading =
        chunk.headingPath ??
        chunk.sectionPath ??
        chunk.section ??
        chunk.heading ??
        "";
      const headingText = typeof heading === "string" ? heading.trim() : "";
      const rawChunkId = chunk.id ?? chunk.chunkId ?? null;
      const chunkId =
        typeof rawChunkId === "string" && rawChunkId.trim()
          ? rawChunkId.trim()
          : null;
      const chunkIndex = Number.isInteger(chunk.chunkIndex)
        ? chunk.chunkIndex
        : index;
      chunks.push({
        docKey,
        chunkId,
        chunkIndex,
        sectionPath: headingText || null,
        searchable: `${headingText}\n${content}`.toLowerCase(),
      });
    });
  }
  return chunks;
}

function matchFactToChunks(factText, chunks, preferredDocs = []) {
  const tokens = factTokens(factText);
  if (tokens.length === 0) return [];
  const preferred = new Set(
    (preferredDocs ?? []).filter((doc) => typeof doc === "string" && doc),
  );
  const scored = [];
  for (const chunk of chunks) {
    let hits = 0;
    for (const token of tokens) {
      if (chunk.searchable.includes(token)) hits += 1;
    }
    if (hits === 0) continue;
    const coverage = hits / tokens.length;
    const priority =
      coverage + (preferred.has(chunk.docKey) ? 0.15 : 0);
    scored.push({ chunk, coverage, priority });
  }
  scored.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.chunk.docKey.localeCompare(b.chunk.docKey) ||
      a.chunk.chunkIndex - b.chunk.chunkIndex ||
      String(a.chunk.chunkId ?? "").localeCompare(
        String(b.chunk.chunkId ?? ""),
      ),
  );
  if (scored.length === 0 || scored[0].coverage < 0.25) return [];
  const bestCoverage = scored[0].coverage;
  const selected = [];
  const seen = new Set();
  for (const entry of scored) {
    if (selected.length >= 2) break;
    if (entry.coverage < 0.25 || entry.coverage < bestCoverage * 0.6) continue;
    const key = `${entry.chunk.docKey}\u0000${entry.chunk.chunkId ?? entry.chunk.chunkIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(entry);
  }
  return selected.map(({ chunk }) => ({
    docKey: chunk.docKey,
    ...(chunk.chunkId ? { chunkId: chunk.chunkId } : {}),
    ...(chunk.sectionPath ? { sectionPath: chunk.sectionPath } : {}),
  }));
}

/**
 * 由 expectedAnswer + 激活 KB chunks 生成候选 requiredFacts 草案（纯函数、不改入参）。
 * 草案不是最终用例：只在独立报告中输出，带 `draft: true`。
 */
export function generateRequiredFactDrafts({
  items = [],
  documents = [],
  chunksByDoc = {},
  dataset = null,
  generatedAt = new Date().toISOString(),
} = {}) {
  const titles = documentTitleMap(documents);
  const chunks = normalizeKbChunks(chunksByDoc);
  const knownDocKeys = [
    ...new Set([
      ...Object.keys(chunksByDoc ?? {}),
      ...(documents ?? [])
        .map((doc) => doc?.docId ?? doc?.id)
        .filter((key) => typeof key === "string" && key),
    ]),
  ];
  const drafts = [];
  for (const item of items ?? []) {
    if (!item || typeof item.id !== "string" || !item.id) continue;
    const expectedAnswer =
      typeof item.expectedAnswer === "string" ? item.expectedAnswer : "";
    const segments = splitExpectedAnswerFacts(expectedAnswer).slice(0, 50);
    if (segments.length === 0) continue;
    const expectedDocIds = Array.isArray(item.expectedDocIds)
      ? item.expectedDocIds
          .filter((docId) => typeof docId === "string" && docId.trim())
          .map((docId) => docId.trim())
      : [];
    const facts = segments.map((factText, index) => ({
      factId: `f-${index + 1}`,
      factText,
      sourceRefs: matchFactToChunks(factText, chunks, expectedDocIds),
    }));
    const unmatchedFactIds = facts
      .filter((fact) => fact.sourceRefs.length === 0)
      .map((fact) => fact.factId);
    const matchedDocKeys = facts.flatMap((fact) =>
      fact.sourceRefs.map((ref) => ref.docKey),
    );
    const checkedDocs = [
      ...new Set([
        ...(expectedDocIds.length > 0 ? expectedDocIds : knownDocKeys),
        ...matchedDocKeys,
      ]),
    ].map((docKey) => ({
      docKey,
      title: titles.get(docKey) ?? null,
    }));
    drafts.push({
      caseId: item.id,
      query: typeof item.query === "string" ? item.query : "",
      expectedAnswer: expectedAnswer.trim() ? expectedAnswer : null,
      draft: true,
      checkedDocs,
      requiredFacts: facts,
      ...(unmatchedFactIds.length > 0 ? { unmatchedFactIds } : {}),
    });
  }
  const totalFacts = drafts.reduce(
    (sum, draft) => sum + draft.requiredFacts.length,
    0,
  );
  const unmatchedFacts = drafts.reduce(
    (sum, draft) => sum + (draft.unmatchedFactIds?.length ?? 0),
    0,
  );
  return {
    proposalVersion: DRAFT_PROPOSAL_VERSION,
    draft: true,
    generatedAt,
    notice:
      "候选 requiredFacts 草案，仅供人工确认；未写入知识库、用例或数据集指纹。",
    dataset: dataset ?? null,
    summary: {
      totalCases: drafts.length,
      totalFacts,
      matchedFacts: totalFacts - unmatchedFacts,
      unmatchedFacts,
    },
    drafts,
  };
}

/**
 * 草案编排：只调用只读 `api.getChunksByDocId` 读取当前激活 KB chunk，
 * 不调用任何写接口，也不修改 items。
 */
export async function proposeRequiredFactsFromApi({
  items = [],
  documents = [],
  api,
  dataset = null,
  generatedAt = new Date().toISOString(),
  log: logger = () => {},
} = {}) {
  if (!api || typeof api.getChunksByDocId !== "function") {
    throw new Error("proposeRequiredFactsFromApi 需要提供只读 api.getChunksByDocId");
  }
  const docIds = [];
  const seen = new Set();
  const addDocId = (value) => {
    const docId = typeof value === "string" ? value.trim() : "";
    if (!docId || seen.has(docId)) return;
    seen.add(docId);
    docIds.push(docId);
  };
  for (const doc of documents ?? []) addDocId(doc?.docId ?? doc?.id);
  for (const item of items ?? []) {
    for (const docId of item?.expectedDocIds ?? []) addDocId(docId);
  }
  const chunksByDoc = {};
  for (const docId of docIds) {
    try {
      const chunks = await api.getChunksByDocId(docId);
      chunksByDoc[docId] = Array.isArray(chunks) ? chunks : [];
    } catch (error) {
      chunksByDoc[docId] = [];
      logger(
        `读取文档 ${docId} 激活 chunk 失败（草案缺少该文档来源）：${error?.message ?? error}`,
      );
    }
  }
  return generateRequiredFactDrafts({
    items,
    documents,
    chunksByDoc,
    dataset,
    generatedAt,
  });
}

export function renderDraftProposalMarkdown(result) {
  const lines = [];
  const drafts = result?.drafts ?? [];
  lines.push("# 候选 requiredFacts 草案（draft: true）");
  lines.push("");
  lines.push(
    "> 仅供人工确认；未写入知识库、用例或数据集指纹，也不判回答错误。",
  );
  lines.push("");
  lines.push(`- 草案版本：\`${result?.proposalVersion ?? "—"}\``);
  lines.push(`- 候选用例：共 ${result?.summary?.totalCases ?? drafts.length} 条`);
  lines.push(
    `- 候选事实：共 ${result?.summary?.totalFacts ?? 0} 条，已匹配来源 ${result?.summary?.matchedFacts ?? 0}，未匹配 ${result?.summary?.unmatchedFacts ?? 0}`,
  );
  lines.push("");
  for (const draft of drafts) {
    lines.push(`## \`${draft.caseId}\``);
    if (draft.query) lines.push(`- 问题：${draft.query}`);
    const docs = (draft.checkedDocs ?? [])
      .map((doc) =>
        doc.title ? `${doc.docKey}（${doc.title}）` : doc.docKey,
      )
      .join("；");
    if (docs) lines.push(`- 查过的文档：${docs}`);
    for (const fact of draft.requiredFacts ?? []) {
      const refs = renderSourceRefs(fact.sourceRefs) || "未匹配到 KB 来源";
      lines.push(`- \`${fact.factId}\` ${fact.factText}（来源：${refs}）`);
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export function writeDraftProposal(outDir, result) {
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, "required-facts-drafts.json");
  const mdPath = path.join(outDir, "summary.md");
  fs.writeFileSync(jsonPath, `${JSON.stringify(result, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.writeFileSync(mdPath, renderDraftProposalMarkdown(result), {
    mode: 0o600,
  });
  return { jsonPath, mdPath };
}

export function parseAuditArgs(argv = []) {
  const args = parseDatasetArgs(argv);
  let out = null;
  let proposeRequiredFacts = false;
  let proposeOut = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index] ?? "");
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    if (flag === "--propose-required-facts") {
      if (eq >= 0) {
        const value = arg.slice(eq + 1).trim().toLowerCase();
        proposeRequiredFacts = value !== "false" && value !== "0";
      } else {
        proposeRequiredFacts = true;
      }
      continue;
    }
    if (flag !== "--out" && flag !== "--propose-out") continue;
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[index + 1];
    if (value === undefined || String(value).trim() === "") {
      throw new Error(`${flag} 需要一个值`);
    }
    if (flag === "--out") out = String(value);
    else proposeOut = String(value);
    if (eq < 0) index += 1;
  }
  return { ...args, out, proposeRequiredFacts, proposeOut };
}

export async function main(env = process.env, argv = process.argv.slice(2)) {
  const args = parseAuditArgs(argv);
  const nextEnv = applyDatasetArgsToEnv(env, args);
  const config = loadConfig(nextEnv);
  const admin = createAdminApi(config, {
    logger: { log, warn: log, error: log },
  });
  const dataset = await loadDataset({ api: admin, env: nextEnv });
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T]/g, "")
    .slice(0, 14);
  const datasetMeta = {
    name: dataset.provenance?.datasetName ?? nextEnv.EVAL_GOLDEN_DATASET ?? null,
    version: dataset.provenance?.version ?? null,
    versionId: dataset.provenance?.versionId ?? null,
    contentHash: dataset.provenance?.contentHash ?? null,
    offline: Boolean(dataset.offline),
  };
  let documents = [];
  try {
    documents = await admin.listDocuments();
  } catch (error) {
    log(`文档列表读取失败（缺口清单只保留 docId）：${error?.message ?? error}`);
  }

  if (args.proposeRequiredFacts) {
    const proposed = await proposeRequiredFactsFromApi({
      items: dataset.items ?? [],
      documents,
      api: admin,
      dataset: datasetMeta,
      generatedAt: new Date().toISOString(),
      log,
    });
    const draftOutDir = args.proposeOut
      ? path.resolve(args.proposeOut)
      : path.join(E2E_DIR, "reports", `required-facts-drafts-${stamp}`);
    writeDraftProposal(draftOutDir, proposed);
    log(
      `候选 requiredFacts 草案已写入 ${draftOutDir}/summary.md（draft: true，未写入用例/知识库/数据集指纹）`,
    );
    return { out: draftOutDir, result: proposed };
  }

  // 只对缺口用例补齐章节信息，避免对全量文档拉 chunk。
  const entries = await auditGoldenItems({
    items: dataset.items,
    documents,
    judge: (payload) => admin.judgeFaithfulness(payload),
  });
  const gapsBeforeChapters = collectGapItems(entries);
  const docIds = [
    ...new Set(
      gapsBeforeChapters.flatMap((gap) =>
        (gap.checkedDocs ?? []).map((doc) => doc.docId),
      ),
    ),
  ];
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
        if (!Array.isArray(chapters) || chapters.length === 0) return doc;
        return {
          ...doc,
          chapters: [...new Set([...(doc.chapters ?? []), ...chapters])],
        };
      }),
    };
  });
  const gaps = collectGapItems(withChapters);

  const firstJudge =
    entries.find((entry) => entry.judgePromptVersion)?.judgePromptVersion ??
    null;
  const result = {
    auditVersion: AUDIT_VERSION,
    generatedAt: new Date().toISOString(),
    judgeSpecVersion: AUDIT_JUDGE_SPEC_VERSION,
    judgePromptVersion: firstJudge,
    dataset: datasetMeta,
    summary: summarizeAudit(withChapters),
    gaps,
    entries: withChapters,
  };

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
