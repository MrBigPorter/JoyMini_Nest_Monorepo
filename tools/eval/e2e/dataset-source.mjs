/**
 * e2e 数据集来源（DB 唯一配置源 + 共享版本缓存）。
 *
 * 规则：
 * - 运行只读 DB 中已发布的 active 版本，或 --version-id 指定的已发布版本；
 * - 共享缓存在 tools/eval/.runtime/datasets/<datasetId>/<versionId>/，可删重建；
 * - 后端不可用时默认明确报错，不回退仓库 JSONL，也不静默使用旧缓存；
 * - 仅显式 --offline / EVAL_OFFLINE=1 且目标版本有合法缓存时允许离线运行，
 *   报告必须标记 offline=true；
 * - EVAL_DATASET_SOURCE=jsonl 已移除：JSONL 仅用于导入/导出，显式设置即报错。
 *
 * 这里只负责「取到与 JSONL 解析结果同形状的用例」；装配（buildKnowledgeCases
 * 等）仍在 cases.mjs，调用方无需感知缓存细节。
 */
import { loadDataset as loadCachedDataset } from "../dataset-cache.mjs";
import { DEFAULT_DATASET_NAME } from "./import-golden.mjs";

export const DATASET_SOURCE_ENV = "EVAL_DATASET_SOURCE";
export const DATASET_NAME_ENV = "EVAL_GOLDEN_DATASET";
export const DATASET_VERSION_ENV = "EVAL_DATASET_VERSION_ID";
export const OFFLINE_ENV = "EVAL_OFFLINE";
export const CACHE_DIR_ENV = "EVAL_DATASET_CACHE_DIR";
/** 服务端数据集详情单页上限（EVAL_RUN_RESULTS_LIMITS.maxPageSize）。 */
export const DATASET_PAGE_SIZE = 200;
/** 内置判官输入映射 key（与 variable-mapping.definitions.ts 一致）。 */
export const BUILTIN_VARIABLE_MAPPING_KEY = "judge-input-v5";

/**
 * 数据源开关：只接受省略或 db；JSONL 仅用于导入/导出，显式请求时明确拒绝。
 */
export function assertDatasetSourceEnv(env = process.env) {
  const raw =
    typeof env?.[DATASET_SOURCE_ENV] === "string"
      ? env[DATASET_SOURCE_ENV].trim().toLowerCase()
      : "";
  if (!raw || raw === "db") return "db";
  if (raw === "jsonl") {
    throw new Error(
      `${DATASET_SOURCE_ENV}=jsonl 已移除：JSONL 仅用于导入/导出，` +
        "评测运行只读已发布数据集版本；如需离线复现请显式启用 EVAL_OFFLINE=1 并先准备缓存",
    );
  }
  throw new Error(
    `不支持的 ${DATASET_SOURCE_ENV}=${raw}：只支持省略或 db；JSONL 仅用于导入/导出`,
  );
}

/** 数据集名：显式 env 优先，默认与导入脚本一致。 */
export function resolveDatasetName(env = process.env) {
  const raw =
    typeof env?.[DATASET_NAME_ENV] === "string" ? env[DATASET_NAME_ENV].trim() : "";
  return raw || DEFAULT_DATASET_NAME;
}

/** 钉住的已发布版本 id：显式 env 优先，未设置则取 active 版本。 */
export function resolveDatasetVersionId(env = process.env) {
  for (const key of [DATASET_VERSION_ENV, "EVAL_VERSION_ID"]) {
    const raw = typeof env?.[key] === "string" ? env[key].trim() : "";
    if (raw) return raw;
  }
  return undefined;
}

/** 是否显式启用离线缓存模式（EVAL_OFFLINE=1/true/yes）。 */
export function resolveOfflineMode(env = process.env) {
  const raw =
    typeof env?.[OFFLINE_ENV] === "string"
      ? env[OFFLINE_ENV].trim().toLowerCase()
      : "";
  return raw === "1" || raw === "true" || raw === "yes";
}

/** 可选缓存目录覆盖（默认 tools/eval/.runtime/datasets）。 */
export function resolveCacheRoot(env = process.env) {
  const raw =
    typeof env?.[CACHE_DIR_ENV] === "string" ? env[CACHE_DIR_ENV].trim() : "";
  return raw || undefined;
}

