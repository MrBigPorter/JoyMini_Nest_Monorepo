-- 管理端一键触发知识库回归的请求表。
-- 手写迁移：本仓库历史 schema 与本地库存在漂移，prisma migrate dev 会连带改写
-- 既有列并删除 checkpoint 表，因此统一用 migrate deploy 应用本文件。
-- 本迁移只新增表与索引，不修改任何既有对象。

CREATE TABLE "eval_trigger_requests" (
    "id" VARCHAR(32) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    "scope" VARCHAR(8) NOT NULL DEFAULT 'subset',
    "doc_ids" TEXT[],
    "base_run_id" VARCHAR(32) NOT NULL,
    "kinds" TEXT[],
    "target_api_base_url" VARCHAR(255) NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "requested_by" VARCHAR(32) NOT NULL,
    "github_run_id" VARCHAR(32),
    "github_run_url" TEXT,
    "error" VARCHAR(500),
    "active_key" VARCHAR(255),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatched_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "eval_trigger_requests_pkey" PRIMARY KEY ("id")
);

-- 在途锁：非空时等于目标 API 基址；终态必须置空，唯一约束即「同一目标同时只有一个在途」。
CREATE UNIQUE INDEX "eval_trigger_requests_active_key_key" ON "eval_trigger_requests"("active_key");

CREATE INDEX "eval_trigger_requests_target_api_base_url_created_at_idx" ON "eval_trigger_requests"("target_api_base_url", "created_at");

CREATE INDEX "eval_trigger_requests_status_created_at_idx" ON "eval_trigger_requests"("status", "created_at");
