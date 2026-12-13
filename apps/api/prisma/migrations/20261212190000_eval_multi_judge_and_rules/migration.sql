-- eval-multi-judge-and-rules: 扩展分数唯一键（历史行回填空串，不重写分数内容）
-- 旧三元组唯一索引会阻止「同一判官版本被两条规则指派」写入两条分数，
-- 因此必须与新增列同批切换：先回填，再建新索引，最后删旧索引。

ALTER TABLE "eval_scores" ADD COLUMN "assignment_key" VARCHAR(32) NOT NULL DEFAULT '';

-- 历史行缺指派：回填空串，使唯一约束覆盖「单判官旧路径」与「多指派新路径」两种形态。
UPDATE "eval_scores" SET "assignment_key" = '' WHERE "assignment_key" IS NULL OR "assignment_key" = '';

CREATE UNIQUE INDEX "eval_scores_run_case_version_assignment_key" ON "eval_scores"("run_id", "case_id", "evaluator_version_id", "assignment_key");

DROP INDEX "eval_scores_run_id_case_id_evaluator_version_id_key";