function takeOptionValue(argv, index, flag) {
  const arg = argv[index];
  const eq = arg.indexOf("=");
  if (eq >= 0) return { value: arg.slice(eq + 1), consumed: 0 };
  const next = argv[index + 1];
  if (next === undefined) {
    throw new Error(`${flag} 需要一个值`);
  }
  return { value: next, consumed: 1 };
}

/** 统一 CLI 参数：--dataset、--version-id、--offline。 */
export function parseDatasetArgs(argv = []) {
  const args = { dataset: undefined, versionId: undefined, offline: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index] ?? "");
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    if (flag === "--dataset") {
      const { value, consumed } = takeOptionValue(argv, index, flag);
      args.dataset = value;
      index += consumed;
    } else if (flag === "--version-id") {
      const { value, consumed } = takeOptionValue(argv, index, flag);
      args.versionId = value;
      index += consumed;
    } else if (flag === "--offline") {
      if (eq >= 0) {
        const value = arg.slice(eq + 1).trim().toLowerCase();
        args.offline = value === "1" || value === "true" || value === "yes";
      } else {
        args.offline = true;
      }
    }
  }
  return args;
}

/** 把解析出的 CLI 参数映射回 env，供只读 env 的入口复用。 */
export function applyDatasetArgsToEnv(env = process.env, args = {}) {
  const next = { ...(env ?? {}) };
  if (typeof args.dataset === "string" && args.dataset.trim()) {
    next[DATASET_NAME_ENV] = args.dataset.trim();
  }
  if (typeof args.versionId === "string" && args.versionId.trim()) {
    next[DATASET_VERSION_ENV] = args.versionId.trim();
  }
  if (args.offline) {
    next[OFFLINE_ENV] = "1";
  }
  return next;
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
    row?.id ||
    row?.caseId;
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
  const requiredFacts = Array.isArray(row?.requiredFacts)
    ? row.requiredFacts
    : null;
  return {
    id,
    query: typeof row?.question === "string" ? row.question : "",
    expectedDocIds,
    expectedAnswer,
    requiredFacts,
    domain: typeof meta.domain === "string" ? meta.domain : "unknown",
    lang: typeof meta.lang === "string" ? meta.lang : "mixed",
    sourceType: typeof meta.sourceType === "string" ? meta.sourceType : "golden",
    file: typeof meta.goldenFile === "string" ? meta.goldenFile : "db",
  };
}

/**
 * 运行钉版本（I2）：解析已发布数据集版本与内置映射激活版本。
 *
 * 规则：
 * - 数据集不存在 → 明确报错（先去管理端创建/导入并发布）；
 * - 复用缓存已解析的 pinnedVersion（本次运行全程钉住该版本）；
 * - 否则查询 active 已发布版本；没有 active 版本直接报错，不自动发布；
 * - 内置映射缺失 → 明确报错（服务端启动会种子）；
 * - 映射没有激活版本 → 激活最新版本（只切指针）。
 */
