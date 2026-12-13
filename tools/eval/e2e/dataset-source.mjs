/**
 * 数据集双读开关（I2 起 DB 为默认主源）：
 *   EVAL_DATASET_SOURCE=db      ← 默认，读管理端数据集（import-golden.mjs 导入的结果）
 *   EVAL_DATASET_SOURCE=jsonl   ← 回切开关，读仓库里的两份 golden 文件（仅导入导出/演练）
 *
 * 行为约定（对应 spec：配置读取必须显式降级）：
 *   - 未设置或 db：读管理端数据集；读不到 / 超时 / 5xx 时回退本地 JSONL，
 *     并标 source=jsonl + degraded=true + 原因；
 *   - 显式 jsonl：原样读 golden，degraded=false；
 *   - 回退也失败：抛明确错误，绝不返回空题库；
 *   - 未知取值：回落 jsonl，但按降级处理（配置写错不等于可以照常开跑）。
 *
 * 这里只负责「取到与 JSONL 解析结果同形状的用例」；装配（buildKnowledgeCases
 * 等）仍在 cases.mjs，调用方无需感知来源。
 */
import fs from "node:fs";
import path from "node:path";

import { GOLDEN_FILES, loadGoldens } from "./cases.mjs";
import { REPO_ROOT } from "./config.mjs";
import { DEFAULT_DATASET_NAME } from "./import-golden.mjs";

export const DATASET_SOURCE_ENV = "EVAL_DATASET_SOURCE";
export const DATASET_NAME_ENV = "EVAL_GOLDEN_DATASET";
/** 服务端数据集详情单页上限（EVAL_RUN_RESULTS_LIMITS.maxPageSize）。 */
export const DATASET_PAGE_SIZE = 200;
/** 内置判官输入映射 key（与 variable-mapping.definitions.ts 一致）。 */
export const BUILTIN_VARIABLE_MAPPING_KEY = "judge-input-v5";

/**
 * 解析开关；纯函数，便于单测。
 * @returns {{ source: "jsonl"|"db", requested: string|null, degraded: boolean, reason: string|null }}
 */
export function resolveDatasetSource(env = process.env) {
  const raw =
    typeof env?.[DATASET_SOURCE_ENV] === "string"
      ? env[DATASET_SOURCE_ENV].trim().toLowerCase()
      : "";
  if (!raw) {
    return { source: "db", requested: null, degraded: false, reason: null };
  }
  if (raw === "jsonl") {
    return { source: "jsonl", requested: raw, degraded: false, reason: null };
  }
  if (raw === "db") {
    return { source: "db", requested: raw, degraded: false, reason: null };
  }
  return {
    source: "jsonl",
    requested: raw,
    degraded: true,
    reason: `unknown ${DATASET_SOURCE_ENV}=${raw}, falling back to jsonl`,
  };
}

/** 数据集名：显式 env 优先，默认与导入脚本一致。 */
export function resolveDatasetName(env = process.env) {
  const raw =
    typeof env?.[DATASET_NAME_ENV] === "string" ? env[DATASET_NAME_ENV].trim() : "";
  return raw || DEFAULT_DATASET_NAME;
}

function stripKnowledgePrefix(value) {
  return typeof value === "string" && value.startsWith("knowledge:")
    ? value.slice("knowledge:".length)
    : value;
}

/**
 * DB 行 → 与 parseGoldenLines 输出同形状。
 * 导入时 externalKey / metadata.e2eCaseId 都写成 `knowledge:<golden id>`，
 * 这里剥掉前缀，保证装配出的 caseId 与 JSONL 路径完全一致。
 */
