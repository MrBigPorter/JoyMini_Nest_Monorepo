-- 数据集治理元数据：用途/状态/负责人/冻结/系统标记；历史数据集保持 NULL。
ALTER TABLE "ai_eval_datasets" ADD COLUMN "metadata" JSONB;
