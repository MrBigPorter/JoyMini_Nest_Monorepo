#!/usr/bin/env node
/**
 * 离线 golden 溯源审计 v3（metric spec 8 / 事实契约 v2）。
 *
 *   node tools/eval/e2e/audit-golden-grounding.mjs [--dataset NAME] [--version-id ID] [--offline]
 *   node tools/eval/e2e/audit-golden-grounding.mjs --propose-required-facts [--propose-out DIR]
 *
 * 默认以用例结构化 `requiredFacts` 为审计对象：
 *   1. 确定性前置检查（不发 LLM）：从管理端只读接口读取当前激活文档版本与
 *      分块，复刻发布闸门规则检查等级、must_have、精确来源、分块/章节与
 *      expectedDocIds；确定性错误写入 `deterministicErrors[]`，报告仍完整落盘，
 *      但进程退出码非 0；
 *   2. 语义检查：把每条事实与来源引用交给管理端判官（required_facts_v2 用
 *      v9 / correctness-v5；legacy_v1 用 v8 / correctness-v4）；判官返回
 *      reference_gap / incorrect → 逐 factId 标记 `kb_gap`，其余成功结论 →
 *      `kb_grounded`，判官失败 → `audit_error`；可选/相邻事实标 must_have、
 *      must_have 无 KB 支持、supporting 无 KB 支持输出 `scopeWarnings[]`；
 *   3. 输出缺口清单与审查结果：caseId、factId、factText、查过的文档/章节。
 *
 * `--propose-required-facts` 为草案模式：从 `expectedAnswer` + 当前激活 KB
 * 生成候选 `requiredFacts` 草案（`draft: true`，含建议 essentiality 与可解析
 * 精确来源；未解析项留空并显式标注），写入独立目录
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
import {
  REQUIRED_FACTS_LEGACY_CONTRACT_VERSION,
  REQUIRED_FACTS_V2_CONTRACT_VERSION,
  datasetContractVersionOfCases,
  isRequiredFactsV2,
  judgePromptVersionForSpec,
} from "./run-context.mjs";

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const log = (message) => process.stderr.write(`[audit] ${message}\n`);

export const AUDIT_VERSION = "v3";
export const AUDIT_JUDGE_SPEC_VERSION = "v9";
export const AUDIT_LEGACY_JUDGE_SPEC_VERSION = "v8";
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
 * - sourceRefs 只保留已知字段的非空字符串，顺序保持输入顺序；
 * - essentiality 仅保留合法值 must_have / supporting，缺失/非法时不推断默认值。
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
    const rawEssentiality =
      typeof raw.essentiality === "string" ? raw.essentiality.trim() : "";
    const essentiality =
      rawEssentiality === "must_have" || rawEssentiality === "supporting"
        ? rawEssentiality
        : undefined;
    facts.push({
      factId,
      factText,
      ...(essentiality ? { essentiality } : {}),
      sourceRefs: normalizeSourceRefs(raw.sourceRefs),
    });
  }
  return facts;
}

const EXACT_SOURCE_FIELDS = [
  "documentVersionId",
  "docKey",
  "chunkId",
  "sectionPath",
];
const EXACT_PRESENCE_FIELDS = [
  "documentVersionId",
  "chunkId",
  "sectionPath",
];

const isPlainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const trimmed = (value) => (typeof value === "string" ? value.trim() : "");

const normalizeSectionPath = (value) =>
  String(value ?? "").trim().replace(/\s+/g, " ");

/**
 * 明显可选/相邻事实的文本标记（只用于人工复核告警与草案建议，不自动改写用例）。
 */
const OPTIONAL_SCOPE_PATTERNS = [
  { marker: "可选", regex: /可选|选择性|非必需|not\s+required|optional/i },
  { marker: "另外/此外", regex: /另外|此外|顺便|顺带|额外|附加|also\b|as\s+well|additional|extra/i },
  { marker: "也可以", regex: /也可以|也可|还可以|or\s+you\s+can|may\s+also/i },
  { marker: "举例", regex: /例如|比如|for\s+example|e\.g\.|such\s+as/i },
  { marker: "适用条件", regex: /if\s+applicable|如适用|视情况|nice\s+to\s+have/i },
];

export function optionalScopeMarker(text) {
  const value = String(text ?? "");
  for (const { marker, regex } of OPTIONAL_SCOPE_PATTERNS) {
    if (regex.test(value)) return marker;
  }
  return null;
}

/** 建议 essentiality：明显可选/相邻 → supporting，其余 → must_have。 */
export function suggestFactEssentiality(factText) {
  return optionalScopeMarker(factText) ? "supporting" : "must_have";
}

