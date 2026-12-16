#!/usr/bin/env node
/**
 * 旧 JSONL 题集 → DB 公共契约数据集的一次性迁移工具。
 *
 * 三种模式（只读 dry-run / 写库 apply / 验证 verify）：
 *   node tools/eval/migrate-datasets.mjs --dry-run
 *   node tools/eval/migrate-datasets.mjs --apply
 *   node tools/eval/migrate-datasets.mjs --verify
 *
 * 约定：
 * - 运行目录 JSONL 只是迁移来源；DB 是唯一配置源，脚本不读本地缓存；
 * - golden-kb 不重建、不重新导入/发布（保持既有 195 条与激活版本），
 *   只补治理元数据；
 * - 其余数据集按公共信封经管理端 API 幂等导入（externalKey 去重）并发布，
 *   冻结/留出集在导入发布完成后标记 frozen/status=frozen；
 * - verify 把源 JSONL 按同一映射规范化，与 active 版本逐行 diff（缺失/多余/字段变化）
 *   并核对治理元数据与激活版本存在性；
 * - 令牌只经环境变量传递，不打印、不落盘。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  fetchVersionCases,
  validateContractCase,
} from "./dataset-cache.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_API_BASE = "http://localhost:3000/api";
const IMPORT_BATCH_SIZE = 100;
const ENVELOPE_FIELDS = [
  "externalKey",
  "question",
  "answer",
  "expect",
  "expected",
  "expectedAnswer",
  "metadata",
  "tags",
];
const GOVERNANCE_FIELDS = [
  "purpose",
  "status",
  "owner",
  "frozen",
  "canonicalFor",
];

function objectSchema(properties, required = []) {
  return {
    type: "object",
    properties,
    required,
    additionalProperties: true,
  };
}

const QUESTION_FIELD = {
  type: "string",
  title: "题干",
  description: "用户输入或问题原文",
  maxLength: 2000,
};
const ANSWER_FIELD = {
  type: "string",
  title: "历史回答",
  description: "已有回答原文，可留空",
  maxLength: 8000,
};
const EXPECTED_ANSWER_FIELD = {
  type: "string",
  title: "参考回答",
  description: "判官比对的参考要点",
  maxLength: 4000,
};
const METADATA_FIELD = {
  type: "object",
  title: "扩展信息",
  description: "套件上下文（domain/lang/source/turns/fixtures 等），未知字段保留",
  properties: {},
  additionalProperties: true,
};
const TAGS_FIELD = {
  type: "string[]",
  title: "标签",
  items: { type: "string" },
};
const EXPECTED_OUTPUT_SCHEMA = objectSchema(
  {
    answer: { type: "string", title: "回答" },
    citedDocIds: { type: "string[]", title: "引用文档 ID", items: { type: "string" } },
  },
  [],
);

const RAG_INPUT_SCHEMA = objectSchema(
  {
    question: QUESTION_FIELD,
    answer: ANSWER_FIELD,
    expectedAnswer: EXPECTED_ANSWER_FIELD,
    expect: {
      type: "object",
      title: "判分条件",
      properties: {},
      additionalProperties: true,
    },
    expected: {
      type: "array",
      title: "期望引用文档 ID",
      items: { type: "string" },
      maxItems: 200,
    },
    metadata: METADATA_FIELD,
    tags: TAGS_FIELD,
  },
  ["question"],
);

const INTENT_INPUT_SCHEMA = objectSchema(
  {
    question: QUESTION_FIELD,
    answer: ANSWER_FIELD,
    expect: {
      type: "object",
      title: "期望意图",
      properties: { intent: { type: "string", title: "意图标识" } },
    },
    metadata: METADATA_FIELD,
    tags: TAGS_FIELD,
  },
  ["question", "expect"],
);

const TASK_INPUT_SCHEMA = objectSchema(
  {
    question: QUESTION_FIELD,
    answer: ANSWER_FIELD,
    expect: {
      type: "object",
      title: "任务判分条件",
      properties: {
        intent: { type: "string", title: "意图标识" },
        expectTask: {
          type: "object",
          title: "任务期望",
          properties: {},
          additionalProperties: true,
        },
      },
    },
    metadata: METADATA_FIELD,
    tags: TAGS_FIELD,
  },
  ["question"],
);

const CONVERSATION_INPUT_SCHEMA = objectSchema(
  {
    question: QUESTION_FIELD,
    answer: ANSWER_FIELD,
    expect: {
      type: "object",
      title: "判分条件",
      properties: {},
      additionalProperties: true,
    },
    metadata: METADATA_FIELD,
    tags: TAGS_FIELD,
  },
  ["question"],
);

/**
 * 迁移目标清单（顺序：主集先于冻结集，避免预校验把主集题误判为留出泄露）。
 * metadata 只包含后端 DTO 允许的治理字段。
 */
