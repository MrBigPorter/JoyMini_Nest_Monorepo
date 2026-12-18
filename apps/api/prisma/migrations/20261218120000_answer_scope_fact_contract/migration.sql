-- answer-scope-fact-contract：知识文档版本结构化事实集 + 评测用例结构化必答事实
-- 仅新增表与可空列；历史数据保持 NULL，不做回填。

CREATE TABLE "knowledge_fact_sets" (
    "id" VARCHAR(32) NOT NULL,
    "document_id" VARCHAR(32) NOT NULL,
    "document_version" SMALLINT NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "extractor_version" VARCHAR(32) NOT NULL,
    "content_hash" VARCHAR(64),
    "error" TEXT,
    "ready_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "knowledge_fact_sets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "knowledge_facts" (
    "id" VARCHAR(32) NOT NULL,
    "fact_set_id" VARCHAR(32) NOT NULL,
    "fact_id" VARCHAR(64) NOT NULL,
    "condition" TEXT NOT NULL,
    "conclusion" TEXT NOT NULL,
    "source_chunk_id" VARCHAR(32) NOT NULL,
    "source_section_path" VARCHAR(1000),
    "ordinal" SMALLINT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_facts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uk_knowledge_fact_sets_doc_version" ON "knowledge_fact_sets"("document_id", "document_version");
CREATE UNIQUE INDEX "uk_knowledge_facts_set_fact" ON "knowledge_facts"("fact_set_id", "fact_id");
CREATE INDEX "knowledge_facts_fact_set_id_idx" ON "knowledge_facts"("fact_set_id");

ALTER TABLE "knowledge_fact_sets" ADD CONSTRAINT "knowledge_fact_sets_document_id_fkey"
    FOREIGN KEY ("document_id") REFERENCES "knowledge_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "knowledge_facts" ADD CONSTRAINT "knowledge_facts_fact_set_id_fkey"
    FOREIGN KEY ("fact_set_id") REFERENCES "knowledge_fact_sets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_eval_cases" ADD COLUMN "required_facts" JSONB;
ALTER TABLE "ai_eval_case_versions" ADD COLUMN "required_facts" JSONB;
-- 判官尝试留痕：correctness-v4 输出的事实级缺口（仅新列、可空）
ALTER TABLE "ai_eval_judge_attempts" ADD COLUMN "missing_fact_ids" JSONB;
ALTER TABLE "ai_eval_judge_attempts" ADD COLUMN "gap_fact_ids" JSONB;