function buildKbIndex(documents = [], versionsByDoc = {}, chunksByDoc = {}) {
  const activeDocs = (Array.isArray(documents) ? documents : []).filter(
    (doc) =>
      isPlainObject(doc) &&
      typeof doc.id === "string" &&
      doc.id.trim() &&
      typeof doc.docId === "string" &&
      doc.docId.trim() &&
      doc.deletedAt == null &&
      doc.isActive !== false,
  );
  const docsByDocKey = new Map();
  const docIdByKey = new Map();
  for (const doc of activeDocs) {
    const key = doc.docId.trim();
    const list = docsByDocKey.get(key) ?? [];
    list.push(doc);
    docsByDocKey.set(key, list);
    if (!docIdByKey.has(key)) docIdByKey.set(key, doc.id);
  }
  const versionsById = new Map();
  for (const [docKey, rows] of Object.entries(versionsByDoc ?? {})) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!isPlainObject(row)) continue;
      const id = trimmed(row.id);
      if (!id) continue;
      const documentId =
        trimmed(row.documentId) || docIdByKey.get(docKey) || null;
      versionsById.set(id, {
        id,
        documentId,
        version: Number.isInteger(row.version) ? row.version : null,
      });
    }
  }
  const chunkById = new Map();
  for (const [docKey, rows] of Object.entries(chunksByDoc ?? {})) {
    if (!Array.isArray(rows)) continue;
    rows.forEach((row, index) => {
      if (!isPlainObject(row)) return;
      const id = trimmed(row.id) || trimmed(row.chunkId);
      if (!id) return;
      const ownerDocId =
        trimmed(row.documentId) || docIdByKey.get(docKey) || null;
      const heading = trimmed(row.headingPath);
      chunkById.set(id, {
        chunkId: id,
        ownerDocId,
        ownerDocKey: docKey,
        index,
        chunkIndex: Number.isInteger(row.chunkIndex) ? row.chunkIndex : index,
        documentVersion: Number.isInteger(row.documentVersion)
          ? row.documentVersion
          : null,
        headingPath: heading || "",
      });
    });
  }
  return { activeDocs, docsByDocKey, versionsById, chunkById };
}

/**
 * 确定性前置检查（不发 LLM）：复刻发布闸门的契约 v2 结构校验与激活知识库
 * 来源解析规则，返回字段级错误清单。
 *
 * 错误对象：{ caseId, factId?, factText?, question?, field, path, code, reason }
 * 顺序固定（用例 → 事实 → 引用 → 解析），同输入重复运行结果一致。
 */
