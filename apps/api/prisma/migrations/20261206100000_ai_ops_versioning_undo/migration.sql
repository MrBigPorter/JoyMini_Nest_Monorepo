-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN     "recalled_at" TIMESTAMP(3),
ADD COLUMN     "recalled_by" VARCHAR(32),
ADD COLUMN     "recalled_content" TEXT;

-- AlterTable
ALTER TABLE "intent_example_configs" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "intent_example_versions" (
    "id" VARCHAR(32) NOT NULL,
    "domain" VARCHAR(32) NOT NULL,
    "version" INTEGER NOT NULL,
    "sentences" TEXT NOT NULL,
    "config_hash" VARCHAR(64) NOT NULL,
    "mode" VARCHAR(16) NOT NULL,
    "source" VARCHAR(32),
    "candidate_id" VARCHAR(32),
    "actor_id" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "intent_example_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_document_versions" (
    "id" VARCHAR(32) NOT NULL,
    "document_id" VARCHAR(32) NOT NULL,
    "version" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "content_hash" VARCHAR(64) NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "domain" VARCHAR(50) NOT NULL,
    "locale" VARCHAR(10) NOT NULL,
    "keywords" VARCHAR(100)[],
    "content_type" VARCHAR(30) NOT NULL,
    "priority" VARCHAR(5) NOT NULL,
    "source" VARCHAR(20) NOT NULL,
    "restored_from_version" INTEGER,
    "created_by" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_document_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "intent_example_versions_domain_created_at_idx" ON "intent_example_versions"("domain", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "intent_example_versions_domain_version_key" ON "intent_example_versions"("domain", "version");

-- CreateIndex
CREATE INDEX "knowledge_document_versions_document_id_created_at_idx" ON "knowledge_document_versions"("document_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_document_versions_document_id_version_key" ON "knowledge_document_versions"("document_id", "version");

-- AddForeignKey
ALTER TABLE "knowledge_document_versions" ADD CONSTRAINT "knowledge_document_versions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "knowledge_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