export const MIGRATION_TARGETS = Object.freeze([
  {
    name: "golden-kb",
    description: "RAG/e2e 知识题库（既有 195 条，迁移不重建）",
    adapter: "golden-kb",
    files: ["rag/golden.jsonl", "rag/golden.realistic.jsonl"],
    preserveExisting: true,
    inputSchema: RAG_INPUT_SCHEMA,
    expectedOutputSchema: EXPECTED_OUTPUT_SCHEMA,
    metadata: {
      purpose: "rag",
      status: "active",
      owner: "qa",
      frozen: false,
      canonicalFor: "rag-e2e",
    },
  },
  {
    name: "intent-golden",
    description:
      "意图分类主评测集（golden/intent.jsonl + intent.realistic.jsonl 迁移）",
    adapter: "intent",
    files: ["golden/intent.jsonl", "golden/intent.realistic.jsonl"],
    preserveExisting: false,
    inputSchema: INTENT_INPUT_SCHEMA,
    expectedOutputSchema: EXPECTED_OUTPUT_SCHEMA,
    metadata: {
      purpose: "intent",
      status: "active",
      owner: "qa",
      frozen: false,
      canonicalFor: "intent",
    },
  },
  {
    name: "task-golden",
    description: "任务执行主评测集（task/golden.jsonl + golden.realistic.jsonl 迁移）",
    adapter: "task",
    files: ["task/golden.jsonl", "task/golden.realistic.jsonl"],
    preserveExisting: false,
    inputSchema: TASK_INPUT_SCHEMA,
    expectedOutputSchema: EXPECTED_OUTPUT_SCHEMA,
    metadata: {
      purpose: "task",
      status: "active",
      owner: "qa",
      frozen: false,
      canonicalFor: "task",
    },
  },
  {
    name: "conversation-golden",
    description: "多轮会话主评测集（conversation/golden.jsonl 迁移）",
    adapter: "conversation",
    files: ["conversation/golden.jsonl"],
    preserveExisting: false,
    inputSchema: CONVERSATION_INPUT_SCHEMA,
    expectedOutputSchema: EXPECTED_OUTPUT_SCHEMA,
    metadata: {
      purpose: "conversation",
      status: "active",
      owner: "qa",
      frozen: false,
      canonicalFor: "conversation",
    },
  },
  {
    name: "rag-multilingual-mini",
    description: "RAG 多语言冻结小集（rag/multilingual-mini.jsonl 迁移）",
    adapter: "rag",
    files: ["rag/multilingual-mini.jsonl"],
    preserveExisting: false,
    inputSchema: RAG_INPUT_SCHEMA,
    expectedOutputSchema: EXPECTED_OUTPUT_SCHEMA,
    metadata: {
      purpose: "rag",
      status: "frozen",
      owner: "qa",
      frozen: true,
    },
  },
  {
    name: "intent-holdout",
    description: "意图留出冻结集（golden/intent.holdout.jsonl 迁移）",
    adapter: "intent",
    files: ["golden/intent.holdout.jsonl"],
    preserveExisting: false,
    inputSchema: INTENT_INPUT_SCHEMA,
    expectedOutputSchema: EXPECTED_OUTPUT_SCHEMA,
    metadata: {
      purpose: "intent",
      status: "frozen",
      owner: "qa",
      frozen: true,
    },
  },
  {
    name: "intent-holdout2",
    description: "意图留出冻结集 2（golden/intent.holdout2.jsonl 迁移）",
    adapter: "intent",
    files: ["golden/intent.holdout2.jsonl"],
    preserveExisting: false,
    inputSchema: INTENT_INPUT_SCHEMA,
    expectedOutputSchema: EXPECTED_OUTPUT_SCHEMA,
    metadata: {
      purpose: "intent",
      status: "frozen",
      owner: "qa",
      frozen: true,
    },
  },
  {
    name: "intent-holdout3",
    description: "意图留出冻结集 3（golden/intent.holdout3.jsonl 迁移）",
    adapter: "intent",
    files: ["golden/intent.holdout3.jsonl"],
    preserveExisting: false,
    inputSchema: INTENT_INPUT_SCHEMA,
    expectedOutputSchema: EXPECTED_OUTPUT_SCHEMA,
    metadata: {
      purpose: "intent",
      status: "frozen",
      owner: "qa",
      frozen: true,
    },
  },
  {
    name: "intent-holdout4",
    description: "意图留出冻结集 4（golden/intent.holdout4.jsonl 迁移）",
    adapter: "intent",
    files: ["golden/intent.holdout4.jsonl"],
    preserveExisting: false,
    inputSchema: INTENT_INPUT_SCHEMA,
    expectedOutputSchema: EXPECTED_OUTPUT_SCHEMA,
    metadata: {
      purpose: "intent",
      status: "frozen",
      owner: "qa",
      frozen: true,
    },
  },
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function readExpectedAnswer(row) {
  if (row.expectedAnswer === undefined || row.expectedAnswer === null) {
    return null;
  }
  if (typeof row.expectedAnswer !== "string") {
    throw new Error("expectedAnswer 必须是字符串");
  }
  return row.expectedAnswer.trim() ? row.expectedAnswer : null;
}

function mapGoldenKbRow(row, file) {
  const id = `knowledge:${row.id}`;
  return {
    externalKey: id,
    question: row.query,
    answer: "",
    expect: {},
    expected: Array.isArray(row.expectedDocIds) ? [...row.expectedDocIds] : [],
    expectedAnswer: readExpectedAnswer(row),
    metadata: {
      e2eCaseId: id,
      domain: row.domain ?? "unknown",
      lang: row.lang ?? "mixed",
      sourceType: row.sourceType ?? "typical",
      // 既有 DB 行的 goldenFile 是仓库相对路径，保持逐行 diff 一致
      goldenFile: `tools/eval/${file}`,
    },
    tags: [],
  };
}

function mapRagRow(row) {
  const metadata = {
    domain: typeof row.domain === "string" ? row.domain : "unknown",
    lang: typeof row.lang === "string" ? row.lang : "mixed",
    sourceType: typeof row.sourceType === "string" ? row.sourceType : "typical",
  };
  if (typeof row.note === "string") metadata.note = row.note;
  return {
    externalKey: row.id,
    question: row.query,
    answer: "",
    expect: {},
    expected: Array.isArray(row.expectedDocIds) ? [...row.expectedDocIds] : [],
    expectedAnswer: readExpectedAnswer(row),
    metadata,
    tags: [],
  };
}

function mapIntentRow(row) {
  const metadata = {};
  if (typeof row.note === "string") metadata.note = row.note;
  return {
    externalKey: row.id,
    question: row.input,
    answer: "",
    expect: { intent: row.expect },
    expected: null,
    expectedAnswer: null,
    metadata,
    tags: Array.isArray(row.tags) ? [...row.tags] : [],
  };
}

function mapTaskRow(row) {
  const expect = {};
  if (row.expect !== undefined) expect.intent = row.expect;
  if (row.expectTask !== undefined) expect.expectTask = clone(row.expectTask);
  const metadata = {};
  if (typeof row.note === "string") metadata.note = row.note;
  if (row.fixtures !== undefined) metadata.fixtures = clone(row.fixtures);
  return {
    externalKey: row.id,
    question: row.input,
    answer: "",
    expect,
    expected: null,
    expectedAnswer: null,
    metadata,
    tags: Array.isArray(row.tags) ? [...row.tags] : [],
  };
}

const CONVERSATION_META_FIELDS = [
  "datasetVersion",
  "source",
  "language",
  "intent",
  "channel",
  "note",
  "fixtures",
  "turns",
  "conversationExpect",
];

function mapConversationRow(row) {
  const firstTurn = Array.isArray(row.turns) ? row.turns[0] : null;
  const question =
    firstTurn && typeof firstTurn.user === "string" ? firstTurn.user : "";
  const metadata = {};
  for (const field of CONVERSATION_META_FIELDS) {
    if (row[field] !== undefined) metadata[field] = clone(row[field]);
  }
  return {
    externalKey: row.id,
    question,
    answer: "",
    expect: {},
    expected: null,
    expectedAnswer: null,
    metadata,
    tags: Array.isArray(row.tags) ? [...row.tags] : [],
  };
}

const MAPPERS = {
  "golden-kb": mapGoldenKbRow,
  rag: mapRagRow,
  intent: mapIntentRow,
  task: mapTaskRow,
  conversation: mapConversationRow,
};

function validateSourceRow(adapter, row) {
  const problems = [];
  const push = (field, code, message) =>
    problems.push({ path: field, code, message });

  if (!nonEmptyString(row.id)) {
    push("id", "REQUIRED", "id 必须是非空字符串");
  }
  if (adapter === "golden-kb" || adapter === "rag") {
    if (!nonEmptyString(row.query)) {
      push("query", "REQUIRED", "query 必须是非空字符串");
    }
    if (!Array.isArray(row.expectedDocIds)) {
      push("expectedDocIds", "INVALID_TYPE", "expectedDocIds 必须是数组");
    } else if (!row.expectedDocIds.every((item) => typeof item === "string")) {
      push("expectedDocIds", "INVALID_TYPE", "expectedDocIds 元素必须是字符串");
    }
    if (
      row.expectedAnswer !== undefined &&
      row.expectedAnswer !== null &&
      typeof row.expectedAnswer !== "string"
    ) {
      push("expectedAnswer", "INVALID_TYPE", "expectedAnswer 必须是字符串");
    }
    if (row.note !== undefined && typeof row.note !== "string") {
      push("note", "INVALID_TYPE", "note 必须是字符串");
    }
  } else if (adapter === "intent") {
    if (!nonEmptyString(row.input)) {
      push("input", "REQUIRED", "input 必须是非空字符串");
    }
    if (!nonEmptyString(row.expect)) {
      push("expect", "REQUIRED", "expect 必须是非空字符串");
    }
    if (row.tags !== undefined && !Array.isArray(row.tags)) {
      push("tags", "INVALID_TYPE", "tags 必须是字符串数组");
    } else if (
      Array.isArray(row.tags) &&
      !row.tags.every((item) => typeof item === "string")
    ) {
      push("tags", "INVALID_TYPE", "tags 元素必须是字符串");
    }
    if (row.note !== undefined && typeof row.note !== "string") {
      push("note", "INVALID_TYPE", "note 必须是字符串");
    }
  } else if (adapter === "task") {
    if (!nonEmptyString(row.input)) {
      push("input", "REQUIRED", "input 必须是非空字符串");
    }
    if (row.expect !== undefined && typeof row.expect !== "string") {
      push("expect", "INVALID_TYPE", "expect 必须是字符串");
    }
    if (!isPlainObject(row.expectTask)) {
      push("expectTask", "REQUIRED", "expectTask 必须是对象");
    }
    if (row.tags !== undefined && !Array.isArray(row.tags)) {
      push("tags", "INVALID_TYPE", "tags 必须是字符串数组");
    } else if (
      Array.isArray(row.tags) &&
      !row.tags.every((item) => typeof item === "string")
    ) {
      push("tags", "INVALID_TYPE", "tags 元素必须是字符串");
    }
  } else if (adapter === "conversation") {
    if (!Array.isArray(row.turns) || row.turns.length === 0) {
      push("turns", "REQUIRED", "turns 必须是非空数组");
    } else if (
      !row.turns[0] ||
      typeof row.turns[0] !== "object" ||
      !nonEmptyString(row.turns[0].user)
    ) {
      push("turns", "INVALID_TYPE", "turns[0].user 必须是非空字符串");
    }
    if (row.tags !== undefined && !Array.isArray(row.tags)) {
      push("tags", "INVALID_TYPE", "tags 必须是字符串数组");
    } else if (
      Array.isArray(row.tags) &&
      !row.tags.every((item) => typeof item === "string")
    ) {
      push("tags", "INVALID_TYPE", "tags 元素必须是字符串");
    }
  }
  return problems;
}

function readJsonlEntries(filePath, file, targetName, errors) {
  let text;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    errors.push({
      dataset: targetName,
      file,
      line: 0,
      path: "",
      code: error?.code === "ENOENT" ? "FILE_NOT_FOUND" : "READ_ERROR",
      message: `读取文件失败：${error?.message ?? String(error)}`,
    });
    return [];
  }
  const entries = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    let row;
    try {
      row = JSON.parse(trimmed);
    } catch (error) {
      errors.push({
        dataset: targetName,
        file,
        line: index + 1,
        path: "",
        code: "INVALID_JSON",
        message: `第 ${index + 1} 行不是合法 JSON：${error.message}`,
      });
      continue;
    }
    if (!isPlainObject(row)) {
      errors.push({
        dataset: targetName,
        file,
        line: index + 1,
        path: "",
        code: "INVALID_ROW",
        message: "每一行必须是 JSON 对象",
      });
      continue;
    }
    entries.push({ line: index + 1, row });
  }
  return entries;
}