export function collectDeterministicAuditErrors({
  items = [],
  documents = [],
  versionsByDoc = {},
  chunksByDoc = {},
} = {}) {
  const errors = [];
  const { docsByDocKey, versionsById, chunkById } = buildKbIndex(
    documents,
    versionsByDoc,
    chunksByDoc,
  );

  for (const item of selectAuditItems(items)) {
    const caseId = item.id;
    const question = typeof item.query === "string" ? item.query : null;
    const push = (fields) => {
      errors.push({
        caseId,
        question,
        ...fields,
      });
    };
    const expectedDocIds = Array.isArray(item.expectedDocIds)
      ? item.expectedDocIds
          .map((value) => trimmed(value))
          .filter(Boolean)
      : [];
    const expectedSet = new Set(expectedDocIds);
    if (expectedDocIds.length === 0) {
      push({
        field: "expectedDocIds",
        path: "expectedDocIds",
        code: "required",
        reason: "契约 v2 知识用例必须登记非空的 expectedDocIds",
      });
    }

    const rawFacts = Array.isArray(item.requiredFacts)
      ? item.requiredFacts
      : [];
    let mustHaveCount = 0;
    const pending = [];
    rawFacts.forEach((fact, factIndex) => {
      const factPath = `requiredFacts[${factIndex}]`;
      if (!isPlainObject(fact)) {
        push({
          field: factPath,
          path: factPath,
          code: "type",
          reason: "必须是对象",
        });
        return;
      }
      const factId = trimmed(fact.factId);
      const factText = trimmed(fact.factText);
      const base = {
        ...(factId ? { factId } : {}),
        ...(factText ? { factText } : {}),
      };
      if (!factId) {
        push({
          ...base,
          field: `${factPath}.factId`,
          path: `${factPath}.factId`,
          code: "required",
          reason: "factId 必填",
        });
      }
      if (!factText) {
        push({
          ...base,
          field: `${factPath}.factText`,
          path: `${factPath}.factText`,
          code: "required",
          reason: "factText 必填",
        });
      }

      const rawEssentiality = fact.essentiality;
      let essentiality = null;
      if (rawEssentiality === undefined || rawEssentiality === null || rawEssentiality === "") {
        push({
          ...base,
          field: `${factPath}.essentiality`,
          path: `${factPath}.essentiality`,
          code: "required",
          reason: "essentiality 必填（must_have 或 supporting）",
        });
      } else if (rawEssentiality !== "must_have" && rawEssentiality !== "supporting") {
        push({
          ...base,
          field: `${factPath}.essentiality`,
          path: `${factPath}.essentiality`,
          code: "enum",
          reason: "essentiality 只能是 must_have 或 supporting",
        });
      } else {
        essentiality = rawEssentiality;
        if (essentiality === "must_have") mustHaveCount += 1;
      }

      const refs = fact.sourceRefs;
      if (!Array.isArray(refs) || refs.length === 0) {
        push({
          ...base,
          field: `${factPath}.sourceRefs`,
          path: `${factPath}.sourceRefs`,
          code: "required",
          reason: "sourceRefs 至少包含一条来源引用",
        });
        if (essentiality === "must_have") {
          push({
            ...base,
            field: `${factPath}.sourceRefs`,
            path: `${factPath}.sourceRefs`,
            code: "exact_source_required",
            reason:
              "must_have 事实至少需要一条同时包含 documentVersionId/docKey/chunkId/sectionPath 的精确来源",
          });
        }
        return;
      }

      let hasExactRef = false;
      const docKeys = [];
      refs.forEach((rawRef, refIndex) => {
        const refPath = `${factPath}.sourceRefs[${refIndex}]`;
        if (!isPlainObject(rawRef)) {
          push({
            ...base,
            field: refPath,
            path: refPath,
            code: "type",
            reason: "来源引用必须是对象",
          });
          return;
        }
        const docKey = trimmed(rawRef.docKey);
        const documentVersionId = trimmed(rawRef.documentVersionId);
        const chunkId = trimmed(rawRef.chunkId);
        const sectionPath = trimmed(rawRef.sectionPath);
        const values = {
          documentVersionId,
          docKey,
          chunkId,
          sectionPath,
        };
        const hasAnyValue = SOURCE_REF_FIELDS.some(
          (field) => values[field].length > 0,
        );
        if (!hasAnyValue) {
          push({
            ...base,
            field: refPath,
            path: refPath,
            code: "required",
            reason:
              "来源引用至少填写 documentVersionId/docKey/chunkId/sectionPath 之一",
          });
          return;
        }
        if (docKey) docKeys.push(docKey);
        if (essentiality !== "must_have" && essentiality !== "supporting") {
          return;
        }
        const hasAnyExact = EXACT_PRESENCE_FIELDS.some(
          (field) => values[field].length > 0,
        );
        if (essentiality === "supporting" && !hasAnyExact) return;
        if (!hasAnyExact) return;
        const allExact = EXACT_SOURCE_FIELDS.every(
          (field) => values[field].length > 0,
        );
        if (!allExact) {
          push({
            ...base,
            field: refPath,
            path: refPath,
            code: "exact_source_incomplete",
            reason:
              "精确来源必须同时填写 documentVersionId、docKey、chunkId 与 sectionPath",
          });
          return;
        }
        if (essentiality === "must_have") hasExactRef = true;
        if (
          essentiality === "supporting" &&
          expectedDocIds.length > 0 &&
          !expectedSet.has(docKey)
        ) {
          push({
            ...base,
            field: `${refPath}.docKey`,
            path: `${refPath}.docKey`,
            code: "doc_not_in_expected_doc_ids",
            reason: `来源文档 ${docKey} 不在用例 expectedDocIds 中`,
          });
          return;
        }
        pending.push({
          caseId,
          question,
          ...base,
          refPath,
          expectedDocIds,
          essentiality,
          docKey,
          documentVersionId,
          chunkId,
          sectionPath,
        });
      });

      if (essentiality === "must_have") {
        if (docKeys.length === 0) {
          push({
            ...base,
            field: `${factPath}.sourceRefs.docKey`,
            path: `${factPath}.sourceRefs[0].docKey`,
            code: "required",
            reason: "must_have 事实来源必须包含 docKey",
          });
        } else if (expectedDocIds.length > 0) {
          for (const docKey of new Set(docKeys)) {
            if (!expectedSet.has(docKey)) {
              push({
                ...base,
                field: `${factPath}.sourceRefs.docKey`,
                path: `${factPath}.sourceRefs`,
                code: "doc_not_in_expected_doc_ids",
                reason: `来源文档 ${docKey} 不在用例 expectedDocIds 中`,
              });
            }
          }
        }
        if (!hasExactRef) {
          push({
            ...base,
            field: `${factPath}.sourceRefs`,
            path: `${factPath}.sourceRefs`,
            code: "exact_source_required",
            reason:
              "must_have 事实至少需要一条同时包含 documentVersionId/docKey/chunkId/sectionPath 的精确来源",
          });
        }
      }
    });

    if (mustHaveCount === 0) {
      push({
        field: "requiredFacts",
        path: "requiredFacts",
        code: "must_have_required",
        reason: "至少需要一条 essentiality=must_have 的事实",
      });
    }

    for (const entry of pending) {
      const pushRef = (suffix, code, reason) =>
        push({
          ...(entry.factId ? { factId: entry.factId } : {}),
          ...(entry.factText ? { factText: entry.factText } : {}),
          field: `${entry.refPath}.${suffix}`,
          path: `${entry.refPath}.${suffix}`,
          code,
          reason,
        });
      const candidates = docsByDocKey.get(entry.docKey) ?? [];
      const version = versionsById.get(entry.documentVersionId);
      const chunk = chunkById.get(entry.chunkId);
      let doc = null;
      if (candidates.length === 1) {
        doc = candidates[0];
      } else if (candidates.length > 1) {
        doc =
          candidates.find(
            (candidate) =>
              candidate.id === version?.documentId ||
              candidate.id === chunk?.ownerDocId,
          ) ?? candidates[0];
      }
      if (!doc) {
        pushRef(
          "docKey",
          "doc_not_found",
          `文档 ${entry.docKey} 不存在、未启用或已删除`,
        );
        continue;
      }
      if (!version) {
        pushRef(
          "documentVersionId",
          "document_version_not_found",
          `文档版本 ${entry.documentVersionId} 不存在`,
        );
      } else if (version.documentId !== doc.id) {
        pushRef(
          "documentVersionId",
          "document_version_mismatch",
          `文档版本 ${entry.documentVersionId} 不属于文档 ${entry.docKey}`,
        );
      } else if (version.version !== doc.activeVersion) {
        pushRef(
          "documentVersionId",
          "stale_document_version",
          `文档版本 ${entry.documentVersionId}（v${version.version}）不是文档 ${entry.docKey} 的激活版本 v${doc.activeVersion}`,
        );
      }

      if (!chunk) {
        pushRef("chunkId", "chunk_not_found", `分块 ${entry.chunkId} 不存在`);
      } else if (chunk.ownerDocId !== doc.id) {
        pushRef(
          "chunkId",
          "chunk_document_mismatch",
          `分块 ${entry.chunkId} 不属于文档 ${entry.docKey}`,
        );
      } else if (chunk.documentVersion !== doc.activeVersion) {
        pushRef(
          "chunkId",
          "chunk_version_mismatch",
          `分块 ${entry.chunkId} 属于文档版本 v${chunk.documentVersion ?? "?"}，不是激活版本 v${doc.activeVersion}`,
        );
      } else if (!chunk.headingPath) {
        pushRef(
          "chunkId",
          "chunk_heading_missing",
          `分块 ${entry.chunkId} 缺少 headingPath，不能作为精确来源`,
        );
      } else if (
        normalizeSectionPath(chunk.headingPath) !==
        normalizeSectionPath(entry.sectionPath)
      ) {
        pushRef(
          "sectionPath",
          "section_path_mismatch",
          `章节路径不匹配：来源为「${entry.sectionPath}」，分块标题路径为「${chunk.headingPath}」`,
        );
      }
    }
  }
  return errors;
}

