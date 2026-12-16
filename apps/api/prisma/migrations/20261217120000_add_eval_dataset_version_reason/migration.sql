-- 数据集版本发布原因：可空；历史版本保持 NULL，通过审计回查。
ALTER TABLE "eval_dataset_versions" ADD COLUMN "reason" VARCHAR(500);