function mapTargetRows(targetSpec, { rootDir, targets }) {
  const errors = [];
  const rows = [];
  const seenKeys = new Map();
  const mapper = MAPPERS[targetSpec.adapter];
  if (!mapper) {
    errors.push({
      dataset: targetSpec.name,
      file: "",
      line: 0,
      path: "",
      code: "UNKNOWN_ADAPTER",
      message: `未知适配器：${targetSpec.adapter}`,
    });
    return { rows, errors };
  }
  for (const file of targetSpec.files) {
    const entries = readJsonlEntries(
      path.join(rootDir, file),
      file,
      targetSpec.name,
      errors,
    );
    for (const { line, row } of entries) {
      const sourceProblems = validateSourceRow(targetSpec.adapter, row);
      if (sourceProblems.length > 0) {
        for (const problem of sourceProblems) {
          errors.push({
            dataset: targetSpec.name,
            file,
            line,
            path: problem.path,
            code: problem.code,
            message: problem.message,
          });
        }
        continue;
      }
      let mapped;
      try {
        mapped = mapper(row, file);
      } catch (error) {
        errors.push({
          dataset: targetSpec.name,
          file,
          line,
          path: "",
          code: "MAP_ERROR",
          message: error?.message ?? String(error),
        });
        continue;
      }
      const contractIssues = validateContractCase(mapped, rows.length);
      if (contractIssues.length > 0) {
        for (const issue of contractIssues) {
          errors.push({
            dataset: targetSpec.name,
            file,
            line,
            path: issue.path,
            code: issue.code,
            message: issue.message,
          });
        }
        continue;
      }
      const first = seenKeys.get(mapped.externalKey);
      if (first) {
        errors.push({
          dataset: targetSpec.name,
          file,
          line,
          path: "externalKey",
          code: "DUPLICATE_EXTERNAL_KEY",
          message: `重复的 externalKey "${mapped.externalKey}"（首次出现在 ${first.file}:${first.line}）`,
        });
        continue;
      }
      seenKeys.set(mapped.externalKey, { file, line });
      rows.push(mapped);
    }
  }
  return { rows, errors };
}

