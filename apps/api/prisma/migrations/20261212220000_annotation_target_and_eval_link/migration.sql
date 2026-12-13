-- expand-only：标注目标类型与会话外键、会话侧评测运行关联。
-- 历史 worksheet 行 target_type 保持 NULL，不回填、不改写；旧唯一键继续服务运行标注。

ALTER TABLE "ai_eval_annotations" ADD COLUMN "target_type" VARCHAR(16);
ALTER TABLE "ai_eval_annotations" ADD COLUMN "conversation_id" VARCHAR(32);
ALTER TABLE "ai_eval_annotations" ALTER COLUMN "run_id" DROP NOT NULL;
ALTER TABLE "ai_eval_annotations" ALTER COLUMN "case_id" DROP NOT NULL;

CREATE UNIQUE INDEX "uniq_ai_eval_annotation_target_conversation"
  ON "ai_eval_annotations"("target_type", "conversation_id", "turn", "labeler_id");
CREATE INDEX "idx_annotation_conversation"
  ON "ai_eval_annotations"("conversation_id", "turn");

ALTER TABLE "Conversation" ADD COLUMN "eval_run_id" VARCHAR(32);
ALTER TABLE "Conversation" ADD COLUMN "eval_case_id" VARCHAR(64);
CREATE INDEX "idx_conv_eval_run" ON "Conversation"("eval_run_id");
CREATE INDEX "idx_conv_eval_case" ON "Conversation"("eval_case_id");