export function mapDbCaseToGoldenItem(row) {
  const meta =
    row?.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
      ? row.metadata
      : {};
  const id =
    stripKnowledgePrefix(row?.externalKey) ||
    stripKnowledgePrefix(meta.e2eCaseId) ||
    row?.id;
  if (typeof id !== "string" || !id) {
    throw new Error("DB 用例缺少可识别的 id（externalKey / metadata.e2eCaseId）");
  }
  const expectedDocIds = Array.isArray(row?.expected)
    ? row.expected.filter((item) => typeof item === "string")
    : [];
  const expectedAnswer =
    typeof row?.expectedAnswer === "string" && row.expectedAnswer.trim()
      ? row.expectedAnswer
      : null;
  return {
    id,
    query: typeof row?.question === "string" ? row.question : "",
    expectedDocIds,
    expectedAnswer,
    domain: typeof meta.domain === "string" ? meta.domain : "unknown",
    lang: typeof meta.lang === "string" ? meta.lang : "mixed",
    sourceType: typeof meta.sourceType === "string" ? meta.sourceType : "golden",
    file: typeof meta.goldenFile === "string" ? meta.goldenFile : "db",
  };
}

/**
 * 运行钉版本（I2）：解析数据集激活版本与内置映射激活版本。
 *
 * 规则：
 * - 数据集不存在 → 明确报错（先 import-golden，不能拿空数据集开跑）；
 * - 没有激活版本 → 发布当前用例快照（发布幂等，同内容只切指针）；
 * - 内置映射缺失 → 明确报错（服务端启动会种子，或调用 seed/repair）；
 * - 映射没有激活版本 → 激活最新版本（只切指针）。
 */
export async function resolveRunVersionIds(
  admin,
  { datasetName = DEFAULT_DATASET_NAME, logger = console } = {},
) {
  const datasets = await admin.listEvalDatasets();
  const dataset = (Array.isArray(datasets) ? datasets : []).find(
    (item) => item?.name === datasetName,
  );
  if (!dataset) {
    throw new Error(
      `dataset ${datasetName} not found; run tools/eval/e2e/import-golden.mjs first ` +
        "(runs must pin a dataset version)",
    );
  }

  let datasetVersion = null;
  try {
    datasetVersion = await admin.getActiveEvalDatasetVersion(dataset.id);
  } catch {
    datasetVersion = null;
  }
  if (!datasetVersion?.id) {
    logger.warn?.(
      `数据集 ${datasetName} 尚无激活版本，发布当前用例快照后再登记运行`,
    );
    const published = await admin.publishEvalDatasetVersion(dataset.id);
    datasetVersion = published?.version ?? published;
  }
  if (!datasetVersion?.id) {
    throw new Error(`dataset ${datasetName} version publish returned no id`);
  }

  const mappings = await admin.listEvalVariableMappings();
  const mapping = (Array.isArray(mappings) ? mappings : []).find(
    (item) => item?.key === BUILTIN_VARIABLE_MAPPING_KEY,
  );
  if (!mapping) {
    throw new Error(
      `变量映射 ${BUILTIN_VARIABLE_MAPPING_KEY} 不存在；` +
        "服务端启动会种子内置映射，或调用 POST /v1/admin/ai-eval/config/seed/repair",
    );
  }
  let mappingVersion = mapping.activeVersion ?? null;
  if (!mappingVersion?.id) {
    const versions =
      mapping.versions?.length > 0
        ? mapping.versions
        : await admin.listEvalVariableMappingVersions(mapping.id);
    const latest = (Array.isArray(versions) ? versions : [])[0];
    if (!latest?.id) {
      throw new Error(
        `变量映射 ${BUILTIN_VARIABLE_MAPPING_KEY} 没有任何版本`,
      );
    }
    const activated = await admin.activateEvalVariableMappingVersion(
      mapping.id,
      latest.id,
    );
    mappingVersion = activated?.activeVersion ?? activated;
  }
  if (!mappingVersion?.id) {
    throw new Error(
      `变量映射 ${BUILTIN_VARIABLE_MAPPING_KEY} 激活失败（无版本 id）`,
    );
  }

  return {
    datasetId: dataset.id,
    datasetVersionId: datasetVersion.id,
    datasetVersion: datasetVersion.version ?? null,
    variableMappingId: mapping.id,
    variableMappingVersionId: mappingVersion.id,
    variableMappingVersion: mappingVersion.version ?? null,
  };
}