/**
 * 本地只读构建迁移计划：逐文件解析、映射、公共契约校验与重复键检查。
 * 不发起任何网络请求、不写库。
 */
export function buildMigrationPlan({
  rootDir = HERE,
  targets = MIGRATION_TARGETS,
} = {}) {
  const plannedTargets = [];
  const allErrors = [];
  for (const spec of targets) {
    const { rows, errors } = mapTargetRows(spec, { rootDir, targets });
    allErrors.push(...errors);
    plannedTargets.push({
      name: spec.name,
      description: spec.description,
      adapter: spec.adapter,
      files: spec.files.map((file) => `tools/eval/${file}`),
      preserveExisting: Boolean(spec.preserveExisting),
      inputSchema: clone(spec.inputSchema),
      expectedOutputSchema: clone(spec.expectedOutputSchema),
      metadata: clone(spec.metadata),
      rows,
      count: rows.length,
      errors,
    });
  }
  return { rootDir, targets: plannedTargets, errors: allErrors };
}

// ── 规范化与逐行 diff ───────────────────────────────────────────────────────

export function normalizeValue(value) {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeValue(item));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = normalizeValue(value[key]);
    }
    return out;
  }
  return value;
}

export function normalizeEnvelope(row) {
  const source = isPlainObject(row) ? row : {};
  return {
    externalKey:
      typeof source.externalKey === "string"
        ? source.externalKey
        : typeof source.caseId === "string"
          ? source.caseId
          : "",
    question: typeof source.question === "string" ? source.question : "",
    answer: typeof source.answer === "string" ? source.answer : "",
    expect: isPlainObject(source.expect) ? normalizeValue(source.expect) : {},
    expected:
      source.expected === undefined ? null : normalizeValue(source.expected),
    expectedAnswer:
      source.expectedAnswer === undefined
        ? null
        : normalizeValue(source.expectedAnswer),
    metadata:
      source.metadata === undefined ? null : normalizeValue(source.metadata),
    tags: Array.isArray(source.tags) ? normalizeValue(source.tags) : [],
  };
}

function stable(value) {
  return JSON.stringify(value);
}

/** 按 externalKey 比较两组用例（忽略 caseId/caseVersion 等存储字段）。 */
export function diffRows(plannedRows, dbRows) {
  const plannedByKey = new Map();
  for (const row of plannedRows ?? []) {
    const normalized = normalizeEnvelope(row);
    plannedByKey.set(normalized.externalKey, normalized);
  }
  const dbByKey = new Map();
  for (const row of dbRows ?? []) {
    const normalized = normalizeEnvelope(row);
    dbByKey.set(normalized.externalKey, normalized);
  }
  const missing = [];
  const extra = [];
  const changed = [];
  for (const [key, planned] of plannedByKey) {
    const actual = dbByKey.get(key);
    if (!actual) {
      missing.push({ externalKey: key });
      continue;
    }
    const fields = ENVELOPE_FIELDS.filter(
      (field) => stable(planned[field]) !== stable(actual[field]),
    );
    if (fields.length > 0) {
      changed.push({
        externalKey: key,
        fields,
        planned: Object.fromEntries(fields.map((field) => [field, planned[field]])),
        actual: Object.fromEntries(fields.map((field) => [field, actual[field]])),
      });
    }
  }
  for (const key of dbByKey.keys()) {
    if (!plannedByKey.has(key)) extra.push({ externalKey: key });
  }
  return { missing, extra, changed };
}

