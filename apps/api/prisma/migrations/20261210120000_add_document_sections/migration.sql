-- CreateTable
CREATE TABLE "document_sections" (
    "id" VARCHAR(32) NOT NULL,
    "document_id" VARCHAR(32) NOT NULL,
    "document_version" SMALLINT NOT NULL,
    "section_index" SMALLINT NOT NULL,
    "section_key" VARCHAR(1000) NOT NULL,
    "heading_path" VARCHAR(1000) NOT NULL,
    "heading_level" SMALLINT NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "content" TEXT NOT NULL,
    "content_hash" VARCHAR(64) NOT NULL,
    "token_count" SMALLINT NOT NULL,
    "summary" TEXT,
    "summary_hash" VARCHAR(64),
    "summary_embedding" vector(1024),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_sections_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "knowledge_documents"
    ADD COLUMN "source_format" VARCHAR(20),
    ADD COLUMN "mime_type" VARCHAR(100),
    ADD COLUMN "file_size" INTEGER,
    ADD COLUMN "page_count" SMALLINT,
    ADD COLUMN "parser" VARCHAR(50),
    ADD COLUMN "section_count" SMALLINT;

-- AlterTable
ALTER TABLE "document_chunks"
    ADD COLUMN "section_id" VARCHAR(32),
    ADD COLUMN "section_index" SMALLINT,
    ADD COLUMN "heading_path" VARCHAR(1000),
    ADD COLUMN "char_start" INTEGER,
    ADD COLUMN "char_end" INTEGER,
    ADD COLUMN "content_hash" VARCHAR(64);

-- CreateIndex
CREATE UNIQUE INDEX "uk_document_sections_doc_version_index" ON "document_sections"("document_id", "document_version", "section_index");

-- CreateIndex
CREATE INDEX "idx_document_sections_doc_version" ON "document_sections"("document_id", "document_version");

-- CreateIndex
CREATE INDEX "idx_document_sections_doc_key" ON "document_sections"("document_id", "section_key");

-- CreateIndex
CREATE INDEX "idx_document_chunks_doc_version" ON "document_chunks"("document_id", "document_version");

-- CreateIndex
CREATE INDEX "idx_document_chunks_section_id" ON "document_chunks"("section_id");

-- AddForeignKey
ALTER TABLE "document_sections" ADD CONSTRAINT "document_sections_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "knowledge_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_chunks" ADD CONSTRAINT "document_chunks_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "document_sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
