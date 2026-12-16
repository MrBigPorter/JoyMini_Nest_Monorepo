/**
 * 把 golden JSONL（导出备份或外部迁移文件）幂等导入 DB 数据集。
 *
 * 用法：
 *   node tools/eval/e2e/import-golden.mjs --file /tmp/golden-export.jsonl
 *   EVAL_GOLDEN_DATASET=golden-kb E2E_API_BASE_URL=http://localhost:3000/api \
 *     node tools/eval/e2e/import-golden.mjs --file /tmp/golden-export.jsonl
 *
 * 仓库运行目录的在用题集 JSONL 已删除，因此 CLI 必须显式指定 `--file`。
 *
 * 行为：
 *   - 数据集不存在时按 golden 输入 schema 创建（question 必填，answer/expectedAnswer 可选）；
 *   - externalKey = `knowledge:<golden id>`，重导按它去重；
 *   - 每批 100 条（服务端批次上限），汇总新增/跳过/失败。
 *
 * 令牌走 admin.mjs 的解析顺序（E2E_ADMIN_TOKEN → test-login → 容器内签发），
 * 任何路径都不打印令牌。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfig } from "./config.mjs";
import { parseGoldenLines } from "./cases.mjs";
import { createAdminApi } from "./admin.mjs";

/** 服务端单批上限，与 EVAL_CASE_LIMITS.caseBatch 一致。 */
export const IMPORT_BATCH_SIZE = 100;

/** 默认数据集名；与 harness 其它脚本区分开，避免误写入 e2e: 快照。 */
export const DEFAULT_DATASET_NAME = "golden-kb";

/** golden 行 → 导入 DTO；纯函数，便于单测。 */
export function buildImportPayload(items) {
  return items.map((item) => ({
    externalKey: `knowledge:${item.id}`,
    question: item.query,
    expected: item.expectedDocIds,
    expectedAnswer: item.expectedAnswer ?? undefined,
    metadata: {
      e2eCaseId: `knowledge:${item.id}`,
      domain: item.domain,
      lang: item.lang,
      sourceType: item.sourceType,
      goldenFile: item.file,
    },
  }));
}

/** 顺序切批；不改变行顺序，方便按 index 对回失败原因。 */
export function chunkPayload(rows, size = IMPORT_BATCH_SIZE) {
  const batches = [];
  for (let index = 0; index < rows.length; index += size) {
    batches.push(rows.slice(index, index + size));
  }
  return batches;
}

/**
 * golden 数据集 schema：只有题干必填。
 * golden 行本身没有历史回答；answer 声明为可选，避免被默认 schema 拒收。
 */
export const GOLDEN_INPUT_SCHEMA = Object.freeze({
  fields: {
    question: { type: "string", required: true, maxLength: 2000 },
    answer: { type: "string", maxLength: 8000 },
    expectedAnswer: { type: "string", maxLength: 4000 },
  },
});

async function ensureDataset(admin, name, logger) {
  const datasets = await admin.request("/v1/admin/ai-eval/datasets");
  const found = (Array.isArray(datasets) ? datasets : []).find(
    (item) => item.name === name,
  );
  if (found) {
    logger.log(`数据集已存在：${name}（${found.id}）`);
    return found.id;
  }
  const created = await admin.request("/v1/admin/ai-eval/datasets", {
    method: "POST",
    body: {
      name,
      description: "golden JSONL 的幂等导入（导出备份/外部迁移文件）",
      inputSchema: GOLDEN_INPUT_SCHEMA,
    },
  });
  logger.log(`已创建数据集：${name}（${created.id}）`);
  return created.id;
}

export async function importGolden(
  { datasetName = DEFAULT_DATASET_NAME, items } = {},
  { config = loadConfig(), logger = console, admin } = {},
) {
  if (!Array.isArray(items)) {
    throw new Error(
      "importGolden 需要显式传入 items；CLI 请用 --file 指定 golden JSONL",
    );
  }
  const api = admin ?? createAdminApi(config, { logger });
  const datasetId = await ensureDataset(api, datasetName, logger);
  const payload = buildImportPayload(items);
  const totals = { total: 0, created: 0, updated: 0, skipped: 0, failed: 0 };
  const failures = [];

  for (const batch of chunkPayload(payload)) {
    const result = await api.request(
      `/v1/admin/ai-eval/datasets/${encodeURIComponent(datasetId)}/import`,
      { method: "POST", body: { cases: batch } },
    );
    totals.total += result.total ?? batch.length;
    totals.created += result.created ?? 0;
    totals.updated += result.updated ?? 0;
    totals.skipped += result.skipped?.length ?? 0;
    totals.failed += result.failed?.length ?? 0;
    for (const failure of result.failed ?? []) {
      failures.push(failure);
    }
    logger.log(
      `批次完成：created=${result.created} updated=${result.updated} ` +
        `skipped=${result.skipped?.length ?? 0} failed=${result.failed?.length ?? 0}`,
    );
  }

  return { datasetId, datasetName, ...totals, failures };
}

export function parseImportArgs(argv = []) {
  const args = { file: null };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--file") args.file = argv[++index] ?? null;
  }
  return args;
}

export async function main(env = process.env, argv = process.argv.slice(2)) {
  const config = loadConfig(env);
  const datasetName = env.EVAL_GOLDEN_DATASET?.trim() || DEFAULT_DATASET_NAME;
  const { file } = parseImportArgs(argv);
  if (!file) {
    throw new Error(
      "缺少 --file：仓库在用题集 JSONL 已删除，请指定要导入的 golden JSONL 文件",
    );
  }
  const items = parseGoldenLines(fs.readFileSync(file, "utf8"), { file });
  const result = await importGolden({ datasetName, items }, { config });
  console.log(JSON.stringify(result, null, 2));
  if (result.failed > 0) {
    process.exitCode = 1;
  }
  return result;
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`失败：${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}