/** 存在确定性错误时退出码非 0（报告仍完整落盘）。 */
export function auditExitCode(result) {
  return Array.isArray(result?.deterministicErrors) &&
    result.deterministicErrors.length > 0
    ? 1
    : 0;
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
        verdict: "audit_error",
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
      facts: facts.map((fact) => {
        const status = gapSet.has(fact.factId) ? "kb_gap" : "kb_grounded";
        return { ...fact, status, verdict: status };
      }),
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
      facts: facts.map((fact) => {
        const status = gapSet.has(fact.factId) ? "kb_gap" : "kb_grounded";
        return { ...fact, status, verdict: status };
      }),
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
 * 语义复核告警与用例级状态修正（契约 v2）：
 * - must_have 无 KB 支持 → scopeWarning must_have_unsupported；
 * - supporting 无 KB 支持 → scopeWarning supporting_unsupported，且不把用例降为 kb_gap；
 * - 明显可选/相邻事实标为 must_have → scopeWarning optional_marked_must_have，供人工复核。
 * 不改写事实/用例内容，只产出告警与展示状态。
 */
export function applyScopeAnalysis(classified, facts = [], caseId = null) {
  const warnings = [];
  const normalized = normalizeAuditFacts(facts);
  const factStatusById = new Map(
    (classified?.facts ?? []).map((fact) => [fact.factId, fact.status]),
  );
  const supportsRules = normalized.some((fact) => fact.essentiality);
  if (!supportsRules || classified?.status === "audit_error") {
    return { status: classified.status, scopeWarnings: warnings };
  }
  const mustHaveUnsupported = [];
  const supportingUnsupported = [];
  for (const fact of normalized) {
    const status = factStatusById.get(fact.factId) ?? classified.status;
    if (status !== "kb_gap") continue;
    if (fact.essentiality === "supporting") supportingUnsupported.push(fact);
    else if (fact.essentiality === "must_have") mustHaveUnsupported.push(fact);
  }
  for (const fact of mustHaveUnsupported) {
    warnings.push({
      caseId,
      factId: fact.factId,
      factText: fact.factText,
      essentiality: "must_have",
      code: "must_have_unsupported",
      reason:
        "must_have 事实在当前激活知识库中缺少支持：请内容 owner 补 KB，或人工确认后降为 supporting",
    });
  }
  for (const fact of supportingUnsupported) {
    warnings.push({
      caseId,
      factId: fact.factId,
      factText: fact.factText,
      essentiality: "supporting",
      code: "supporting_unsupported",
      reason:
        "supporting 事实在当前激活知识库中缺少支持（不影响用例 kb_gap 判定，供人工复核）",
    });
  }
  for (const fact of normalized) {
    if (fact.essentiality !== "must_have") continue;
    const marker = optionalScopeMarker(fact.factText);
    if (!marker) continue;
    if (warnings.some((warning) => warning.factId === fact.factId && warning.code === "optional_marked_must_have")) {
      continue;
    }
    warnings.push({
      caseId,
      factId: fact.factId,
      factText: fact.factText,
      essentiality: "must_have",
      code: "optional_marked_must_have",
      reason: `must_have 事实文本含可选/相邻表述（命中「${marker}」），请人工确认是否降为 supporting`,
    });
  }
  const primaryGaps = normalized.filter((fact) => {
    if (fact.essentiality === "supporting") return false;
    return factStatusById.get(fact.factId) === "kb_gap";
  });
  const status =
    classified.status === "kb_gap" &&
    primaryGaps.length === 0 &&
    supportingUnsupported.length > 0
      ? "kb_grounded"
      : classified.status;
  return { status, scopeWarnings: warnings };
}

function buildAuditJudgeFacts(facts, specVersion) {
  if (specVersion === "v9") {
    // 审计目标是逐条核验事实是否有 KB 出处：v9 只看 must_have 的 KB 支持，
    // 因此审计请求把所有待核事实按 must_have 送入判官，再按原 essentiality
    // 归类告警与缺口；用例本身与报告中的 essentiality 保持不变。
    return facts.map((fact) => ({
      factId: fact.factId,
      factText: fact.factText,
      essentiality: "must_have",
      ...(fact.sourceRefs.length > 0 ? { sourceRefs: fact.sourceRefs } : {}),
    }));
  }
  return facts.map((fact) => ({
    factId: fact.factId,
    factText: fact.factText,
    ...(fact.sourceRefs.length > 0 ? { sourceRefs: fact.sourceRefs } : {}),
  }));
}

/**
 * 逐条审计（纯编排，不改动入参）。
 *
 * 先执行确定性前置检查，再调用注入的判官做语义检查；`chaptersByDoc`
 * 可选，补充每个文档查过的章节/chunk 标签；`versionsByDoc` / `chunksByDoc`
 * 供确定性来源解析使用。任何一条判官抛错只记 audit_error，不中断整批。
 */
export async function auditGoldenItems({
  items = [],
  judge,
  documents = [],
  chaptersByDoc = null,
  versionsByDoc = {},
  chunksByDoc = {},
  judgeSpecVersion = null,
} = {}) {
  if (typeof judge !== "function") {
    throw new Error("auditGoldenItems 需要注入 judge 函数");
  }
  const titles = documentTitleMap(documents);
  const selected = selectAuditItems(items);
  const deterministicErrors = collectDeterministicAuditErrors({
    items: selected,
    documents,
    versionsByDoc,
    chunksByDoc,
  });
  const deterministicErrorsByCase = new Map();
  for (const error of deterministicErrors) {
    const list = deterministicErrorsByCase.get(error.caseId) ?? [];
    list.push(error);
    deterministicErrorsByCase.set(error.caseId, list);
  }
  const entries = [];
  for (const item of selected) {
    const facts = normalizeAuditFacts(item.requiredFacts);
    const contractVersion = isRequiredFactsV2(item.requiredFacts)
      ? REQUIRED_FACTS_V2_CONTRACT_VERSION
      : REQUIRED_FACTS_LEGACY_CONTRACT_VERSION;
    const specVersion =
      judgeSpecVersion ??
      (contractVersion === REQUIRED_FACTS_V2_CONTRACT_VERSION
        ? AUDIT_JUDGE_SPEC_VERSION
        : AUDIT_LEGACY_JUDGE_SPEC_VERSION);
    const checkedDocIds = collectCheckedDocIds(item, facts);
    const citedChunkIds = collectSourceChunkIds(facts);
    const payload = {
      question: item.query,
      // 审计只校验事实能否在 KB 中找到支持：用必答事实本身构造回答，
      // 避免 expectedAnswer 缺项/额外断言干扰 reference_gap 的判定。
      answer: facts.map((fact) => fact.factText).join("\n"),
      requiredFacts: buildAuditJudgeFacts(facts, specVersion),
      ...(checkedDocIds.length > 0 ? { expectedDocIds: checkedDocIds } : {}),
      ...(citedChunkIds.length > 0 ? { citedChunkIds } : {}),
      judgeSpecVersion: specVersion,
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
    const scoped = applyScopeAnalysis(classified, facts, item.id);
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
      contractVersion,
      judgeSpecVersion: raw?.judgeSpecVersion ?? specVersion,
      judgePromptVersion:
        typeof raw?.judgePromptVersion === "string" && raw.judgePromptVersion
          ? raw.judgePromptVersion
          : judgePromptVersionForSpec(specVersion),
      ...classified,
      status: scoped.status,
      facts: classified.facts,
      scopeWarnings: scoped.scopeWarnings,
      deterministicErrors: deterministicErrorsByCase.get(item.id) ?? [],
      checkedDocs,
    });
  }
  return entries;
}

