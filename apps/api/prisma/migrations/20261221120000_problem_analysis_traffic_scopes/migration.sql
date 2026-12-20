-- 问题分析流量范围：business（默认，历史行全部归入）/ acceptance / all。
-- 加列使用 DEFAULT 'business'，PostgreSQL 会自动为历史行提供默认值并保持 NOT NULL。
ALTER TABLE "ai_analysis_runs" ADD COLUMN "traffic_scope" VARCHAR(16) NOT NULL DEFAULT 'business';
ALTER TABLE "ai_problem_events" ADD COLUMN "traffic_scope" VARCHAR(16) NOT NULL DEFAULT 'business';
ALTER TABLE "ai_metric_windows" ADD COLUMN "traffic_scope" VARCHAR(16) NOT NULL DEFAULT 'business';
ALTER TABLE "ai_problem_clusters" ADD COLUMN "traffic_scope" VARCHAR(16) NOT NULL DEFAULT 'business';

-- 旧唯一键不包含范围，替换为范围感知唯一键。
DROP INDEX "ai_analysis_runs_job_type_window_start_key";
DROP INDEX "ai_problem_events_type_source_id_key";
DROP INDEX "ai_metric_windows_window_start_window_type_metric_dimension_key";
DROP INDEX "ai_problem_clusters_signature_key";

CREATE UNIQUE INDEX "ai_analysis_runs_job_window_scope_key"
  ON "ai_analysis_runs" ("job_type", "window_start", "traffic_scope");
CREATE UNIQUE INDEX "ai_problem_events_scope_type_source_key"
  ON "ai_problem_events" ("traffic_scope", "type", "source_id");
CREATE UNIQUE INDEX "ai_metric_windows_scope_metric_key"
  ON "ai_metric_windows" ("window_start", "window_type", "traffic_scope", "metric", "dimension", "dimension_value");
CREATE UNIQUE INDEX "ai_problem_clusters_scope_signature_key"
  ON "ai_problem_clusters" ("traffic_scope", "signature");

-- 按范围查询的辅助索引。
CREATE INDEX "ai_problem_events_window_scope_idx"
  ON "ai_problem_events" ("window_start", "traffic_scope");
CREATE INDEX "ai_metric_windows_window_scope_idx"
  ON "ai_metric_windows" ("window_start", "traffic_scope");
CREATE INDEX "ai_analysis_runs_scope_status_window_idx"
  ON "ai_analysis_runs" ("traffic_scope", "status", "window_start");
CREATE INDEX "ai_problem_clusters_scope_status_seen_idx"
  ON "ai_problem_clusters" ("traffic_scope", "status", "last_seen_at");

-- 回滚提示：先清理 traffic_scope <> 'business' 的行，再恢复旧唯一键：
-- DROP INDEX 新索引；ADD UNIQUE INDEX 旧名称；DROP COLUMN traffic_scope。
