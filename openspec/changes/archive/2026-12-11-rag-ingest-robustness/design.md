# Design

## Context

当前入库链路（`rag.controller.ts` → `rag-sync.service.ts` → `RagChunkService` → `DocumentPersistenceService` → `RagEmbeddingProcessor` → `MeilisearchService` / `KbVersionService`）的现状：

- 上传只按 `file.originalname` 扩展名选 extractor，没有内容校验；`FileInterceptor` 已有 10MB 限制。
- `uploadFile` 解析失败直接抛异常，文档不落库；`processFailedStage` 已有 `parse` 取值，但没人写。
- `KnowledgeDocument` 已有 `sourceFormat / mimeType / fileSize / pageCount / parser` 列（schema.prisma 2087–2095），上传路径从未写入。
- `embedDocument(force=false)` 的 SQL 只选 `embedding IS NULL` 的 chunk；成功时只对本次嵌入的 chunk 逐条写 Meili，复用/已存在的 chunk 不会补索引。
- `summarizeDocumentSections` 只在**同版本**内复用 `summary / summary_hash`；新版本一律重新生成。
- `KbVersionService` 的 `activate` 与 `purgeStaleVersions` 已对 chunk + section 两侧成对处理；Meili 侧按 `documentId + documentVersion` 可过滤（两个索引的 filterable 属性已含这两个字段）。

## Goals / Non-Goals

**Goals:**
- 让「传坏了」与「系统坏了」在管理端可区分：格式不合规立即 422，解析失败落 `process_*` 且可重试。
- 记录可解释的解析来源（格式、页数、解析器），支撑质量统计。
- 章节级增量：未变内容不重复调用 embedding / 摘要模型。
- Meili 与 PG 按文档可对账，漂移可修复且幂等。

**Non-Goals:**
- 不新增 DOCX/HTML 解析器，不改 chunker / section parser。
- 不改 `activate` / `purgeStaleVersions` 的版本语义与 7 天保留策略（只补验证与测试）。
- 不新增表、不改 `process_*` 列类型；`ingest.*` 配置只进 AI config，不新增 env。
- 不改 admin-next 页面（详情字段先由 API 返回，前端展示另行安排）。

## Decisions

### D1. 校验放在 service 层，而非 controller pipe

新增 `apps/api/src/admin/rag/rag-file-validation.service.ts`，由 `RagSyncService.uploadFile` 在选 extractor 之前调用。

理由：上传入口不止 controller 一处（历史上有直接调用 service 的路径），且 magic bytes / UTF-8 检查需要 buffer，属于业务规则而非 HTTP 管道。

校验顺序与失败码：
1. 扩展名（小写化）不在 `{md, pdf}` → 422 `unsupported_file_type`。
2. 大小 > 10MB → 422（pipe 的 413 仍然保留，作为第一道防线；service 复核，便于将来放宽 pipe）。
3. PDF：首 5 字节必须是 `%PDF-`；否则 422 `invalid_file_signature`。
4. MD：`new TextDecoder('utf-8', { fatal: true })` 解码失败或含 `\u0000` → 422 `invalid_text_encoding`。
5. PDF 页数：解析后取 `pageCount`，超过 `ingest.maxPdfPages`（默认 200）→ 422 `pdf_page_limit_exceeded`，消息带上限值。

页数上限放在解析之后而不是之前（无法不解析就可靠数页），但仍在任何 DB 写入之前，满足「不合规不落库」。

`ingest.validationMode = warn` 时：仍记录结构化 warning 日志，跳过 3/4/5 的拒绝，继续入库；仅 `unsupported_file_type` 与 10MB 始终拒绝（没有 extractor 无法处理）。

### D2. 解析失败持久化：先解析、后写失败字段

`uploadFile` 用 `Promise.race([extractor.extract(...), timeout(ingest.parseTimeoutMs, 默认 30000)])` 包住解析。超时视为 parse 失败；`extractor.extract` 内部异常同样归为 parse 失败。

失败处理（不再是「直接抛 400」）：
- 由 `originalname` 去扩展名得到 `docId`，`locale` 取 `overrides.locale ?? 'en'`，`domain` 取 `overrides.domain`。
- 有 `domain` 且已存在同 `docId + locale` 文档：只更新 `processStatus='failed' / processFailedStage='parse' / processError / processAttempts+1`，**不碰** `content / contentHash / activeVersion / isActive`。
- 有 `domain` 但无文档：创建 stub（`title=docId`、`content=''`、`isActive=false`、`activeVersion=0`、`processStatus='failed'`），返回 422 且 body 带 `documentId`，便于运营在管理端定位后重试。
- 无 `domain` 且无文档：返回 422 `{ persisted: false }`，只记日志（没有合法的 domain 无法建文档，`domain` 是必填列）。

stub 不参与检索：`isActive=false` 且 `activeVersion=0`，现有检索层均按 active 过滤。

### D3. 解析元数据由 extractor 返回，统一写回

给 `MarkdownExtractor` / `PdfExtractor` 的返回对象增加 `meta`：`sourceFormat`、`mimeType`（按校验结果推导，不信任浏览器 header）、`fileSize`、`pageCount`（md 为 `null`）、`parser`（`'markdown'` / `'pdf-parse'` 或 `'unstructured'`，按实际分支）。`uploadFile` 的 upsert `data` 写入这些列，替换现有的 `undefined`。`RagService` 的详情映射补上这些字段。

### D4. 章节级增量：在 `persistVersion` 事务内从上一 active 版本复制

