-- 为 document_sections.summary_embedding 增加 HNSW 余弦相似度索引。
--
-- 背景：rag-broad-question-mode 的 broad 取数走「章节摘要向量」召回。
-- document_sections.summary_embedding 是 vector(1024)，建表迁移里刻意没建索引
-- （Prisma 无法声明 HNSW），这里补上，避免 summary 向量检索全表扫描。
--
-- 参数与 chunk 索引（20261119120000_add_hnsw_embedding_index）保持一致：
--   vector_cosine_ops — 与检索侧使用的余弦距离（<=>）一致
--   m = 16            — 每节点双向连接数
--   ef_construction = 64 — 建图候选集大小
--
-- IF NOT EXISTS 保证可重复执行；pgvector 扩展已由历史迁移创建。

CREATE INDEX IF NOT EXISTS "idx_document_sections_summary_embedding_hnsw"
  ON "document_sections"
  USING hnsw ("summary_embedding" vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
