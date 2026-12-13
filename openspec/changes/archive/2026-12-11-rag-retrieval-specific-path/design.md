# Design

## Context

见 `proposal.md — Why`。当前实现与本次设计相关的状态：

- 检索管线在 `retrieveDetailed` 中并发跑四层：向量、全文（Meili）、分块 ILIKE、整篇兜底 ILIKE；每层取 `collectK = max(topK*4, 20)`，按 RRF 融合后调用一次重排，重排内部直接 `slice(0, topK)`。
- 全文索引的 `searchableAttributes` 已是 `title → keywords → headingPath → content`（Change 1 已调整），但 `searchChunks` 仍用 `attributesToSearchOn: ['content','title','keywords']` 把 `headingPath` 排除在搜索之外；索引未配置 `stopWords`、`synonyms`、`matchingStrategy`，搜索也未开 `showRankingScore`。
- Change 1 已把 `section_id / section_index / heading_path / char_start / char_end` 写入 `document_chunks`，但检索 SQL 与 `RetrievedChunk` 尚未返回这些字段。
- 查询改写只对 CJK 生效，超时写死 3000ms。
- `buildRagDocuments` 把 RAG 段预算按结果条数均分，然后用通用截断函数截断。
- AI 配置注册表已有 4 个 `retrieval.*` 键；`retrieval.legacyKeywordLayer` 尚不存在。
- 重排由 `AiService.rerank` 选择首个可用 provider，本身没有超时参数。

## Goals / Non-Goals

**Goals:**
- 让菲语/自然语言问句进入全文召回，并让候选池大到足以让重排做有效选择。
- 用文档级结果替代分块级结果，长文档按章节预算装配。
- 所有降级路径（全文不可用、重排超时、候选不足）都有确定行为且可观测。

**Non-Goals:**
- 不引入 broad 文档模式、查询路由或 section 摘要（Change 3）。
- 不改数据库 schema、不新增环境变量、不重嵌入。
- 不改拒答阈值的默认值，只改判定所用的分数来源。

## Decisions

### D1 全文召回修复：索引设置 + 查询侧归一化，不配置索引停用词

- 索引侧只新增：`synonyms`（rules/policy/patakaran、appeal/dispute/apela、penalty/parusa、shipping/delivery/pagpapadala、refund/return）、`matchingStrategy: 'last'`、`showRankingScore: true`、`typoTolerance.disableOnNumbers: true`；`searchChunks` 的 `attributesToSearchOn` 改为 `['title','keywords','headingPath','content']`。
- **不调用 `updateStopWords`**：Meilisearch 的停用词同时作用于索引与查询，会把英文疑问词从索引里删掉，违反「英文检索行为不得退化」。停用词/助词只在服务端归一化查询时移除。
- 归一化在 `RagRetrievalService` 内完成：对含非英文标记的查询，移除疑问词、Tagalog 助词与客套词，保留实词、数字、编号、金额、产品名；先搜归一化串，0 命中再搜原串，按 `chunkId` 合并取较高分。纯英文不归一化。
- 备选：只配 Meili `stopWords`（实现最省）——被否，索引侧词项变化不可回滚且违背英文不退化；只做归一化（不配 synonyms/matchingStrategy）——召回改善有限。

### D2 两层管线与回滚开关

- RRF 只融合向量层与全文层。ILIKE 两个方法的代码保留，仅当 `retrieval.legacyKeywordLayer.enabled === true` 时执行，并继续参与 RRF。
- 调试报告 `layers` 收敛为 `{ vector, fulltext }`；开关打开时额外返回 `legacy: { chunk, doc }`。管理端目前只消费 `relevanceGate`，不破坏现有页面。
- 备选：直接删除 ILIKE 代码——被否，线上出现召回回退时没有一键回滚手段。

### D3 候选池与全池重排

- `collectK = min(retrieval.rerankMaxCandidates(默认 40), max(30, topK * 8))`；向量与全文各取 `collectK`，按 `chunkId` 去重后整池送重排。
- 重排输入改为 `${title}\n${headingPath}\n${content}`；query 固定用原问句，改写变体只参与召回。
- 超时用 `Promise.race` 包住 `AiService.rerank`，默认 1800ms（`retrieval.rerankTimeoutMs`）。超时或 provider 返回空时，对**整池**按 `rrfScore` 降序排序并继续，返回 `{ used: false, timedOut }`；不中断请求。竞速失败的 Promise 继续在后台完成，不持有请求状态。
- 重排后不 `slice`：交给分组与文档级截断。
- 备选：给 `AiService` 加重排超时参数——被否，provider 接口改动面大且其他调用方不需要；只重排 topK——被否，正是当前问题。

### D4 文档归并与章节还原

