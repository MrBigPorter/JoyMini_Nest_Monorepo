-- 知识库软删与队列失败可见（ai-kb-soft-delete-backend）。
--
-- 只做结构变更，不写任何 DELETE：
--   - knowledge_documents 新增四个失败字段，用于把异步处理失败从日志变成
--     文档级可观察状态（阶段 / 原因 / 时间 / 次数）。
--   - deleted_at 单列索引供回收站清理按截止时间扫描。
--
-- 回滚：DROP INDEX "idx_knowledge_documents_deleted_at";
--       ALTER TABLE "knowledge_documents" DROP COLUMN "process_attempts",
--         DROP COLUMN "process_error", DROP COLUMN "process_failed_at",
--         DROP COLUMN "process_failed_stage";

-- AlterTable
ALTER TABLE "knowledge_documents" ADD COLUMN     "process_attempts" SMALLINT NOT NULL DEFAULT 0,
ADD COLUMN     "process_error" TEXT,
ADD COLUMN     "process_failed_at" TIMESTAMP(3),
ADD COLUMN     "process_failed_stage" VARCHAR(20);

-- CreateIndex
CREATE INDEX "idx_knowledge_documents_deleted_at" ON "knowledge_documents"("deleted_at");
