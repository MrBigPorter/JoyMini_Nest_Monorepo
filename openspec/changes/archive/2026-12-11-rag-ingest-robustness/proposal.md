# Proposal

## Why

知识库入库当前只按文件名后缀判定格式，解析失败只返回 400 不留状态，重建时整篇重新切片与重嵌，Meili 与 PG 之间没有对账手段。后果是：伪造或损坏文件能进入流水线；运营无法区分「文件传坏了」和「系统处理失败」；改一个章节要重嵌全文并重复消耗模型额度；索引漂移后只能全量重建。Change 1–3 已把入库改成 section 级两级索引、broad 模式依赖章节摘要，入库健壮性因此成为检索质量与运维可信度的前置条件。

## What Changes

- **上传校验**：扩展名初筛（大小写不敏感）+ magic bytes（PDF `%PDF-`）+ UTF-8/NUL 检查 + 10MB 上限 + PDF 页数上限（可配置）；不合规返回 422 且不落库。
- **解析失败落库**：解析超时或异常必须写 `processStatus='failed'`、`processFailedStage='parse'`、原因与次数；同 `docId+locale` 已存在时只更新失败字段、不动正文与版本；可确定域时建不可检索的 stub 并返回 422 带 documentId。
- **解析元数据**：成功解析记录 `sourceFormat / mimeType / fileSize / pageCount / parser`，详情接口可读。
- **章节级增量**：新版本按 `sectionKey + contentHash` 与上一 active 版本比对，未变章节复用 chunk embedding、摘要与 summary_embedding，只重嵌变化节；复用行仍必须写入 Meili 索引。
- **索引对账**：按文档对 chunk + section 两个索引做对账——以 PG active 版本为准删除 Meili 孤儿、补缺失；幂等、不改变版本；激活后 best-effort 触发，并提供管理端接口。
- **配置键**：注册 `ingest.maxPdfPages`、`ingest.parseTimeoutMs`、`ingest.validationMode`（AI config，不新增 env）。

无破坏性变更。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `admin-ai/knowledge-lifecycle`: 新增 5 条 Requirement——上传必须校验真实文件格式、解析失败必须持久化并可运维、文档必须记录解析来源与格式元数据、章节级增量必须复用未变内容、索引必须可与数据库对账。既有版本化、软删、重建、保留期清理契约不变。

## Impact

- **api**：`rag.controller.ts` / `rag-sync.service.ts`（上传与解析）、新增文件校验服务、`rag-embedding.service.ts` / `rag-embedding.processor.ts`（复用与索引）、`document-persistence.service.ts`（复用写入）、`kb-version.service.ts`（激活后对账）、`common/meilisearch/meilisearch.service.ts`（对账读写）、`admin/ai-config/ai-config.registry.ts`（配置键）。
- **db**：复用 `KnowledgeDocument` 既有 `sourceFormat / mimeType / fileSize / pageCount / parser` 与 section/chunk 字段，无新迁移。
- **管理端**：新增对账接口；admin-next 页面展示不在本次范围。
- **测试**：新增文件校验、parse 失败落库、跨版本复用、对账幂等单测，以及本地伪 PDF / 超页数 / 增量 / reconcile 验收。
