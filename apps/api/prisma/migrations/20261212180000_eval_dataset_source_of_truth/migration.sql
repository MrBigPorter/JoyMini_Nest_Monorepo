-- eval-dataset-source-of-truth: expand（新增三张表 + 两个可空列；旧数据可读，不重写历史运行）

-- CreateTable
CREATE TABLE "eval_dataset_versions" (
    "id" VARCHAR(32) NOT NULL,
    "dataset_id" VARCHAR(32) NOT NULL,
    "version" INTEGER NOT NULL,
    "content_hash" VARCHAR(64) NOT NULL,
    "cases" JSONB NOT NULL,
    "created_by" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eval_dataset_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_variable_mappings" (
    "id" VARCHAR(32) NOT NULL,
    "key" VARCHAR(100) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" VARCHAR(1000),
    "source" VARCHAR(16) NOT NULL DEFAULT 'CUSTOM',
    "active_version_id" VARCHAR(32),
    "created_by" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "eval_variable_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_variable_mapping_versions" (
    "id" VARCHAR(32) NOT NULL,
    "mapping_id" VARCHAR(32) NOT NULL,
    "version" INTEGER NOT NULL,
    "mapping" JSONB NOT NULL,
    "mapping_hash" VARCHAR(64) NOT NULL,
    "created_by" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eval_variable_mapping_versions_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "ai_eval_datasets" ADD COLUMN "active_version_id" VARCHAR(32);

-- AlterTable
ALTER TABLE "ai_eval_runs" ADD COLUMN "dataset_version_id" VARCHAR(32),
ADD COLUMN "variable_mapping_version_id" VARCHAR(32);

-- CreateIndex
CREATE UNIQUE INDEX "eval_dataset_versions_dataset_id_version_key" ON "eval_dataset_versions"("dataset_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "eval_dataset_versions_dataset_id_content_hash_key" ON "eval_dataset_versions"("dataset_id", "content_hash");

-- CreateIndex
CREATE UNIQUE INDEX "eval_variable_mappings_key_key" ON "eval_variable_mappings"("key");

-- CreateIndex
CREATE UNIQUE INDEX "eval_variable_mappings_active_version_id_key" ON "eval_variable_mappings"("active_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "eval_variable_mapping_versions_mapping_id_version_key" ON "eval_variable_mapping_versions"("mapping_id", "version");

-- CreateIndex
CREATE INDEX "eval_variable_mapping_versions_mapping_id_idx" ON "eval_variable_mapping_versions"("mapping_id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_eval_datasets_active_version_id_key" ON "ai_eval_datasets"("active_version_id");

-- CreateIndex
CREATE INDEX "ai_eval_runs_dataset_version_id_idx" ON "ai_eval_runs"("dataset_version_id");

-- CreateIndex
CREATE INDEX "ai_eval_runs_variable_mapping_version_id_idx" ON "ai_eval_runs"("variable_mapping_version_id");

-- AddForeignKey
ALTER TABLE "eval_dataset_versions" ADD CONSTRAINT "eval_dataset_versions_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "ai_eval_datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_eval_datasets" ADD CONSTRAINT "ai_eval_datasets_active_version_id_fkey" FOREIGN KEY ("active_version_id") REFERENCES "eval_dataset_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_variable_mappings" ADD CONSTRAINT "eval_variable_mappings_active_version_id_fkey" FOREIGN KEY ("active_version_id") REFERENCES "eval_variable_mapping_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_variable_mapping_versions" ADD CONSTRAINT "eval_variable_mapping_versions_mapping_id_fkey" FOREIGN KEY ("mapping_id") REFERENCES "eval_variable_mappings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_eval_runs" ADD CONSTRAINT "ai_eval_runs_dataset_version_id_fkey" FOREIGN KEY ("dataset_version_id") REFERENCES "eval_dataset_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_eval_runs" ADD CONSTRAINT "ai_eval_runs_variable_mapping_version_id_fkey" FOREIGN KEY ("variable_mapping_version_id") REFERENCES "eval_variable_mapping_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