/**
 * 从审计条目汇总缺口清单（每条缺口事实一行，含查过的文档/章节）。
 * 仅用例级 kb_gap 进入清单；supporting 单独无支持只进 scopeWarnings。
 */
export function collectGapItems(entries = []) {
  const gaps = [];
  for (const entry of entries ?? []) {
    if (entry?.status !== "kb_gap") continue;
    for (const fact of entry?.facts ?? []) {
      if (fact?.status !== "kb_gap") continue;
      if (fact.essentiality === "supporting") continue;
      gaps.push({
        caseId: entry.caseId ?? entry.id,
        question: entry.question,
        factId: fact.factId,
        factText: fact.factText,
        ...(fact.essentiality ? { essentiality: fact.essentiality } : {}),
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

/** 汇总所有条目的语义复核告警（保持条目顺序与事实顺序）。 */
export function collectScopeWarnings(entries = []) {
  return (entries ?? []).flatMap((entry) =>
    Array.isArray(entry?.scopeWarnings)
      ? entry.scopeWarnings.map((warning) => ({
          ...warning,
          ...(warning.question ? {} : { question: entry.question }),
        }))
      : [],
  );
}

/** 汇总所有条目的确定性错误（保持用例/事实顺序）。 */
export function collectDeterministicAuditErrorList(entries = []) {
  return (entries ?? []).flatMap((entry) =>
    Array.isArray(entry?.deterministicErrors) ? entry.deterministicErrors : [],
  );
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
  const gaps = Array.isArray(result.gapList)
    ? result.gapList
    : Array.isArray(result.gaps)
      ? result.gaps
      : collectGapItems(entries);
  const deterministicErrors = Array.isArray(result.deterministicErrors)
    ? result.deterministicErrors
    : collectDeterministicAuditErrorList(entries);
  const scopeWarnings = Array.isArray(result.scopeWarnings)
    ? result.scopeWarnings
    : collectScopeWarnings(entries);
  const checkedDocsByCase = new Map(
    entries.map((entry) => [entry.caseId ?? entry.id, entry.checkedDocs ?? []]),
  );
  lines.push("# Golden 溯源审计（结构化 requiredFacts）");
  lines.push("");
  lines.push(`- 审计版本：\`${result.auditVersion}\``);
  lines.push(
    `- 数据集：\`${result.dataset?.name ?? "—"}\` v${result.dataset?.version ?? "—"}（离线：${result.dataset?.offline ? "是" : "否"}）`,
  );
  if (result.datasetContractVersion) {
    lines.push(`- 事实契约：\`${result.datasetContractVersion}\``);
  }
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
  lines.push(
    `- 确定性错误：${deterministicErrors.length} 条；语义复核告警：${scopeWarnings.length} 条`,
  );
  lines.push("");
  if (deterministicErrors.length > 0) {
    lines.push("## 确定性错误（硬拦截）");
    lines.push("");
    lines.push("> 发布前必须修正；存在确定性错误时审计退出码非 0。");
    lines.push("");
    for (const error of deterministicErrors) {
      const factLabel = error.factId ? ` · \`${error.factId}\`` : "";
      lines.push(
        `- \`${error.caseId}\`${factLabel}（\`${error.code}\`）：${error.field ?? error.path ?? "—"} — ${error.reason || "—"}`,
      );
      if (error.question) lines.push(`  - 问题：${error.question}`);
      if (error.factText) lines.push(`  - 事实：${error.factText}`);
      const docs = renderCheckedDocs(checkedDocsByCase.get(error.caseId));
      if (docs) lines.push(`  - 查过的文档/章节：${docs}`);
    }
    lines.push("");
  }
  if (scopeWarnings.length > 0) {
    lines.push("## 语义复核告警（scopeWarnings）");
    lines.push("");
    lines.push("> 仅供人工复核，不自动改写用例；确认后再通过管理端编辑并发布新版本。");
    lines.push("");
    for (const warning of scopeWarnings) {
      const factLabel = warning.factId ? ` · \`${warning.factId}\`` : "";
      const essentiality = warning.essentiality
        ? `（\`${warning.essentiality}\`）`
        : "";
      lines.push(
        `- \`${warning.caseId}\`${factLabel}（\`${warning.code}\`）${essentiality}${warning.factText ?? ""}：${warning.reason || "—"}`,
      );
      if (warning.question) lines.push(`  - 问题：${warning.question}`);
    }
    lines.push("");
  }
  if (gaps.length > 0) {
    lines.push("## KB 缺口清单");
    lines.push("");
    lines.push("> 不计回答错误、不进准确率分母；请内容 owner 核对后补知识库，并重新审计。");
    lines.push("");
    for (const gap of gaps) {
      lines.push(`### \`${gap.caseId}\` · \`${gap.factId}\``);
      if (gap.question) lines.push(`- 问题：${gap.question}`);
      lines.push(`- 缺口事实：${gap.factText || "—"}`);
      if (gap.essentiality) lines.push(`- 等级：${gap.essentiality}`);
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

export const DRAFT_PROPOSAL_VERSION = "v2";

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
        documentVersion: Number.isInteger(chunk.documentVersion)
          ? chunk.documentVersion
          : null,
        sectionPath: headingText || null,
        searchable: `${headingText}\n${content}`.toLowerCase(),
      });
    });
  }
  return chunks;
}

/** 文档激活版本 → 对应 knowledgeDocumentVersion 行 id（精确来源的 documentVersionId）。 */
function buildActiveVersionByDoc(documents = [], versionsByDoc = {}) {
  const map = new Map();
  for (const doc of documents ?? []) {
    if (!isPlainObject(doc)) continue;
    const docKey = trimmed(doc.docId) || trimmed(doc.id);
    if (!docKey) continue;
    if (!Number.isInteger(doc.activeVersion)) continue;
    const rows = Array.isArray(versionsByDoc?.[docKey])
      ? versionsByDoc[docKey]
      : Array.isArray(versionsByDoc?.[doc.id])
        ? versionsByDoc[doc.id]
        : [];
    const row = rows.find(
      (candidate) =>
        isPlainObject(candidate) &&
        trimmed(candidate.id) &&
        candidate.version === doc.activeVersion &&
        (!trimmed(candidate.documentId) ||
          !trimmed(doc.id) ||
          trimmed(candidate.documentId) === trimmed(doc.id)),
    );
    if (!row) continue;
    map.set(docKey, {
      documentVersionId: trimmed(row.id),
      version: doc.activeVersion,
      documentId: trimmed(doc.id) || null,
    });
  }
  return map;
}

function matchFactToChunks(
  factText,
  chunks,
  preferredDocs = [],
  activeVersionByDoc = new Map(),
) {
  const tokens = factTokens(factText);
  if (tokens.length === 0) return [];
  const preferred = new Set(
    (preferredDocs ?? []).filter((doc) => typeof doc === "string" && doc),
  );
  const scored = [];
  for (const chunk of chunks) {
    const active = activeVersionByDoc.get(chunk.docKey);
    if (!active?.documentVersionId) continue;
    if (!chunk.chunkId || !chunk.sectionPath) continue;
    if (chunk.documentVersion !== active.version) continue;
    let hits = 0;
    for (const token of tokens) {
      if (chunk.searchable.includes(token)) hits += 1;
    }
    if (hits === 0) continue;
    const coverage = hits / tokens.length;
    const priority = coverage + (preferred.has(chunk.docKey) ? 0.15 : 0);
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
  return selected.map(({ chunk }) => {
    const active = activeVersionByDoc.get(chunk.docKey);
    return {
      documentVersionId: active.documentVersionId,
      docKey: chunk.docKey,
      chunkId: chunk.chunkId,
      sectionPath: chunk.sectionPath,
    };
  });
}

/**
 * 由 expectedAnswer + 激活 KB chunks 生成候选 requiredFacts 草案（纯函数、不改入参）。
 * 每条候选事实带建议 essentiality 与可解析精确来源；无法解析激活版本的来源留空
 * 并显式标注 `unresolved: true`。草案不是最终用例：只在独立报告中输出，带 `draft: true`。
 */
export function generateRequiredFactDrafts({
  items = [],
  documents = [],
  chunksByDoc = {},
  versionsByDoc = {},
  dataset = null,
  generatedAt = new Date().toISOString(),
} = {}) {
  const titles = documentTitleMap(documents);
  const chunks = normalizeKbChunks(chunksByDoc);
  const activeVersionByDoc = buildActiveVersionByDoc(documents, versionsByDoc);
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
    const facts = segments.map((factText, index) => {
      const sourceRefs = matchFactToChunks(
        factText,
        chunks,
        expectedDocIds,
        activeVersionByDoc,
      );
      const sourceResolved = sourceRefs.length > 0;
      return {
        factId: `f-${index + 1}`,
        factText,
        essentiality: suggestFactEssentiality(factText),
        sourceRefs,
        sourceResolved,
        ...(sourceResolved
          ? {}
          : {
              unresolved: true,
              unresolvedReason:
                "未解析到激活知识库的 documentVersionId/docKey/chunkId/sectionPath 精确来源",
            }),
      };
    });
    const unmatchedFactIds = facts
      .filter((fact) => !fact.sourceResolved)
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
      "候选 requiredFacts 草案（含建议 essentiality 与精确来源），仅供人工确认；未写入知识库、用例或数据集指纹。",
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
 * 草案编排：只调用只读 `api.getChunksByDocId` / `api.getDocVersionsByDocId`
 * 读取当前激活 KB chunk 与版本行，不调用任何写接口，也不修改 items。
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
  const versionsByDoc = {};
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
    try {
      const versions =
        typeof api.getDocVersionsByDocId === "function"
          ? await api.getDocVersionsByDocId(docId)
          : [];
      versionsByDoc[docId] = Array.isArray(versions) ? versions : [];
    } catch (error) {
      versionsByDoc[docId] = [];
      logger(
        `读取文档 ${docId} 激活版本失败（草案无法生成精确来源）：${error?.message ?? error}`,
      );
    }
  }
  return generateRequiredFactDrafts({
    items,
    documents,
    chunksByDoc,
    versionsByDoc,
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
    "> 仅供人工确认；建议 essentiality 与精确来源均需人工复核，未解析项来源留空；未写入知识库、用例或数据集指纹，也不判回答错误。",
  );
  lines.push("");
  lines.push(`- 草案版本：\`${result?.proposalVersion ?? "—"}\``);
  lines.push(`- 候选用例：共 ${result?.summary?.totalCases ?? drafts.length} 条`);
  lines.push(
    `- 候选事实：共 ${result?.summary?.totalFacts ?? 0} 条，已解析精确来源 ${result?.summary?.matchedFacts ?? 0}，未解析（来源留空）${result?.summary?.unmatchedFacts ?? 0}`,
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
      const refs = renderSourceRefs(fact.sourceRefs);
      const sourceText = fact.sourceResolved && refs
        ? `精确来源：${refs}`
        : "未解析：来源留空（需人工补齐 documentVersionId/docKey/chunkId/sectionPath）";
      lines.push(
        `- \`${fact.factId}\` [${fact.essentiality ?? "—"}] ${fact.factText}（${sourceText}）`,
      );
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

export async function main(
  env = process.env,
  argv = process.argv.slice(2),
  deps = {},
) {
  const args = parseAuditArgs(argv);
  const nextEnv = applyDatasetArgsToEnv(env, args);
  const config = loadConfig(nextEnv);
  const admin =
    deps.admin ??
    createAdminApi(config, {
      logger: { log, warn: log, error: log },
    });
  const datasetLoader = deps.loadDataset ?? loadDataset;
  const dataset = await datasetLoader({ api: admin, env: nextEnv });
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
    return { out: draftOutDir, result: proposed, exitCode: 0 };
  }

  const selectedItems = selectAuditItems(dataset.items ?? []);
  const neededDocKeys = [];
  const neededSeen = new Set();
  for (const item of selectedItems) {
    for (const docKey of collectCheckedDocIds(
      item,
      normalizeAuditFacts(item.requiredFacts),
    )) {
      if (neededSeen.has(docKey)) continue;
      neededSeen.add(docKey);
      neededDocKeys.push(docKey);
    }
  }
  const versionsByDoc = {};
  const chunksByDoc = {};
  const chaptersByDoc = {};
  for (const docKey of neededDocKeys) {
    const doc = documents.find((row) => row?.docId === docKey);
    const uuid = typeof doc?.id === "string" && doc.id ? doc.id : null;
    if (!uuid) {
      versionsByDoc[docKey] = [];
      chunksByDoc[docKey] = [];
      chaptersByDoc[docKey] = [];
      continue;
    }
    try {
      const versionData = await admin.getDocVersions(uuid);
      versionsByDoc[docKey] = Array.isArray(versionData?.list)
        ? versionData.list
        : [];
    } catch (error) {
      versionsByDoc[docKey] = [];
      log(
        `读取文档 ${docKey} 版本失败（确定性来源检查会报缺失）：${error?.message ?? error}`,
      );
    }
    try {
      const chunks = await admin.getDocChunks(uuid);
      chunksByDoc[docKey] = Array.isArray(chunks) ? chunks : [];
    } catch (error) {
      chunksByDoc[docKey] = [];
      log(
        `读取文档 ${docKey} 激活 chunk 失败（确定性来源检查会报缺失）：${error?.message ?? error}`,
      );
    }
    chaptersByDoc[docKey] = chapterLabels(chunksByDoc[docKey]);
  }

  const entries = await auditGoldenItems({
    items: dataset.items,
    documents,
    chaptersByDoc,
    versionsByDoc,
    chunksByDoc,
    judge: (payload) => admin.judgeFaithfulness(payload),
  });
  const deterministicErrors = collectDeterministicAuditErrorList(entries);
  const scopeWarnings = collectScopeWarnings(entries);
  const gapList = collectGapItems(entries);
  const datasetContractVersion = datasetContractVersionOfCases(selectedItems);
  const usedSpecs = [
    ...new Set(entries.map((entry) => entry.judgeSpecVersion).filter(Boolean)),
  ];
  const judgeSpecVersion =
    usedSpecs.length === 1
      ? usedSpecs[0]
      : usedSpecs.length === 0
        ? datasetContractVersion === REQUIRED_FACTS_V2_CONTRACT_VERSION
          ? AUDIT_JUDGE_SPEC_VERSION
          : AUDIT_LEGACY_JUDGE_SPEC_VERSION
        : usedSpecs.join(",");
  const usedPrompts = [
    ...new Set(entries.map((entry) => entry.judgePromptVersion).filter(Boolean)),
  ];
  const pairedPrompt =
    judgePromptVersionForSpec(judgeSpecVersion) ?? null;
  const judgePromptVersion =
    usedPrompts.length === 1
      ? usedPrompts[0]
      : usedPrompts.length === 0
        ? pairedPrompt
        : usedPrompts.join(",");

  const result = {
    auditVersion: AUDIT_VERSION,
    generatedAt: new Date().toISOString(),
    datasetContractVersion,
    judgeSpecVersion,
    judgePromptVersion,
    dataset: datasetMeta,
    summary: summarizeAudit(entries),
    deterministicErrors,
    scopeWarnings,
    gapList,
    entries,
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
  const exitCode = auditExitCode(result);
  log(`报告已写入 ${outDir}/summary.md`);
  if (exitCode !== 0) {
    log(
      `存在 ${deterministicErrors.length} 条确定性错误（退出码 ${exitCode}），请先修正来源/等级后再重新审计`,
    );
  }
  return { out: outDir, result, exitCode };
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main()
    .then(({ result }) => {
      process.exitCode = auditExitCode(result);
    })
    .catch((error) => {
      log(`失败：${error?.stack ?? error}`);
      process.exitCode = 1;
    });
}
