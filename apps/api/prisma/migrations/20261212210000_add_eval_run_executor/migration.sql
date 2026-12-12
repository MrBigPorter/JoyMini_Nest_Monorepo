-- 评测 run 记录执行者指纹：只加可空列，历史行保持 NULL，不改写任何既有数据。
-- 存量行语义 = 「当时未记录执行者」，由真实消费 job 的进程在 executeRun 开始时写入。

ALTER TABLE "ai_eval_runs" ADD COLUMN "executor" JSONB;
