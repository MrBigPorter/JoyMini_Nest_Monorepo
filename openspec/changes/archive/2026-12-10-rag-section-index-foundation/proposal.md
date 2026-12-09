# Proposal

## Why

AI 客服的泛问题（如 `ano ang rules ng platform?`）只覆盖违禁品与虚假举报类内容，漏掉处罚表与申诉流程。根因之一在入库侧：当前分块是 500 字符的 Markdown 碎片，H1 不参与切分，约 5% 的活跃 chunk 完全不含标题，表格会被切断，检索拿不到章节边界与 heading path，无法做同文档章节合并或覆盖式取数。

同时，现有重建路径与既有保留期契约冲突：`reindex` 先删 Meili 与 PG 的当前版本再重建，期间检索为空；`processStepChunk` 以 `documentId` 单条件删除全部版本，破坏 7 天回滚。本次先建章节级入库基础，并修正这两条路径，为后续 specific 合并与 broad 文档模式提供结构。

## What Changes

- 新增 `document_sections` 表，按 `documentVersion` 持久化章节结构：`sectionIndex`、`sectionKey`、`headingPath`、`headingLevel`、`title`、正文、`contentHash`、`tokenCount`，并预留摘要与摘要向量列（本次不生成）。
- `document_chunks` 增加 `sectionId`、`sectionIndex`、`headingPath`、`charStart`、`charEnd`、`contentHash`；`knowledge_documents` 增加 `sourceFormat`、`mimeType`、`fileSize`、`pageCount`、`parser`、`sectionCount`。
- 新增 section 解析与切分：按 ATX 标题（H1–H6）识别章节，代码围栏内的 `#` 不当标题；表格、代码块、列表作为原子块；section 目标 300–800 token，超长在段落/表格行边界二次切，section 内 10% overlap、section 间 0 overlap。
- 6 处 chunk 写入点统一到 `DocumentPersistenceService.persistVersion`：section 与 chunk 同事务写入，调用方不再各自拼字段。
- `reindex` 改为 build-first：CAS 版本 +1 创建 staging 版本，旧 activeVersion 在激活前继续服务；`processStepChunk` 改为写 staging 版本，**BREAKING** 移除按 `documentId` 跨版本删除。
- 版本保留期清理与回滚同时覆盖 `document_sections` 与 `document_chunks`，按同一保留期成对保留与清理。
- chunk embedding 输入改为 `headingPath + 正文`，不含文档 title。
- Meili chunk 索引补充 `sectionId`、`sectionIndex`、`headingPath`，`headingPath` 进入可搜索字段。
- 管理端新增章节清单查询（仅 `activeVersion`、按 `sectionIndex` 有序）；chunk 列表按 `activeVersion` 过滤并展示 heading path。
- 不改变检索排序、层数与 broad/specific 路由；这些留给后续 change。

## Capabilities

### New Capabilities

无。章节结构与保留期属于既有知识库生命周期能力，不新建 capability。

### Modified Capabilities

- `admin-ai/knowledge-lifecycle`: 新增「章节结构必须随分块持久化」与「章节清单必须可查询」；修改「正文更新必须保留旧版本」与「重建必须返回排队结果且状态如实回落」，要求重建/重新切片以新版本写入、旧版本继续服务、并发重建 CAS 唯一成功、section 与 chunk 成对保留。

## Impact

- **数据库**：新增 `document_sections` 表与相关索引；`document_chunks`、`knowledge_documents` 增列（全部 nullable，向后兼容）；需要一次 Prisma migration。
- **API**：管理端知识库 chunks/sections 查询、重建与重新切片路径；检索侧只消费新增字段，不改排序。
- **管理端**：知识库详情展示 section manifest 与 heading path。
- **索引**：Meili `document_chunks` 新增字段与 searchable 配置，需要重建一次索引。
- **不在本次范围**：检索层数/rerank 改造、broad 文档模式、文件格式校验与 parse 失败落库、section 摘要生成、生产部署、Flutter、env。