// ── 治理元数据 ──────────────────────────────────────────────────────────────

function readGovernance(metadata) {
  const source = isPlainObject(metadata) ? metadata : {};
  const status =
    source.status === "active" ||
    source.status === "frozen" ||
    source.status === "archived"
      ? source.status
      : "active";
  const text = (value) =>
    typeof value === "string" && value.trim() ? value.trim() : null;
  return {
    purpose: text(source.purpose),
    status,
    owner: text(source.owner),
    frozen: source.frozen === true || status === "frozen",
    canonicalFor: text(source.canonicalFor),
  };
}

function metadataMismatches(expectedMetadata, actualMetadata) {
  const expected = readGovernance(expectedMetadata);
  const actual = readGovernance(actualMetadata);
  return GOVERNANCE_FIELDS.filter(
    (field) => expected[field] !== actual[field],
  );
}

function isDatasetFrozen(dataset) {
  return readGovernance(dataset?.metadata).frozen;
}

async function ensureMetadata(request, dataset, target, reason) {
  const mismatches = metadataMismatches(target.metadata, dataset.metadata);
  if (mismatches.length === 0) return { patched: false, fields: [] };
  const body = { ...clone(target.metadata), reason };
  await request(
    `/v1/admin/ai-eval/datasets/${encodeURIComponent(dataset.id)}/metadata`,
    { method: "PATCH", body },
  );
  dataset.metadata = { ...(isPlainObject(dataset.metadata) ? dataset.metadata : {}), ...body };
  return { patched: true, fields: mismatches };
}

// ── Apply ───────────────────────────────────────────────────────────────────

function chunk(rows, size = IMPORT_BATCH_SIZE) {
  const batches = [];
  for (let index = 0; index < rows.length; index += size) {
    batches.push(rows.slice(index, index + size));
  }
  return batches;
}

function formatPrecheckError(name, errors) {
  const detail = (errors ?? [])
    .slice(0, 10)
    .map(
      (item) =>
        `row ${item.row ?? "?"} ${item.path ?? ""}: ${item.message ?? "校验失败"}${item.code ? ` [${item.code}]` : ""}`,
    )
    .join("; ");
  return `预校验失败（${name}）：${detail || "存在校验错误"}`;
}

async function precheckTarget(request, datasetId, target) {
  for (const batch of chunk(target.rows)) {
    const result = await request(
      `/v1/admin/ai-eval/datasets/${encodeURIComponent(datasetId)}/precheck`,
      { method: "POST", body: { rows: batch, sourceFormat: "jsonl" } },
    );
    const errors = Array.isArray(result?.errors) ? result.errors : [];
    if (errors.length > 0) {
      throw new Error(formatPrecheckError(target.name, errors));
    }
    const blocking = (Array.isArray(result?.warnings) ? result.warnings : []).filter(
      (warning) => warning?.severity === "blocking",
    );
    if (blocking.length > 0) {
      throw new Error(formatPrecheckError(target.name, blocking));
    }
  }
}

async function importTarget(request, datasetId, target) {
  const totals = { total: 0, created: 0, updated: 0, skipped: 0 };
  for (const batch of chunk(target.rows)) {
    const result = await request(
      `/v1/admin/ai-eval/datasets/${encodeURIComponent(datasetId)}/import`,
      { method: "POST", body: { cases: batch } },
    );
    const failed = Array.isArray(result?.failed) ? result.failed : [];
    if (failed.length > 0) {
      const detail = failed
        .slice(0, 10)
        .map(
          (item) =>
            `row ${item.index ?? "?"} ${item.externalKey ?? ""}: ${item.reason ?? "导入失败"}`,
        )
        .join("; ");
      throw new Error(`导入失败（${target.name}）：${detail}`);
    }
    totals.total += result?.total ?? batch.length;
    totals.created += result?.created ?? 0;
    totals.updated += result?.updated ?? 0;
    totals.skipped += Array.isArray(result?.skipped)
      ? result.skipped.length
      : 0;
  }
  return totals;
}

async function publishTarget(request, datasetId, target, reason) {
  return request(
    `/v1/admin/ai-eval/config/datasets/${encodeURIComponent(datasetId)}/versions/publish`,
    {
      method: "POST",
      body: { reason: `${reason}：${target.name}` },
    },
  );
}

async function listDatasets(request) {
  const datasets = await request("/v1/admin/ai-eval/datasets");
  if (!Array.isArray(datasets)) {
    throw new Error("数据集列表响应非法（应为数组）");
  }
  return datasets;
}

function assertPlanValid(plan) {
  if (!plan || !Array.isArray(plan.targets)) {
    throw new Error("迁移计划非法");
  }
  if (Array.isArray(plan.errors) && plan.errors.length > 0) {
    throw new Error(`迁移计划存在 ${plan.errors.length} 个校验错误，拒绝写库`);
  }
}

/**
 * 经管理端 API 幂等迁移：创建缺失数据集 → 预校验 → 分批导入 → 发布 → 治理元数据。
 * golden-kb 保持既有数据/版本，仅补治理元数据；冻结集在发布完成后再标记冻结。
 */
