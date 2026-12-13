-- eval-config-foundation: expand（只加表/加列，旧数据可读；幂等回填）

-- DropIndex
DROP INDEX "ai_eval_cases_dataset_id_idx";

-- AlterTable
ALTER TABLE "ai_eval_datasets" ADD COLUMN     "expected_output_schema" JSONB,
ADD COLUMN     "input_schema" JSONB;

-- AlterTable
ALTER TABLE "ai_eval_cases" ADD COLUMN     "deleted_at" TIMESTAMP(3),
ADD COLUMN     "expected_answer" TEXT,
ADD COLUMN     "external_key" VARCHAR(128),
ADD COLUMN     "is_deleted" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "valid_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "valid_to" TIMESTAMP(3),
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "ai_eval_case_versions" (
    "id" VARCHAR(32) NOT NULL,
    "case_id" VARCHAR(32) NOT NULL,
    "version" INTEGER NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "expect" JSONB NOT NULL,
    "tags" JSONB,
    "expected" JSONB,
    "expected_answer" TEXT,
    "metadata" JSONB,
    "valid_from" TIMESTAMP(3) NOT NULL,
    "valid_to" TIMESTAMP(3),
    "created_by" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_eval_case_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_evaluators" (
    "id" VARCHAR(32) NOT NULL,
    "key" VARCHAR(100) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" VARCHAR(1000),
    "source" VARCHAR(16) NOT NULL DEFAULT 'CUSTOM',
    "active_version_id" VARCHAR(32),
    "created_by" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "eval_evaluators_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_evaluator_versions" (
    "id" VARCHAR(32) NOT NULL,
    "evaluator_id" VARCHAR(32) NOT NULL,
    "version" INTEGER NOT NULL,
    "prompt_template" TEXT NOT NULL,
    "prompt_hash" VARCHAR(64) NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "vendor" VARCHAR(50) NOT NULL,
    "model_params" JSONB,
    "output_definition" JSONB,
    "variable_mapping" JSONB,
    "is_deleted" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMP(3),
    "created_by" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eval_evaluator_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_rules" (
    "id" VARCHAR(32) NOT NULL,
    "rule_key" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "target_object" VARCHAR(32) NOT NULL,
    "filter" JSONB,
    "sampling" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "delay_ms" INTEGER NOT NULL DEFAULT 0,
    "is_deleted" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMP(3),
    "created_by" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eval_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_rule_evaluator_assignments" (
    "id" VARCHAR(32) NOT NULL,
    "rule_id" VARCHAR(32) NOT NULL,
    "evaluator_version_id" VARCHAR(32) NOT NULL,
    "enabled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disabled_at" TIMESTAMP(3),
    "created_by" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eval_rule_evaluator_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_scores" (
    "id" VARCHAR(32) NOT NULL,
    "run_id" VARCHAR(32) NOT NULL,
    "case_id" VARCHAR(32) NOT NULL,
    "evaluator_version_id" VARCHAR(32) NOT NULL,
    "rule_id" VARCHAR(32),
    "assignment_id" VARCHAR(32),
    "score_type" VARCHAR(16) NOT NULL,
    "value" DOUBLE PRECISION,
    "boolean_value" BOOLEAN,
    "category" VARCHAR(100),
    "reason" TEXT NOT NULL DEFAULT '',
    "raw_output" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eval_scores_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_eval_case_versions_case_id_valid_from_idx" ON "ai_eval_case_versions"("case_id", "valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "ai_eval_case_versions_case_id_version_key" ON "ai_eval_case_versions"("case_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "eval_evaluators_key_key" ON "eval_evaluators"("key");

-- CreateIndex
CREATE UNIQUE INDEX "eval_evaluators_active_version_id_key" ON "eval_evaluators"("active_version_id");

-- CreateIndex
CREATE INDEX "eval_evaluator_versions_evaluator_id_is_deleted_idx" ON "eval_evaluator_versions"("evaluator_id", "is_deleted");

-- CreateIndex
CREATE UNIQUE INDEX "eval_evaluator_versions_evaluator_id_version_key" ON "eval_evaluator_versions"("evaluator_id", "version");

-- CreateIndex
CREATE INDEX "eval_rules_rule_key_is_deleted_idx" ON "eval_rules"("rule_key", "is_deleted");

-- CreateIndex
CREATE UNIQUE INDEX "eval_rules_rule_key_version_key" ON "eval_rules"("rule_key", "version");

-- CreateIndex
CREATE INDEX "eval_rule_evaluator_assignments_evaluator_version_id_idx" ON "eval_rule_evaluator_assignments"("evaluator_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "eval_rule_evaluator_assignments_rule_id_evaluator_version_i_key" ON "eval_rule_evaluator_assignments"("rule_id", "evaluator_version_id");

-- CreateIndex
CREATE INDEX "eval_scores_case_id_idx" ON "eval_scores"("case_id");

-- CreateIndex
CREATE INDEX "eval_scores_evaluator_version_id_idx" ON "eval_scores"("evaluator_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "eval_scores_run_id_case_id_evaluator_version_id_key" ON "eval_scores"("run_id", "case_id", "evaluator_version_id");

-- CreateIndex
CREATE INDEX "ai_eval_cases_dataset_id_is_deleted_idx" ON "ai_eval_cases"("dataset_id", "is_deleted");

-- CreateIndex
CREATE UNIQUE INDEX "ai_eval_cases_dataset_id_external_key_key" ON "ai_eval_cases"("dataset_id", "external_key");

-- AddForeignKey
ALTER TABLE "ai_eval_case_versions" ADD CONSTRAINT "ai_eval_case_versions_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "ai_eval_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_evaluators" ADD CONSTRAINT "eval_evaluators_active_version_id_fkey" FOREIGN KEY ("active_version_id") REFERENCES "eval_evaluator_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_evaluator_versions" ADD CONSTRAINT "eval_evaluator_versions_evaluator_id_fkey" FOREIGN KEY ("evaluator_id") REFERENCES "eval_evaluators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_rule_evaluator_assignments" ADD CONSTRAINT "eval_rule_evaluator_assignments_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "eval_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_rule_evaluator_assignments" ADD CONSTRAINT "eval_rule_evaluator_assignments_evaluator_version_id_fkey" FOREIGN KEY ("evaluator_version_id") REFERENCES "eval_evaluator_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_scores" ADD CONSTRAINT "eval_scores_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "ai_eval_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_scores" ADD CONSTRAINT "eval_scores_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "ai_eval_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_scores" ADD CONSTRAINT "eval_scores_evaluator_version_id_fkey" FOREIGN KEY ("evaluator_version_id") REFERENCES "eval_evaluator_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_scores" ADD CONSTRAINT "eval_scores_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "eval_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_scores" ADD CONSTRAINT "eval_scores_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "eval_rule_evaluator_assignments"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- 回填：harness 导入的用例以 metadata.e2eCaseId 作为稳定业务标识（去重键）
UPDATE "ai_eval_cases"
SET "external_key" = "metadata"->>'e2eCaseId'
WHERE "external_key" IS NULL
  AND "metadata" IS NOT NULL
  AND "metadata"->>'e2eCaseId' IS NOT NULL
  AND "metadata"->>'e2eCaseId' <> '';

-- 回填：每个现有用例生成不可变的 v1 历史行（重复执行安全）
INSERT INTO "ai_eval_case_versions" (
  "id", "case_id", "version", "question", "answer", "expect", "tags",
  "expected", "expected_answer", "metadata", "valid_from", "valid_to", "created_by", "created_at"
)
SELECT
  md5(random()::text || clock_timestamp()::text)::varchar(32),
  "id", 1, "question", "answer", "expect", "tags",
  "expected", "expected_answer", "metadata", "created_at", NULL, NULL, "created_at"
FROM "ai_eval_cases"
ON CONFLICT ("case_id", "version") DO NOTHING;
