-- eval-config-foundation: down（回滚到迁移前；仅删除新增表/列，历史 run/result 不动）
-- 用法：在目标库按序执行本文件；Prisma 不会自动执行它。

DROP TABLE IF EXISTS "eval_scores";
DROP TABLE IF EXISTS "eval_rule_evaluator_assignments";
DROP TABLE IF EXISTS "eval_rules";

ALTER TABLE "eval_evaluators" DROP CONSTRAINT IF EXISTS "eval_evaluators_active_version_id_fkey";
-- 版本表先删（它引用 evaluators），再删 evaluators
DROP TABLE IF EXISTS "eval_evaluator_versions";
DROP TABLE IF EXISTS "eval_evaluators";

DROP TABLE IF EXISTS "ai_eval_case_versions";

DROP INDEX IF EXISTS "ai_eval_cases_dataset_id_external_key_key";
DROP INDEX IF EXISTS "ai_eval_cases_dataset_id_is_deleted_idx";

ALTER TABLE "ai_eval_cases"
  DROP COLUMN IF EXISTS "deleted_at",
  DROP COLUMN IF EXISTS "expected_answer",
  DROP COLUMN IF EXISTS "external_key",
  DROP COLUMN IF EXISTS "is_deleted",
  DROP COLUMN IF EXISTS "valid_from",
  DROP COLUMN IF EXISTS "valid_to",
  DROP COLUMN IF EXISTS "version";

CREATE INDEX IF NOT EXISTS "ai_eval_cases_dataset_id_idx" ON "ai_eval_cases"("dataset_id");

ALTER TABLE "ai_eval_datasets"
  DROP COLUMN IF EXISTS "expected_output_schema",
  DROP COLUMN IF EXISTS "input_schema";
