-- 回滚：移除数据集治理元数据列。
ALTER TABLE "ai_eval_datasets" DROP COLUMN IF EXISTS "metadata";
