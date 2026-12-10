# Tasks

## 1. 配置与校验基础设施

- [x] 1.1 在 `ai-config.registry.ts` 的 `ingest` group 注册 `ingest.maxPdfPages`（默认 200，10–1000）、`ingest.parseTimeoutMs`（默认 30000，5000–120000）、`ingest.validationMode`（`reject`/`warn`，默认 `reject`），确认管理端配置中心可见 [Req: 上传必须校验真实文件格式]
- [x] 1.2 新增 `rag-file-validation.service.ts`：扩展名小写化初筛、10MB 复核、PDF `%PDF-` magic bytes、MD UTF-8 fatal 解码 + NUL 检查；错误抛 422 并带稳定错误码 [Req: 上传必须校验真实文件格式]
- [x] 1.3 校验接入 `RagSyncService.uploadFile` 的 extractor 选择之前；`warn` 模式只记 warning 日志并放行 magic/编码/页数检查，扩展名与 10MB 始终拒绝 [Req: 上传必须校验真实文件格式]
- [x] 1.4 PDF 解析结果取页数，超过 `ingest.maxPdfPages` 返回 422 且消息注明上限；解析器无法给出页数时记 warning 放行 [Req: 上传必须校验真实文件格式]
- [x] 1.5 补 `rag-file-validation.service.spec.ts`：假 PDF（文本内容改名 .pdf）、超页数、非法 UTF-8/NUL、大小写不敏感 `.MD/.PDF`、`warn` 模式放行 [Req: 上传必须校验真实文件格式]

## 2. 解析失败持久化与元数据

- [x] 2.1 `uploadFile` 用 `ingest.parseTimeoutMs` 包装 extractor 调用（`Promise.race`），超时与异常统一归为 parse 失败 [Req: 解析失败必须持久化并可运维]
- [x] 2.2 失败落库：已有同 `docId+locale` 文档只更新 `processStatus='failed' / processFailedStage='parse' / processError / processAttempts+1`，不动 `content/contentHash/activeVersion/isActive` [Req: 解析失败必须持久化并可运维]
- [x] 2.3 失败落库：可确定 domain 且无文档时创建 stub（`isActive=false`、`activeVersion=0`），返回 422 且 body 带 `documentId`；无法确定 domain 时返回 422 `{ persisted: false }` [Req: 解析失败必须持久化并可运维]
- [x] 2.4 两个 extractor 返回 `meta`（`sourceFormat/mimeType/fileSize/pageCount/parser`），`uploadFile` 写入 `KnowledgeDocument` 对应列；`rag.service.ts` 详情映射返回这些字段 [Req: 文档必须记录解析来源与格式元数据]
- [x] 2.5 补测试：parse 超时 → 失败字段可查且正文未变；stub 不被检索（active 过滤）；PDF 上传后详情含 `pageCount/parser`，md 的 `pageCount` 为 null [Req: 解析失败必须持久化并可运维]
- [x] 2.6 补测试：md 与 pdf 的 `sourceFormat/mimeType/fileSize/parser` 写入与详情读取 [Req: 文档必须记录解析来源与格式元数据]

## 3. 章节级增量复用

- [x] 3.1 `DocumentPersistenceService.persistVersion` 在同一事务内，从上一 active 版本按 `section_key + content_hash` 复制 section 的 `summary/summary_hash/summary_embedding` [Req: 章节级增量必须复用未变内容]
- [x] 3.2 同事务内按 section 关联 + `content_hash` 复制 chunk `embedding`；上一 active 版本为 0/null 时跳过 [Req: 章节级增量必须复用未变内容]
- [x] 3.3 `RagEmbeddingProcessor` 在 embedding 循环后，对本版本全部 `embedding IS NOT NULL` 的 chunk 补写 Meili（覆盖 `force=false` 跳过的复用行） [Req: 章节级增量必须复用未变内容]
- [x] 3.4 补测试：10 节改 1 节 → 仅 1 节调用 embedding 与摘要；全部未变 → 零模型调用；重复任务幂等且复用行在 Meili 中可查 [Req: 章节级增量必须复用未变内容]

## 4. 索引对账

- [x] 4.1 新增 `rag-index-reconcile.service.ts`：按 `documentId + documentVersion` 查询两个 Meili 索引，与 PG active 版本 id 集 diff，删除孤儿、补缺失，软删文档清两侧 [Req: 索引必须可与数据库对账]
- [x] 4.2 新增 `POST /admin/rag/:id/reconcile-index`（ADMIN 角色），返回两索引 `deleted/added` 计数 [Req: 索引必须可与数据库对账]
- [x] 4.3 `RagEmbeddingProcessor` 在 `activate` 成功后 best-effort 触发对账，失败只记 warning，不影响任务状态与 activeVersion [Req: 索引必须可与数据库对账]
- [x] 4.4 补测试：Meili 残留旧版本 → 对账删除且计数一致；二次对账全 0；Meili 抛错 → 激活不受影响、失败可观测；对账不改变 activeVersion [Req: 索引必须可与数据库对账]

## 5. 回归与端到端验证

- [x] 5.1 补 `kb-version.service.spec.ts`：purge 7 天后 chunk 与 section 两侧同时清理，rollback 后两侧可检索（只补测试，不改语义） [Req: 索引必须可与数据库对账]
- [x] 5.2 本地跑 `yarn workspace @lucky/api tsc --noEmit --pretty` 与相关 Jest spec 全部通过
- [x] 5.3 本地手工验收：伪造 PDF → 422 + `processFailedStage='parse'` 可查；超页数 → 422；改 1/10 section 只重嵌该节；reconcile 幂等；reindex 期间旧版本仍可检索
- [x] 5.4 在本地重跑 30 篇全量重建，确认 Meili 与 PG active 计数一致

## Workflow follow-up

- 全部任务完成后按项目流程 archive 本次 change，并同步主 spec
- 如需文档，按既有编号规则补 `docs/AI-joymini/` SDD（编号在实现收口时确认）
