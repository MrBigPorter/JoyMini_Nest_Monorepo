# Design

## Context

- Change 1 已建 `document_sections`（`summary / summary_hash / summary_embedding` 三列已存在但未被写入，也无向量索引），chunk 带 `sectionId / sectionIndex / headingPath`。
- Change 2 的 specific 路径在 `rag-retrieval.service.ts::retrieveDetailed`：向量 + 全文两层宽召回 → 全池重排 → 按文档分组 → 恢复章节。`RetrievalDebug` 已能报告 layers / rerank / groups。
- 入库由 `rag-embedding.processor.ts` 按文档 job 完成 chunk 向量化并写 Meili `document_chunks`；`kb-version.service::switchTo` 先翻 Meili 的 `isActiveVersion` 再 CAS 切 PG，失败时补偿翻回。
- 结果装配在 `direct-handlers.ts::buildRagDocuments`，按条数公平份额截断；回答 prompt 在 `prompt/rag-prompt.ts`。
- `kb-version.service::purgeStaleVersions` 已同时清 PG chunk / section 与 Meili chunk 旧版本。

## Goals / Non-Goals

**Goals:**

- 泛问题选中 1–2 篇文档，按 H2 aspect 覆盖关键章节，显式说明省略了哪些章节。
- 路由、摘要、section 索引都可单测、可关闭、可降级。
- 章节摘要与 summary 向量在入库 job 内完成，激活门禁与 existing chunk 流程一致。

**Non-Goals:**

- 不引入 RAPTOR / PageIndex / agentic 多轮检索。
- 不改 specific 路径的召回与重排语义。
- 不做 DOCX/HTML、格式校验、parse 失败落库（Change 4）。
- 不改 admin-next 页面；配置键由注册表驱动自动出现在配置中心。

## Decisions

### D1 路由：纯函数服务 + 检索服务内分流

- 新增 `knowledge/rag-query-router.service.ts`，导出纯函数 `classifyQuery(query, catalog)`：
  - `catalog` = 当前 active 文档的标题与 H2 heading 列表（只读，进程内缓存 60s）。
  - 判定顺序：具体标记（订单号 / SKU / 金额 / `how much` / `magkano` / `when` / `kailan` / 步骤词）→ specific；泛问法模式（中 / 英 / 菲）且（标题锚点 / heading 锚点 / 多个 section 命中同一文档）→ broad；其余 specific。
  - 输出 `{ mode, reason, signals }`。
- `retrieveDetailed` 开头调用路由；`mode=broad` 且 `retrieval.broadMode.enabled` 为真时走 `retrieveBroad`，否则原 specific 链路不变。这样管理端 debug 接口、预取与正式回答共享同一判定，不会出现「预取 specific、回答 broad」的两套结果。
- **为什么不做成 LLM 分类器**：多一次模型调用与超时风险，且不稳定；规则可单测、可在 trace 里解释。
- **为什么路由放检索服务而不是编排层**：编排层同时有预取与生成两个入口，放服务内可保证结果一致；broad 与 specific 返回同一 `RetrievedChunk` 结构，编排层只多看一眼 `mode`。

### D2 章节摘要：并入文档入库 job，幂等 + extractive 兜底

- `RagEmbeddingProcessor` 的文档 job 增加 `summarizeSections` 步骤，排在 chunk 向量化之后、激活之前：
  1. 读取该文档该版本全部 section；
  2. 每文档一次 LLM 批量调用，要求按 `sectionIndex` 返回 1–3 句摘要 + 关键词；
  3. 单节解析失败或整批失败 → 该节用 extractive（headingPath + 首段 + 表格首行 / 列表首项）；
  4. 写 `summary / summary_hash`，再为摘要生成 `summary_embedding`（输入 `${headingPath}\n${summary}`）。
- `summaryHash = sha256(headingPath + contentHash)`。已存在相同 hash 且 `summary_embedding` 非空时跳过生成，实现「内容未变不重调模型」。
- 重复任务的收敛：BullMQ 同一文档 job 不会并发执行；写回使用条件更新（`summary_hash IS DISTINCT FROM $new`），重复投递不会覆盖已完成结果。摘要失败只记状态，不抛错，不阻塞激活——激活门禁仍只看 chunk embedding 是否齐备。
- **为什么放同一个 job**：section 摘要是该版本可检索的一部分，放到独立队列会引入「chunk 已 active、section 摘要还没生成」的窗口，broad 只能降级。同 job 内顺序执行让 broad 在激活后立即可用；失败又有兜底，不会卡死版本。

### D3 Meili section 索引：独立索引 + 与版本同翻

- 新增索引 `document_sections`，文档 id 用 `sectionId`；可搜索字段只有 `headingPath / title / summary / keywords`（不放正文，避免与 chunk 索引重复召回）；filterable 与 chunk 索引一致（`domain / documentId / docId / documentVersion / isActiveVersion / sectionIndex / priority`）。
- `meilisearch.service` 抽出通用的「取或建索引 + 一次性 updateSettings」方法，`ensureIndex` 与 `ensureSectionIndex` 共用；启动时两个都配。
- 入库写 chunk 后同时 upsert section 文档（`isActiveVersion=false`）。
- `switchTo` 同时计算 chunk 与 section 的 active flags，先写 Meili（两个索引），再 CAS 切 PG；任一索引写失败或 CAS 失败时，两个索引一起补偿翻回旧版本。`purgeStaleVersions` 增加 `deleteSectionVersionsBelow`，与 `deleteChunkVersionsBelow` 成对。
- **为什么用独立索引**：section 摘要需要独立 BM25 字段权重（summary 是短文本，和 500 字 chunk 混在一个索引里会让权重与过滤条件变复杂）；独立索引也能让 broad 只查一遍、不把 chunk 候选混进来。

