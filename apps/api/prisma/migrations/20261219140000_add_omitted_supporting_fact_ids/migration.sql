-- 判官尝试留痕：correctness-v5 输出的可选事实遗漏（仅新列、可空）
ALTER TABLE "ai_eval_judge_attempts" ADD COLUMN "omitted_supporting_fact_ids" JSONB;
