-- 滚动摘要：权威覆盖游标 + 生命周期标记（纯增量，全部带默认值，向后兼容）。
ALTER TABLE "ai_memory_summaries" ADD COLUMN "covered_message_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ai_memory_summaries" ADD COLUMN "status" VARCHAR(16) NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE "ai_memory_summaries" ADD COLUMN "last_error_code" VARCHAR(64);