/** 分页读数据集全部有效用例；数据集不存在直接报错（提示先导入）。 */
export async function fetchDatasetCases(
  api,
  { datasetName = DEFAULT_DATASET_NAME, pageSize = DATASET_PAGE_SIZE } = {},
) {
  const datasets = await api.request("/v1/admin/ai-eval/datasets");
  const list = Array.isArray(datasets) ? datasets : [];
  const dataset = list.find((item) => item?.name === datasetName);
  if (!dataset) {
    throw new Error(
      `dataset ${datasetName} not found; run tools/eval/e2e/import-golden.mjs first`,
    );
  }
  const rows = [];
  let page = 1;
  for (;;) {
    const detail = await api.request(
      `/v1/admin/ai-eval/datasets/${encodeURIComponent(dataset.id)}` +
        `?page=${page}&pageSize=${pageSize}`,
    );
    const cases = Array.isArray(detail?.cases) ? detail.cases : [];
    rows.push(...cases);
    const total =
      typeof detail?.casesTotal === "number" ? detail.casesTotal : rows.length;
    if (cases.length === 0 || rows.length >= total) break;
    page += 1;
  }
  return rows;
}

/** 读 JSONL；空题库视为失败（不得拿空集冒充正常数据集）。 */
export function loadGoldensFromJsonl(root = REPO_ROOT) {
  const items = loadGoldens(root);
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error(`JSONL dataset is empty (${GOLDEN_FILES.join(", ")})`);
  }
  return items;
}

/**
 * 按开关取数据集。
 * @returns {{ source: "jsonl"|"db", degraded: boolean, reason: string|null, items: object[] }}
 */
export async function loadDataset({
  source = "jsonl",
  degraded = false,
  reason = null,
  api,
  datasetName = DEFAULT_DATASET_NAME,
  root = REPO_ROOT,
  logger = console,
} = {}) {
  if (source !== "db") {
    return {
      source: "jsonl",
      degraded,
      reason,
      items: loadGoldensFromJsonl(root),
    };
  }

  try {
    const rows = await fetchDatasetCases(api, { datasetName });
    if (rows.length === 0) {
      throw new Error(`dataset ${datasetName} has no active cases`);
    }
    return {
      source: "db",
      degraded: false,
      reason: null,
      items: rows.map(mapDbCaseToGoldenItem),
    };
  } catch (error) {
    const dbReason = error?.message ?? String(error);
    logger.warn?.(
      `数据集 DB 读取失败（${dbReason}），回退 JSONL 并标记 degraded`,
    );
    try {
      return {
        source: "jsonl",
        degraded: true,
        reason: `db unavailable: ${dbReason}`,
        items: loadGoldensFromJsonl(root),
      };
    } catch (fallbackError) {
      throw new Error(
        `dataset load failed: db source unavailable (${dbReason}); ` +
          `jsonl fallback also failed (${fallbackError?.message ?? fallbackError})`,
      );
    }
  }
}

/**
 * 数据集指纹片段：
 * - jsonl 保持原语义（两份文件原文），历史指纹不变；
 * - db 用载入用例的规范化逐行 JSON，内容变了指纹才会变。
 * 两种来源的指纹天然不同（来源本身就是一次 provenance 变更），
 * 跨来源登记基线需要重新 promote；见 132 living doc 决策台账。
 */
export function buildGoldenFingerprintParts({
  source = "jsonl",
  items = [],
  root = REPO_ROOT,
} = {}) {
  if (source === "db") {
    return [
      `db:${items
        .map((item) =>
          JSON.stringify({
            id: item.id,
            query: item.query,
            expectedDocIds: item.expectedDocIds ?? [],
            expectedAnswer: item.expectedAnswer ?? null,
            domain: item.domain,
            lang: item.lang,
            sourceType: item.sourceType,
          }),
        )
        .join("\n")}`,
    ];
  }
  return GOLDEN_FILES.map((relative) =>
    fs.readFileSync(path.join(root, relative), "utf8"),
  );
}
