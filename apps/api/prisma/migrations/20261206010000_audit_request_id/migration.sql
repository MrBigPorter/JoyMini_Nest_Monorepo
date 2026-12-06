-- 治理审计：请求追踪 ID 与查询索引（纯增量，无回填）。
ALTER TABLE "admin_operation_logs" ADD COLUMN "request_id" VARCHAR(64);

CREATE INDEX "admin_operation_logs_module_created_at_idx" ON "admin_operation_logs"("module", "created_at");
CREATE INDEX "admin_operation_logs_action_created_at_idx" ON "admin_operation_logs"("action", "created_at");
CREATE INDEX "admin_operation_logs_admin_id_created_at_idx" ON "admin_operation_logs"("admin_id", "created_at");
