-- 记忆 v2：重要度字段 + 合并历史事件表（纯增量，向后兼容）。
ALTER TABLE "ai_user_memories" ADD COLUMN "importance" DOUBLE PRECISION NOT NULL DEFAULT 0.5;

CREATE TABLE "ai_memory_events" (
  "id" VARCHAR(32) NOT NULL,
  "user_id" VARCHAR(32) NOT NULL,
  "kind" VARCHAR(16) NOT NULL,
  "key" VARCHAR(64) NOT NULL,
  "action" VARCHAR(16) NOT NULL,
  "old_value" VARCHAR(500),
  "new_value" VARCHAR(500),
  "confidence" DOUBLE PRECISION,
  "source_conversation_id" VARCHAR(64),
  "source_message_id" VARCHAR(64),
  "actor" VARCHAR(16) NOT NULL DEFAULT 'system',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ai_memory_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_ai_memory_events_lookup" ON "ai_memory_events"("user_id", "kind", "key", "created_at");
CREATE INDEX "idx_ai_memory_events_created" ON "ai_memory_events"("created_at");
