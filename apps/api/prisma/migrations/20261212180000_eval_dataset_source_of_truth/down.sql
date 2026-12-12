-- eval-dataset-source-of-truth: down（仅删除本轮新增表/列；ai_eval_cases 与历史 run 数据不动）
-- 用法：在目标库按序执行本文件；Prisma 不会自动执行它。

ALTER TABLE "ai_eval_runs"
  DROP CONSTRAINT IF EXISTS "ai_eval_runs_variable_mapping_version_id_fkey",
  DROP CONSTRAINT IF EXISTS "ai_eval_runs_dataset_version_id_fkey";

DROP INDEX IF EXISTS "ai_eval_runs_variable_mapping_version_id_idx";
DROP INDEX IF EXISTS "ai_eval_runs_dataset_version_id_idx";

ALTER TABLE "ai_eval_runs"
  DROP COLUMN IF EXISTS "variable_mapping_version_id",
  DROP COLUMN IF EXISTS "dataset_version_id";

ALTER TABLE "ai_eval_datasets" DROP CONSTRAINT IF EXISTS "ai_eval_datasets_active_version_id_fkey";
DROP INDEX IF EXISTS "ai_eval_datasets_active_version_id_key";
ALTER TABLE "ai_eval_datasets" DROP COLUMN IF EXISTS "active_version_id";

DROP TABLE IF EXISTS "eval_dataset_versions";

ALTER TABLE "eval_variable_mappings" DROP CONSTRAINT IF EXISTS "eval_variable_mappings_active_version_id_fkey";

DROP TABLE IF EXISTS "eval_variable_mapping_versions";
DROP TABLE IF EXISTS "eval_variable_mappings";
