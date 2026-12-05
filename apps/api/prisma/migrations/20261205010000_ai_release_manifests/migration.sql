-- 发布版本清单：一次发布绑定的 codeSha / kbVer / promptVer / indexVer。
-- 手写迁移：本仓库历史 schema 与本地库存在漂移，统一用 migrate deploy 应用本文件。
-- 本迁移只新增表与索引，不修改任何既有对象。

CREATE TABLE "ai_release_manifests" (
    "id" VARCHAR(32) NOT NULL,
    "env" VARCHAR(16) NOT NULL,
    "code_sha" VARCHAR(64) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'COMPLETE',
    "kb_ver" VARCHAR(64),
    "prompt_ver" VARCHAR(64),
    "index_ver" VARCHAR(64),
    "source_run_id" VARCHAR(32),
    "missing" JSONB,
    "history" JSONB,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_release_manifests_pkey" PRIMARY KEY ("id")
);

-- 幂等键：同一环境同一 codeSha 只允许一份当前清单。
CREATE UNIQUE INDEX "ai_release_manifests_env_code_sha_key" ON "ai_release_manifests"("env", "code_sha");
