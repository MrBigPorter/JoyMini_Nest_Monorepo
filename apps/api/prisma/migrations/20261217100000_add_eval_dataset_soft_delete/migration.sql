-- 数据集软删除：可空时间与操作者；旧数据保持 NULL（未删除）。
ALTER TABLE "ai_eval_datasets" ADD COLUMN "deleted_at" TIMESTAMP(3);
ALTER TABLE "ai_eval_datasets" ADD COLUMN "deleted_by" VARCHAR(32);
