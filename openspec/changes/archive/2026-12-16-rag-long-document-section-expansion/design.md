# Design

## Context

- specific 路径当前顺序：重排 → 按文档归并（只取命中分块的 `sectionId` 读章节正文，覆盖 ≥60% 才用章节全文）→ 相关性门卫（用归并后的 `content` 做词面锚点）→ 按文档截断 topK → `buildRagDocuments` 按文档预算从头部截断。
- broad 路径已有整篇装配可参考：`assembleBroadDocument` 按 `activeVersion` 取全部 section，H2 分组、按分数排序、超预算整节省略，并输出 included / omitted。
- `DocumentSection` 已有 `summary` / `summaryHash` / `summaryEmbedding` 列；摘要可能缺失，摘要向量只在 broad 召回里使用。
- `buildRagDocuments` 的截断按空行块边界进行，表格块整块省略，不会切半张表。

## Goals / Non-Goals

**Goals:**

- 只对门卫与 topK 之后最终入选的文档做章节补充。
- 补充量有单文档上限，并受既有文档预算与 turn 总预算约束。
- 补充与省略可观察；读取失败时行为与今日一致。

**Non-Goals:**

- 不改重排分数、门卫判定与 topK 排序。
- 不改 broad 模式、章节摘要生成与索引。
- 不做跨语言选节优化（AIQ-004 另案）。
- 不为选节新增 embedding 或 LLM 调用。

## Decisions

1. **扩展放在门卫与 topK 之后，而不是 `groupByDocument` 内。**
   理由：门卫的词面锚点读的是归并后的 `content`，若先扩展，未命中章节里的词会把本来该拒的文档放进来；同时扩展只需处理 ≤topK 篇，查询成本可控。
   备选：在归并时扩展——否决，会污染门卫信号且要对全部候选文档查章节。

2. **归并时记录命中章节集合，供扩展判重。**
   `groupByDocument` 在组结果上带一个内部字段记录该文档全部命中分块的 `sectionId`（不进入 prompt 文本）；扩展据此跳过已命中章节，并在「全部章节已命中」时直接 no-op。
   备选：扩展时重新查 chunk 表——否决，多一次 DB 往返且与归并结果可能不一致。

3. **章节读取批量进行，按 `activeVersion` 取。**
   先按 `documentId` 批量取 `KnowledgeDocument.activeVersion`，再取这些文档的 section 行并在内存按 `activeVersion` 过滤；查文档或查章节任一步失败，整批跳过扩展并记 warning。
   备选：用 `version`（最新写入版）——否决，可能与正在对外服务的版本不一致。备选：逐篇查询——N+1 往返。

4. **选节用词面相关度，复用现有 `tokenize(query)`。**
   对 section 的 `title` / `headingPath` / `summary` 做查询词命中计数排序；摘要为空时只用标题字段。命中章节跳过。
   备选：摘要向量相似度——需要额外向量查询与阈值校准，本 change 不做。

5. **补充量与顺序受预算约束。**
   单文档补充上限默认 800 token（配置 `retrieval.sectionExpansion.maxTokens`），按相关度降序逐个整节追加，放不下整节省略并记录 omitted；追加内容进入该文档既有预算，由 `buildRagDocuments` 的块级截断兜底。开关 `retrieval.sectionExpansion.enabled` 默认开启，异常时置 false 即可回到「只还命中章节」。
   备选：把扩展放到 `buildRagDocuments` 里按剩余预算做——否决，会让检索层与图层的职责纠缠，且 debug 不便归属。

6. **可观测字段。**
   `RetrievalDebug` 增加 `sectionExpansion: Array<{ docId, included: string[], omitted: string[] }>`；无扩展时为空数组，门卫早退时为 null。`emitStage('retrieval')` 只记录文档数与 included / omitted 计数，不记录正文。

7. **拼接格式沿用归并结果的 `\n\n…\n\n` 分隔**，扩展章节以自身 `headingPath` 作为小标题，保证下游块级截断落在章节边界。

## Risks / Trade-offs

- [扩展内容被下游公平份额截断，问题仍不修] → 追加按相关度排序，最相关章节最先进入预算；验收直接看 rz08 / rz30 / r81 的上下文是否包含目标事实。
- [词面相关度对跨语言问句选节偏弱] → 摘要缺失时可能选不到章节；接受，此时行为等同今日，跨语言问题由 AIQ-004 处理。
- [每请求多两次批量查询带来延迟] → 只查 ≤topK 篇，且可用 `sectionCount` 与命中章节数预筛；验收要求 p95 不劣化超过 10%。
- [扩展挤占 turn 总预算，影响其他文档] → 文档预算均分规则不变，扩展只在该文档份额内消费；超出由既有块级截断处理，符合「不得切半张表」。

## Migration Plan

- 无 schema 变更、无数据迁移。
- 配置默认开启；线上异常时将 `retrieval.sectionExpansion.enabled` 置 false 回滚，行为回到仅还原命中章节。
- 回滚不涉及数据修复。

## Open Questions

无。