export async function runApply({
  request,
  plan,
  reason = "migrate-datasets 迁移旧 JSONL 题集",
} = {}) {
  assertPlanValid(plan);
  if (typeof request !== "function") {
    throw new Error("apply 需要 request 函数");
  }
  const datasets = await listDatasets(request);
  const summaries = [];

  for (const target of plan.targets) {
    let dataset = datasets.find((item) => item.name === target.name);
    const summary = {
      name: target.name,
      expectedRows: target.count,
      action: "updated",
      created: false,
      imported: null,
      published: null,
      metadataPatched: false,
    };

    if (target.preserveExisting) {
      if (!dataset) {
        throw new Error(
          `数据集 ${target.name} 应保留既有数据，但当前不存在；拒绝重建`,
        );
      }
      if (!dataset.activeVersionId) {
        throw new Error(
          `数据集 ${target.name} 应保留既有激活版本，但当前没有 active version`,
        );
      }
      const metaResult = await ensureMetadata(request, dataset, target, reason);
      summary.action = "preserved";
      summary.metadataPatched = metaResult.patched;
      summary.metadataFields = metaResult.fields;
      summaries.push(summary);
      continue;
    }

    if (!dataset) {
      // 新建时先以可写状态创建（冻结元数据会在发布后补上），否则导入会被只读保护拒绝
      const initialMetadata = {
        ...clone(target.metadata),
        status: "active",
        frozen: false,
      };
      const created = await request("/v1/admin/ai-eval/datasets", {
        method: "POST",
        body: {
          name: target.name,
          description: target.description,
          inputSchema: clone(target.inputSchema),
          expectedOutputSchema: clone(target.expectedOutputSchema),
          metadata: initialMetadata,
        },
      });
      dataset = {
        id: created.id,
        name: created.name ?? target.name,
        metadata: created.metadata ?? initialMetadata,
        activeVersionId: created.activeVersionId ?? null,
      };
      datasets.push(dataset);
      summary.created = true;
      summary.action = "created";
    }

    const frozen = isDatasetFrozen(dataset);
    if (frozen) {
      if (!dataset.activeVersionId) {
        throw new Error(
          `冻结数据集 ${target.name} 没有激活版本且禁止写入；请人工检查数据库`,
        );
      }
      const pinned = await fetchVersionCases(
        request,
        dataset.id,
        dataset.activeVersionId,
      );
      const diff = diffRows(target.rows, pinned);
      if (
        diff.missing.length > 0 ||
        diff.extra.length > 0 ||
        diff.changed.length > 0
      ) {
        throw new Error(
          `冻结数据集 ${target.name} 与迁移源存在差异（缺失 ${diff.missing.length}、多余 ${diff.extra.length}、变化 ${diff.changed.length}），拒绝写入；需人工核对或克隆`,
        );
      }
      const metaResult = await ensureMetadata(request, dataset, target, reason);
      summary.action = "preserved-frozen";
      summary.metadataPatched = metaResult.patched;
      summary.metadataFields = metaResult.fields;
      summaries.push(summary);
      continue;
    }

    await precheckTarget(request, dataset.id, target);
    summary.imported = await importTarget(request, dataset.id, target);
    const publishResult = await publishTarget(
      request,
      dataset.id,
      target,
      reason,
    );
    summary.published = {
      created: Boolean(publishResult?.created),
      versionId: publishResult?.version?.id ?? null,
      version: publishResult?.version?.version ?? null,
    };
    if (publishResult?.version?.id) {
      dataset.activeVersionId = publishResult.version.id;
    }
    const metaResult = await ensureMetadata(request, dataset, target, reason);
    summary.metadataPatched = metaResult.patched;
    summary.metadataFields = metaResult.fields;
    summaries.push(summary);
  }

  return { ok: true, targets: summaries };
}

// ── Verify ──────────────────────────────────────────────────────────────────

/**
 * 对 active 版本做规范化逐行 diff、重复 externalKey 检查、治理元数据核对。
 * 返回全部差异，不抛异常（网络错误除外）。
 */
export async function runVerify({ request, plan, pageSize = 200 } = {}) {
  if (!plan || !Array.isArray(plan.targets)) {
    throw new Error("迁移计划非法");
  }
  if (Array.isArray(plan.errors) && plan.errors.length > 0) {
    throw new Error(`迁移计划存在 ${plan.errors.length} 个校验错误，拒绝验证`);
  }
  if (typeof request !== "function") {
    throw new Error("verify 需要 request 函数");
  }
  const datasets = await listDatasets(request);
  const differences = [];
  const targets = [];

  for (const target of plan.targets) {
    const dataset = datasets.find((item) => item.name === target.name);
    const entry = {
      name: target.name,
      datasetId: dataset?.id ?? null,
      versionId: dataset?.activeVersionId ?? null,
      expectedRows: target.count,
      actualRows: null,
      ok: true,
    };
    if (!dataset) {
      differences.push({
        dataset: target.name,
        type: "dataset-missing",
        message: `数据集 ${target.name} 不存在`,
      });
      entry.ok = false;
      targets.push(entry);
      continue;
    }
    if (!dataset.activeVersionId) {
      differences.push({
        dataset: target.name,
        type: "active-version-missing",
        message: `数据集 ${target.name} 没有激活版本`,
      });
      entry.ok = false;
      targets.push(entry);
      continue;
    }
    const pinned = await fetchVersionCases(
      request,
      dataset.id,
      dataset.activeVersionId,
      { pageSize },
    );
    entry.actualRows = pinned.length;

    const seen = new Set();
    for (const row of pinned) {
      const key = typeof row?.externalKey === "string" ? row.externalKey : "";
      if (key && seen.has(key)) {
        differences.push({
          dataset: target.name,
          type: "duplicate-external-key",
          externalKey: key,
          message: `active 版本存在重复 externalKey "${key}"`,
        });
      }
      if (key) seen.add(key);
    }

    const diff = diffRows(target.rows, pinned);
    for (const item of diff.missing) {
      differences.push({
        dataset: target.name,
        type: "missing",
        externalKey: item.externalKey,
        message: `active 版本缺少 externalKey "${item.externalKey}"`,
      });
    }
    for (const item of diff.extra) {
      differences.push({
        dataset: target.name,
        type: "extra",
        externalKey: item.externalKey,
        message: `active 版本存在多余 externalKey "${item.externalKey}"`,
      });
    }
    for (const item of diff.changed) {
      differences.push({
        dataset: target.name,
        type: "changed",
        externalKey: item.externalKey,
        fields: item.fields,
        planned: item.planned,
        actual: item.actual,
        message: `externalKey "${item.externalKey}" 字段变化：${item.fields.join(", ")}`,
      });
    }

    const mismatches = metadataMismatches(target.metadata, dataset.metadata);
    if (mismatches.length > 0) {
      differences.push({
        dataset: target.name,
        type: "metadata",
        fields: mismatches,
        expected: readGovernance(target.metadata),
        actual: readGovernance(dataset.metadata),
        message: `治理元数据不一致：${mismatches.join(", ")}`,
      });
    }
    if (
      diff.missing.length > 0 ||
      diff.extra.length > 0 ||
      diff.changed.length > 0 ||
      mismatches.length > 0
    ) {
      entry.ok = false;
    }
    targets.push(entry);
  }

  return { ok: differences.length === 0, differences, targets };
}

