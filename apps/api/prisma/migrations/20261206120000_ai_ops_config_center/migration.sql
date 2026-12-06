-- CreateTable
CREATE TABLE "ai_config_items" (
    "key" VARCHAR(100) NOT NULL,
    "value" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_by" VARCHAR(32),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_config_items_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "ai_config_versions" (
    "id" VARCHAR(32) NOT NULL,
    "key" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL,
    "value" JSONB NOT NULL,
    "change_type" VARCHAR(16) NOT NULL,
    "restored_from_version" INTEGER,
    "reason" VARCHAR(500),
    "actor_id" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_config_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_config_versions_key_version_key" ON "ai_config_versions"("key", "version");

-- CreateIndex
CREATE INDEX "ai_config_versions_key_created_at_idx" ON "ai_config_versions"("key", "created_at");
