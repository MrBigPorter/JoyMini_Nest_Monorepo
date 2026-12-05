# Proposal

## Why

知识库文档的删除目前是物理删除：文档、分块、候选、运行与黄金数据一并消失，误删无法恢复；同 `docId+locale` 再次上传时会撞唯一键或形成「半复活」。同时，向量化队列在入队后立即把文档标成 `embedded`、在激活前标成 `indexed`，而三处入队失败与激活失败只写日志，导致页面显示「已完成」但检索实际不可用。human_support 还留有未注册的示例、死代码与历史数据。三者共同造成「删除不可逆、失败不可见、数据口径不干净」。

## What Changes

- 删除改为软删：只写 `deletedAt`，保留候选/运行/黄金/分块；默认列表、详情、质量统计、域列表、全量重建排除已删；新增 `status=active|deleted|all` 筛选。
- 新增恢复：清除 `deletedAt`，以最后已激活版本（无则最新版本）重建索引，状态回到 `chunked` 直到重建完成。
- 新增回收站清理：软删超过 30 天的文档物理清理；清理幂等且与恢复互斥；Meili 不可用时跳过该文档并下次重试。
- 上传同业务键复活软删文档；手工创建撞同业务键返回 409 并提示恢复/上传。**BREAKING**：`DELETE /rag/documents/:id` 从物理删除变为软删。
- 处理失败持久化：新增失败阶段、原因、时间、次数；入队/向量化/激活失败不再被吞；`embedded` 只在向量化完成后写，`indexed` 只在激活成功后写；已删文档的异步任务直接 no-op。
- 检索排除已删文档：向量、分块关键词、文档关键词三层 SQL 过滤 `deletedAt`；Meili 命中按 `documentId` 校验存活文档，校验失败时丢弃全部 Meili 命中。
- 删除与恢复仅 ADMIN/SUPER_ADMIN，并写操作日志。
- 移除 human_support 的未注册示例、BM25 死代码与过时注释；新增清理 CLI（默认 dry-run，`--apply` 才删除历史行）。转人工仍由规则触发。

## Capabilities

### New Capabilities

无。本次复用既有 capability，不新建能力边界。

### Modified Capabilities

- `admin-ai/knowledge-lifecycle`：新增软删、恢复、30 天回收站清理、处理失败状态机与业务键复活/409 契约。
- `ai-customer/rag-retrieval`：新增「检索必须排除已删除文档」，覆盖 PG 三层与 Meili 读时校验。
- `ai-customer/intent-classification`：新增「human_support 不得出现在注册表、示例或分类逻辑中」，并约束历史数据由 CLI 清理。

## Impact

- 代码：`apps/api/src/admin/rag/`（服务、同步、控制器、队列处理器、清理任务）、`apps/api/src/client/ai-customer/knowledge/`（检索与版本激活）、`apps/api/src/common/meilisearch/`、意图分类常量与示例目录、`apps/api/scripts/cli/`。
- 数据库：`knowledge_documents` 新增处理失败字段与 `deleted_at` 索引；迁移只做结构变更，不含 DELETE。
- 配置：不新增环境变量；保留期固定 30 天。
- 前端：本次不含 admin-next UI；回收站筛选、恢复与失败展示留给后续前端变更。
- 评测工具：`tools/eval` 不改；已删文档不在默认列表，取 chunk 的失败已有兜底。