// ── CLI ─────────────────────────────────────────────────────────────────────

function redact(text, secrets = []) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) {
      out = out.split(secret).join("[redacted]");
    }
  }
  return out;
}

function createDirectRequest({ apiBaseUrl, token, fetchImpl }) {
  const base = String(apiBaseUrl || DEFAULT_API_BASE).replace(/\/+$/, "");
  return async function request(route, options = {}) {
    const url = `${base}${route.startsWith("/") ? route : `/${route}`}`;
    const headers = {
      accept: "application/json",
      "user-agent": "JoyMiniEvalMigrateDatasets/1.0",
    };
    if (token) headers.authorization = `Bearer ${token}`;
    const method = options.method ?? "GET";
    if (options.body !== undefined) headers["content-type"] = "application/json";
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new Error(`请求 ${route} 失败：${error?.message ?? String(error)}`);
    }
    const text = await response.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      throw new Error(
        `请求 ${route} 失败：HTTP ${response.status}` +
          (payload?.message ? ` ${payload.message}` : ""),
      );
    }
    if (payload && typeof payload === "object" && "code" in payload) {
      if (payload.code !== 10000) {
        throw new Error(
          `请求 ${route} 失败：code ${payload.code}` +
            (payload.message ? ` ${payload.message}` : ""),
        );
      }
      return payload.data;
    }
    return payload;
  };
}

async function createDefaultRequest({ apiBaseUrl, env, fetchImpl }) {
  const token =
    (env.EVAL_TOKEN && String(env.EVAL_TOKEN).trim()) ||
    (env.E2E_ADMIN_TOKEN && String(env.E2E_ADMIN_TOKEN).trim()) ||
    "";
  if (token) {
    return createDirectRequest({ apiBaseUrl, token, fetchImpl });
  }
  const { createAdminApi } = await import("./e2e/admin.mjs");
  const admin = createAdminApi(
    { apiBaseUrl },
    {
      logger: { log() {}, warn() {}, error() {} },
      fetchImpl,
    },
  );
  return (route, options) => admin.request(route, options);
}

