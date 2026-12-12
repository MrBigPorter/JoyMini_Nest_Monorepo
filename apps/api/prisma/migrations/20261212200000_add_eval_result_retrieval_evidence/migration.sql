-- eval 结果保存检索证据：只加可空列，历史行保持 NULL，不改写任何既有数据。
-- 存量行语义 = 「当时未记录」，与「检索了但 0 命中」区分由新写入行承担。

ALTER TABLE "ai_eval_results" ADD COLUMN "retrieval_evidence" JSONB;