- `RetrievedChunk` 增加可选 `sectionId / sectionIndex / headingPath / charStart / charEnd / contentHash`；向量 SQL 增加对应列，Meili 命中映射补齐这些字段（Change 1 已写入文档）。
- 分组键为 `documentId`；组内按 `(sectionIndex ?? chunkIndex, charStart ?? chunkIndex)` 升序。
- 对组内出现的 `sectionId` 做一次批量查询，取 `document_sections.content` 与 `tokenCount`，并校验版本与文档存活。覆盖度 = 选中分块字符区间并集长度 / 章节内容长度。
- 覆盖度 ≥ 0.6：直接用章节全文；否则按区间拼接，区间之间的缺口插入 `…`。没有 `sectionId` 的历史分块退回按 `chunkIndex` 拼接。
- 组结果取组内最高重排分；`score` 用该分数；`chunkId` 用组内最高分分块，`sectionIds` 与 `includedSections` 写入结果与调试报告。
- 分组后再截断到 topK 个文档；如果 topK 大于文档数，返回实际文档数。
- 备选：只保留分数最高的分块——被否，回答仍拿不到完整章节；把整篇文档都塞进去——被否，预算不可控（broad 模式的范围）。

### D5 结果装配按内容预算

- `buildRagDocuments` 先算每条固定头部（标题、domain、priority）的 token，再从 `turn` 预算里扣除；剩余按 `remaining / n` 得到公平份额，每条正文预算取 `min(内容 token, 公平份额)`，不回收未用份额。
- 新截断函数按边界回退：优先空行/标题边界，其次表格行边界；若截断点落在表格块内部，退到表格起始行之前整表省略，保证不输出半张表。任何截断都追加既有 `…[truncated]` 标记。
- 备选：按条数均分（现状）——被否，长文档被固定等分；按内容比例分配——会让一条超长文档吃掉全部预算，公平份额是上界。

### D6 改写触发与超时

- `needsEnglishRewrite(text)`：含 CJK，或含**区分性** Tagalog 词（`ang, ng, mga, ano, sino, paano, saan, kailan, bakit, magkano, patakaran, parusa, apela` 等整词）。`at / sa / na / ay / ko / mo` 只作为归一化停用词，不作为触发词，避免英文 `at` 误触发。
- `QueryRewriteService.rewrite` 增加可选超时参数，默认从 `retrieval.rewriteTimeoutMs` 读取（1200ms）；缓存键与其他逻辑不变。
- 纯英文不调用改写，也不做归一化。
- 备选：所有非 ASCII 即改写——会把菲语误判为英文而漏掉；所有查询都改写——增加延迟与费用。

### D7 配置键

| 键 | 类型 | 默认 | 范围 | 生效 |
|---|---|---|---|---|
| `retrieval.rerankMaxCandidates` | number | 40 | 10–100 | runtime |
| `retrieval.rerankTimeoutMs` | number | 1800 | 300–10000 | runtime |
| `retrieval.legacyKeywordLayer.enabled` | boolean | false | — | runtime |
| `retrieval.rewriteTimeoutMs` | number | 1200 | 200–5000 | runtime |

全部在 `ai-config.registry.ts` 注册，不新增 `env` 字段；读取走 `getAiConfig`，保留代码内默认值。

### D8 观测

- `RetrievalDebug` 增加：`rerankInput`、`rerankTimedOut`、`groups`（文档分组数）、每个结果的 `includedSections`。
- `emitStage('retrieval', ...)` 同步增加这些字段；保留 `layers`、`candidates`、`topScoreBeforeRerank`、`topVectorScore`、`topScoreAfterRerank`、`relevanceGate`。
- 门卫在分组之后执行，`top` 取分组最高分；`hasLexicalAnchor` 的 haystack 增加 `headingPath`。

## Risks / Trade-offs

- [重排候选从约 20 增至 40，延迟上升] → 1800ms 超时回退 RRF；候选上限可配置；监控 `rerank.timedOut`。
- [移除 ILIKE 后精确编号/订单号可能漏召回] → Meili 对数字关闭 typo tolerance，且归一化保留数字与编号；负样本与编号样本加入 e2e。
- [`matchingStrategy: 'last'` 放宽匹配带来噪声] → 门卫仍按最高分与词面锚点判定；负样本回归必须通过。
- [章节全文还原增加一次批量查询] → 只对命中的 `sectionId` 查询一次，按文档版本校验；失败时退回分块拼接，不中断检索。
- [Tagalog 归一化误删英文实词] → 停用词表只含高置信功能词；纯英文查询完全跳过归一化；保留数字/编号/金额。
- [分组改变结果形态，引用与前端展示可能受影响] → `chunkId` 仍指向最高分分块，`RagCitation` 结构不变；调试字段只增不改。

## Migration Plan

1. 先注册 4 个配置键（默认值即新行为），再合并检索代码；配置中心与代码同版本发布。
2. 无需数据库迁移与重嵌入；Meili 设置在实例启动时由 `ensureIndex` 幂等重写。
3. 发布后用管理端检索调试接口核对：全文层命中 > 0、`rerankInput` 30–40、`groups` 与 `includedSections` 正确。
4. 回滚：打开 `retrieval.legacyKeywordLayer.enabled` 恢复旧关键词层；其余行为可通过配置键回到接近旧值。代码回滚不涉及数据。

## Open Questions

无。