### D4 broad 取数：section 召回 → 文档聚合 → H2 选组 → 整节装配

1. **召回**：`document_sections` 全文检索（沿用 Change 2 的非英文归一化）与 `summary_embedding` 向量检索各取上限 20 条（`broadCollectK`），按 sectionId 合并取高分。
2. **重排**：对候选 section 摘要做一次短文本重排（复用现有 reranker，超时回退 RRF 分数）。
3. **选文档**：按文档聚合 top section 分数取 max；第一名领先第二名超过 `retrieval.broadLeadThreshold`（默认 0.15）时只选 1 篇，否则选 2 篇，上限 `retrieval.broadMaxDocuments`。
4. **选 aspect**：对选中文档读取 active 版本全部 section，按 H2 分组（H2 自身与其后的 H3 归一组）；每组取组内最高分 section 作为 aspect 代表；按组分数降序。
5. **装配**：按组分数顺序展开整节，累计 token 不超过 `retrieval.broadBudgetTokens`（默认 2200，预留 manifest 开销）；放不下的整节省略并写入 `omittedSections`。输出每文档一条 `RetrievedChunk`：`resultKind='document'`、`chunkId` 用 `doc:<documentId>` 合成、`content` 为 `## 文档标题` + 各 `### headingPath` + 正文，末尾附 `[omitted: ...]` 清单。
- **为什么按 H2 而不是逐 section 排名**：泛问题的「aspect」天然是 H2；只按分数取 top-N section 会把同一方面的 H3 拆散，也会让相邻的处罚表与申诉流程互相挤掉预算。

### D5 预算与 prompt：broad 结果独立预算，装配层直通

- `buildRagDocuments` 识别 `resultKind='document'`：该结果已按 `broadBudgetTokens` 装配完成，装配层只扣 manifest 开销后直通，不再按条数二次公平分配；specific 结果维持现有公平份额。
- `RAG_PROMPT` 增加一条约束：文档中出现 `[omitted: ...]` 时，只能使用已给出的章节，不得根据标题推断或补全未包含内容。
- 轮次总预算不变（`CONTEXT_BUDGET_PROFILES.rag.segmentBudgets.turn = 2500`），2200 的 broad 预算落在其中。

### D6 可观测与配置

- `RetrievalDebug` 增加 `mode`、`broad?: { documents, includedSections, omittedSections, degradedReason }`；`ai_traces.metadata` 同步记录。
- 新增注册键（AI config，不新增 env）：
  - `retrieval.broadMode.enabled`（boolean，默认 true，一键回退）
  - `retrieval.broadBudgetTokens`（number，默认 2200，范围 800–2400）
  - `retrieval.broadMaxDocuments`（number，默认 2，范围 1–3）
  - `retrieval.broadLeadThreshold`（number，默认 0.15，范围 0–1）
- 降级路径：section 索引不可用 → specific；summary 缺失 → 该节用 headingPath + 首段参与召回；重排超时 → RRF；全部记 `degradedReason`，不改变最终回答链路。

## Risks / Trade-offs

- [泛问题误报把具体问题带进 broad] → 具体标记硬优先 + 锚点约束 + 默认 specific + 一键 kill switch；路由用例单测覆盖 15+ 输入。
- [章节摘要增加入库时长与模型成本] → 每文档一次批量调用、hash 未变复用、失败回退 extractive；成本按文档计，30 篇量级可接受。
- [激活时两个索引不一致] → 两索引先写 Meili、再 CAS；失败两侧补偿；Change 4 的 reconcile 作为兜底。
- [broad 结果过长挤占轮次预算] → 文档预算 2200 < 轮次 2500，且装配层只扣 manifest 不再二次分配；超预算整节省略并显式标注。
- [summary_embedding 无 HNSW 时向量查询慢] → 迁移补 HNSW 索引；30 文档 / 约 170 section 规模下即使全表扫描也可接受。
- [摘要质量影响 aspect 选择] → rerank 输入包含 headingPath + summary，选择以重排分为准；extractive 摘要保证兜底可用。

## Migration Plan

1. 新增迁移：`document_sections.summary_embedding` 的 HNSW 索引（与 chunk 向量索引同样的 `vector_cosine_ops`）。
2. 部署后启动自动 `ensureSectionIndex` 并重写两份索引设置（幂等）。
3. 对现有文档执行一次 `reindex-all`（build-first、版本 +1）：生成摘要与 summary 向量，写 section 索引，激活后 broad 可用。
4. 回滚：`retrieval.broadMode.enabled=false` 立即回 specific；section 索引可保留不读；无 schema 破坏性变更。

## Open Questions

（无）