`DocumentPersistenceService.persistVersion` 已拿到 `document` 与 `documentVersion`。在 `createManyAndReturn` 之后、同一事务内，用两条 UPDATE 从上一 active 版本复制：

- section：`summary / summary_hash / summary_embedding`，匹配条件 `section_key = p.section_key AND content_hash = p.content_hash`。
- chunk：`embedding`，通过 `document_sections` 关联（同 `section_index`）再匹配 `document_chunks.content_hash = p.content_hash`，避免同文重复段落错配。

复制条件严格限定 `p.document_version = <上一 active 版本>`；`activeVersion=0/null` 时跳过。

副作用处理：`embedDocument(force=false)` 只选 `embedding IS NULL`，复用行会被跳过、也不会写 Meili。因此在 processor 里 embedding 循环结束后增加「按本版本补索引」步骤：对 `document_id = X AND document_version = v AND embedding IS NOT NULL` 的全部 chunk 调 `indexChunk`（当前每条写一次，量级 30 文档 × ~40 chunk 可接受；不引入 bulk 复杂化）。section 索引已由 `summarizeDocumentSections` 无条件重写，保持不变。

摘要复用：`summary_hash` 被复制后，`summarizeDocumentSections` 现有逻辑（hash 相同即跳过生成）自然生效，无需改判断。

幂等：同一 job 重跑时 `persistVersion` 走版本 +1 路径，新版本再与「当时的 active」比对；并发重建由现有 CAS 保证只有一个成功。

### D5. 对账服务：PG 为准，双向修复，接口显式 + 激活后 best-effort

新增 `apps/api/src/admin/rag/rag-index-reconcile.service.ts`：

1. 取文档 `activeVersion`；PG 侧查该版本全部 chunk id 与 section id。
2. Meili 侧对 `document_chunks` / `document_sections` 各做一次 `search('', { filter: 'documentId = X AND documentVersion = v', limit: 1000, attributesToRetrieve: ['id'] })`。
3. diff：Meili 有、PG 无 → `deleteDocuments`（分索引批量）；PG 有、Meili 无 → 用 PG 行重新 `indexChunk` / `indexSections`。
4. 软删/无 active 版本的文档：按 `documentId` 清两侧全部条目。
5. 所有 Meili 操作 `await` 返回的 task，设短超时；注释说明 Meili 是最终一致（`indexSections` 现有实现已处理）。

调用点：
- `POST /admin/rag/:id/reconcile-index`（`JwtAuthGuard + RolesGuard`，ADMIN），返回各索引 `deleted / added` 计数。
- `RagEmbeddingProcessor` 在 `activate` 成功后 `.catch()` 触发一次，失败只记 warning，不影响任务状态（Requirement：失败可观测且不阻塞激活）。

幂等：第二次运行 diff 为空，计数全 0；不改变 `activeVersion`。

### D6. 配置键

在 `ai-config.registry.ts` 的 `ingest` group 增加（不走 env）：

| key | 默认 | 范围 | 说明 |
|---|---|---|---|
| `ingest.maxPdfPages` | 200 | 10–1000 | 超过即 422 |
| `ingest.parseTimeoutMs` | 30000 | 5000–120000 | 解析超时归入 parse 失败 |
| `ingest.validationMode` | `reject` | `reject` / `warn` | 校验误伤时的降级开关 |

读取沿用现有 `aiConfigService.get('ingest.xxx')` + 代码默认值模式。

## Risks / Trade-offs

- **复制 embedding 的正确性**：只按 `section_key + content_hash` 匹配；内容哈希算法与现有 `sectionSummaryHash` 使用同一 sha256 口径，避免「看起来没变其实变了」。风险是 hash 仅覆盖 heading_path + content，若 embedding 输入格式将来变化，旧 embedding 不能跨版本复用——用 `parser` 版本字段无法兜底，接受在 change 内固定输入格式。
- **补索引全量重写**：每文档约 40 条单条写入，30 文档量级可接受；未来文档数上量时再换 bulk，不在本次范围。
- **页数校验依赖 pdf 解析**：解析器无法识别页数时按「未知」放行（记 warning），避免把合法 PDF 误杀；`warn` 模式可整体放宽。
- **对账的 Meili 最终一致**：激活后立刻对账可能读到尚未落盘的文档，产生「假缺失」。缓解：只补缺失不删 PG 侧；删除孤儿以 PG active 为准，而刚激活版本 PG 行已存在，不会误删。对账接口返回计数供人工复核。
- **stub 文档**：`docId + locale` 被 stub 占用后，修正文件重新上传会命中同一行并覆盖成功（现有 upsert 路径），符合预期；stub 不会被检索命中。

## 文件清单（实现阶段）

- 新增：`apps/api/src/admin/rag/rag-file-validation.service.ts`（+ spec）、`rag-index-reconcile.service.ts`（+ spec）
- 修改：`rag-sync.service.ts`（校验、超时、失败持久化、meta 写入）、`document-persistence.service.ts`（跨版本复制）、`rag-embedding.processor.ts`（补索引 + 激活后对账）、`rag-embedding.service.ts`（如复制逻辑需暴露版本参数）、`rag.controller.ts`（对账接口）、`rag.service.ts`（详情 DTO 映射）、`ai-config.registry.ts`（3 个配置键）、相关 spec 文件
- 不改：`schema.prisma`（字段已存在）、`kb-version.service.ts`（语义不变，只补测试）