export async function resolveRunVersionIds(
  admin,
  { datasetName = DEFAULT_DATASET_NAME, pinnedVersion = null, logger = console } = {},
) {
  const datasets = await admin.listEvalDatasets();
  const list = Array.isArray(datasets) ? datasets : [];
  const dataset =
    (pinnedVersion?.datasetId
      ? list.find((item) => item?.id === pinnedVersion.datasetId)
      : null) ??
    list.find((item) => item?.name === datasetName || item?.id === datasetName);
  if (!dataset) {
    throw new Error(
      `dataset ${datasetName} not found; ` +
        "请先在管理端创建/导入数据集并发布版本（运行必须钉住已发布版本）",
    );
  }

  let datasetVersion = null;
  if (pinnedVersion?.versionId) {
    datasetVersion = {
      id: pinnedVersion.versionId,
      version: pinnedVersion.version ?? null,
      contentHash: pinnedVersion.contentHash ?? null,
    };
  } else {
    try {
      datasetVersion = await admin.getActiveEvalDatasetVersion(dataset.id);
    } catch {
      datasetVersion = null;
    }
    if (!datasetVersion?.id) {
      throw new Error(
        `数据集 ${datasetName} 尚无已发布 active 版本；` +
          "请先在管理端发布版本，或使用 --version-id 指定已发布版本",
      );
    }
  }
  if (!datasetVersion?.id) {
    throw new Error(`dataset ${datasetName} version resolution returned no id`);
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

function toRequest(api, request) {
  if (typeof request === "function") return request;
  if (api && typeof api.request === "function") {
    return (route, options) => api.request(route, options);
  }
  return undefined;
}

async function readCachedDataset({
  api,
  request,
  datasetName,
  versionId,
  offline = false,
  cacheRoot,
  pageSize,
  env,
  logger,
} = {}) {
  if (env) assertDatasetSourceEnv(env);
  const effectiveName = datasetName ?? resolveDatasetName(env ?? {});
  const effectiveVersionId = versionId ?? resolveDatasetVersionId(env ?? {});
  const effectiveOffline = Boolean(offline) || resolveOfflineMode(env ?? {});
  const effectiveCacheRoot = cacheRoot ?? resolveCacheRoot(env ?? {});
  const req = toRequest(api, request);
  const cached = await loadCachedDataset({
    ...(req ? { request: req } : {}),
    dataset: effectiveName,
    versionId: effectiveVersionId,
    offline: effectiveOffline,
    ...(effectiveCacheRoot !== undefined ? { cacheRoot: effectiveCacheRoot } : {}),
    ...(pageSize !== undefined ? { pageSize } : {}),
  });
  return cached;
}

/** 通过共享缓存分页读取已发布版本的全部原始用例行。 */
export async function fetchDatasetCases(api, options = {}) {
  const cached = await readCachedDataset({
    ...options,
    api,
    request: options.request ?? toRequest(api),
  });
  return cached.cases;
}

/**
 * 按共享缓存取数据集并映射为 e2e 用例形状。
 * @returns {Promise<{
 *   source: "db",
 *   offline: boolean,
 *   items: object[],
 *   cases: object[],
 *   provenance: {datasetId:string,datasetName:string,versionId:string,version:number,contentHash:string,offline:boolean},
 *   meta: object,
 *   path: string
 * }>}
 */
export async function loadDataset({
  api,
  request,
  datasetName,
  versionId,
  offline = false,
  cacheRoot,
  pageSize,
  env,
  logger = console,
} = {}) {
  const cached = await readCachedDataset({
    api,
    request,
    datasetName,
    versionId,
    offline,
    cacheRoot,
    pageSize,
    env,
    logger,
  });
  return {
    source: "db",
    offline: cached.offline,
    items: cached.cases.map(mapDbCaseToGoldenItem),
    cases: cached.cases,
    provenance: cached.provenance,
    meta: cached.meta,
    path: cached.path,
  };
}

/** 报告 meta 的数据集 provenance 字段（统一记录版本与离线状态）。 */
export function buildDatasetReportFields({ dataset, runVersions = null } = {}) {
  const provenance = dataset?.provenance ?? null;
  const offline = Boolean(provenance?.offline ?? dataset?.offline);
  return {
    datasetSource: "db",
    datasetProvenance: {
      datasetId: provenance?.datasetId ?? null,
      datasetName: provenance?.datasetName ?? dataset?.meta?.name ?? null,
      versionId: provenance?.versionId ?? runVersions?.datasetVersionId ?? null,
      version: provenance?.version ?? runVersions?.datasetVersion ?? null,
      contentHash: provenance?.contentHash ?? null,
      offline,
    },
    datasetVersionId:
      provenance?.versionId ?? runVersions?.datasetVersionId ?? null,
    datasetVersion:
      provenance?.version ?? runVersions?.datasetVersion ?? null,
    datasetContentHash: provenance?.contentHash ?? null,
    datasetOffline: offline,
  };
}

/**
 * 数据集指纹片段：用载入用例的规范化逐行 JSON，内容变了指纹才会变。
 */
export function buildGoldenFingerprintParts({ items = [] } = {}) {
  return [
    `db:${items
      .map((item) =>
        JSON.stringify({
          id: item.id,
          query: item.query,
          expectedDocIds: item.expectedDocIds ?? [],
          expectedAnswer: item.expectedAnswer ?? null,
          ...(Array.isArray(item.requiredFacts) && item.requiredFacts.length > 0
            ? { requiredFacts: item.requiredFacts }
            : {}),
          domain: item.domain,
          lang: item.lang,
          sourceType: item.sourceType,
        }),
      )
      .join("\n")}`,
  ];
}
