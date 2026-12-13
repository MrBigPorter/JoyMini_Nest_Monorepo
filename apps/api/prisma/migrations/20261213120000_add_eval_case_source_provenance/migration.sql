-- expand-only：校准样本记录来源会话与轮次，供样本级校准配对。
-- 历史导入/手工用例保持 NULL，不改写、不回填。

ALTER TABLE "ai_eval_cases" ADD COLUMN "source_conversation_id" VARCHAR(32);
ALTER TABLE "ai_eval_cases" ADD COLUMN "source_turn" INTEGER;

CREATE INDEX "ai_eval_cases_source_conversation_id_source_turn_idx"
  ON "ai_eval_cases"("source_conversation_id", "source_turn");