export function parseCliArgs(argv) {
  const args = {
    mode: null,
    apiBase: undefined,
    rootDir: undefined,
    json: false,
    help: false,
  };
  const setMode = (mode) => {
    if (args.mode && args.mode !== mode) {
      throw new Error("--dry-run / --apply / --verify 只能选择一个");
    }
    args.mode = mode;
  };
  const takeValue = (flag, index) => {
    const inline = argv[index];
    const eq = inline.indexOf("=");
    if (eq >= 0) return { value: inline.slice(eq + 1), consumed: 0 };
    const next = argv[index + 1];
    if (next === undefined) throw new Error(`${flag} 需要一个值`);
    return { value: next, consumed: 1 };
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      args.help = true;
      continue;
    }
    if (arg === "--dry-run") {
      setMode("dry-run");
      continue;
    }
    if (arg === "--apply") {
      setMode("apply");
      continue;
    }
    if (arg === "--verify") {
      setMode("verify");
      continue;
    }
    if (arg === "--json") {
      args.json = true;
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    if (flag === "--api-base") {
      const { value, consumed } = takeValue(flag, i);
      args.apiBase = value;
      i += consumed;
    } else if (flag === "--root-dir") {
      const { value, consumed } = takeValue(flag, i);
      args.rootDir = value;
      i += consumed;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return args;
}

const HELP_TEXT = [
  "用法: node tools/eval/migrate-datasets.mjs <--dry-run|--apply|--verify> [选项]",
  "",
  "模式:",
  "  --dry-run   只读解析/映射/校验 JSONL，输出各数据集条数与错误（不访问网络）",
  "  --apply     经管理端 API 幂等导入并发布数据集（golden-kb 不重建）",
  "  --verify    对照 active 版本做规范化逐行 diff 与治理元数据核对",
  "",
  "选项:",
  "  --api-base <url>  后端 API 基址（默认 EVAL_API_BASE_URL / E2E_API_BASE_URL / http://localhost:3000/api）",
  "  --root-dir <dir>  题集 JSONL 所在目录（默认 tools/eval）",
  "  --json            输出 JSON",
  "  --help            显示帮助",
  "",
  "鉴权: EVAL_TOKEN（或 E2E_ADMIN_TOKEN）；均未设置时复用 e2e/admin.mjs 的令牌解析。",
  "令牌不会打印或落盘。",
].join("\n");

function formatError(error) {
  return `${error.file || "<plan>"}:${error.line ?? 0} ${error.path || "<row>"}: ${error.message}${error.code ? ` [${error.code}]` : ""}`;
}

function writePlanErrors(plan, stderr) {
  for (const error of plan.errors) {
    stderr.write(`[error] ${error.dataset}: ${formatError(error)}\n`);
  }
}

function planSummary(plan) {
  return {
    targets: plan.targets.map((target) => ({
      name: target.name,
      count: target.count,
      files: target.files,
      preserveExisting: target.preserveExisting,
      metadata: target.metadata,
      errors: target.errors,
    })),
    totalRows: plan.targets.reduce((sum, target) => sum + target.count, 0),
    totalErrors: plan.errors.length,
  };
}

export async function runCli(
  argv,
  {
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    fetchImpl = globalThis.fetch,
    requestFactory,
  } = {},
) {
  const secrets = [
    env.EVAL_TOKEN,
    env.E2E_ADMIN_TOKEN,
    env.E2E_ADMIN_TEST_CODE,
  ].filter(Boolean);
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    stderr.write(`migrate-datasets: ${error?.message ?? error}\n`);
    return 2;
  }
  if (args.help) {
    stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }
  if (!args.mode) {
    stderr.write("migrate-datasets: 需要 --dry-run / --apply / --verify 之一\n");
    return 2;
  }

  const plan = buildMigrationPlan({ rootDir: args.rootDir });

  if (args.mode === "dry-run") {
    if (args.json) {
      stdout.write(`${JSON.stringify(planSummary(plan), null, 2)}\n`);
    } else {
      for (const target of plan.targets) {
        const governance = readGovernance(target.metadata);
        const metaText = Object.entries(governance)
          .filter(([, value]) => value !== null)
          .map(([key, value]) => `${key}=${value}`)
          .join(",");
        const preserveText = target.preserveExisting
          ? "保留既有数据集，不重建；"
          : "";
        stdout.write(
          `[dry-run] ${target.name}: ${target.count} 条（${preserveText}` +
            `files=${target.files.join(",")}；metadata=${metaText}）\n`,
        );
      }
      const totalRows = plan.targets.reduce(
        (sum, target) => sum + target.count,
        0,
      );
      stdout.write(
        `[dry-run] 共 ${plan.targets.length} 个数据集，${totalRows} 条用例，${plan.errors.length} 个错误\n`,
      );
    }
    if (plan.errors.length > 0) {
      writePlanErrors(plan, stderr);
      return 1;
    }
    return 0;
  }

  if (plan.errors.length > 0) {
    if (args.json) {
      stdout.write(`${JSON.stringify(planSummary(plan), null, 2)}\n`);
    } else {
      stdout.write(
        `共 ${plan.targets.length} 个数据集，${plan.errors.length} 个校验错误\n`,
      );
    }
    writePlanErrors(plan, stderr);
    return 1;
  }

  const apiBaseUrl =
    args.apiBase ||
    (env.EVAL_API_BASE_URL && String(env.EVAL_API_BASE_URL).trim()) ||
    (env.E2E_API_BASE_URL && String(env.E2E_API_BASE_URL).trim()) ||
    DEFAULT_API_BASE;

  try {
    const request = requestFactory
      ? await requestFactory({ apiBaseUrl, env })
      : await createDefaultRequest({ apiBaseUrl, env, fetchImpl });

    if (args.mode === "apply") {
      const result = await runApply({ request, plan });
      if (args.json) {
        stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        for (const item of result.targets) {
          const details = [];
          if (item.action === "preserved") details.push("保留既有数据");
          if (item.created) details.push("新建数据集");
          if (item.imported) {
            details.push(
              `导入 created=${item.imported.created} updated=${item.imported.updated} skipped=${item.imported.skipped}`,
            );
          }
          if (item.published) {
            details.push(
              `发布 v${item.published.version}（${item.published.created ? "新版本" : "内容未变"}）`,
            );
          }
          if (item.metadataPatched) {
            details.push(`元数据已更新(${item.metadataFields.join(",")})`);
          }
          stdout.write(
            `[apply] ${item.name}: ${item.action}；${details.join("；") || "无变化"}\n`,
          );
        }
        stdout.write(
          `[apply] 完成：${result.targets.length} 个数据集，${plan.targets.reduce((sum, t) => sum + t.count, 0)} 条用例\n`,
        );
      }
      return 0;
    }

    const result = await runVerify({ request, plan });
    if (args.json) {
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      for (const target of result.targets) {
        const status = target.ok ? "无差异" : "有差异";
        stdout.write(
          `[verify] ${target.name}: ${target.actualRows ?? "?"}/${target.expectedRows} 条，${status}` +
            `${target.versionId ? `，versionId=${target.versionId}` : ""}\n`,
        );
      }
      if (result.ok) {
        stdout.write(
          `[verify] 无差异：${result.targets.length} 个数据集，${plan.targets.reduce((sum, t) => sum + t.count, 0)} 条用例\n`,
        );
      } else {
        for (const diff of result.differences) {
          stdout.write(
            `[diff] ${diff.dataset} ${diff.type}${diff.externalKey ? ` ${diff.externalKey}` : ""}: ${diff.message}\n`,
          );
        }
        stdout.write(
          `[verify] 发现 ${result.differences.length} 条差异\n`,
        );
      }
    }
    return result.ok ? 0 : 1;
  } catch (error) {
    stderr.write(
      `migrate-datasets: ${redact(error?.message ?? String(error), secrets)}\n`,
    );
    return 1;
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
