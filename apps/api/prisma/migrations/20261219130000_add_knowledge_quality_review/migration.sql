-- 知识质量人工复核：待复核可见重算/复核入口；复核绑定文档版本，正文更新后自动失效。
ALTER TABLE "knowledge_documents"
ADD COLUMN "quality_reviewed_at" TIMESTAMP(3),
ADD COLUMN "quality_reviewed_by" VARCHAR(32),
ADD COLUMN "quality_reviewed_version" SMALLINT,
ADD COLUMN "quality_review_note" VARCHAR(500);
