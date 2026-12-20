# 128 — 检索 specific 路径与文档归并 SDD

> 状态：已实现并本地验证（2026-12-11）；OpenSpec change `rag-retrieval-specific-path` 已归档（`openspec/changes/archive/2026-12-11-rag-retrieval-specific-path/`），delta 已同步主 spec `openspec/specs/ai-customer/rag-retrieval/spec.md`
> 关联：计划 `/Users/porter/.claude/plans/eager-swinging-tide.md` 的 Change 2；Change 1 见 [#127](./127-知识库章节级入库-SDD.md)，Change 3 见 [#129](./129-泛问题文档模式-SDD.md)，Change 4（入库健壮性）已随 `c7488fc7` 实现并归档（`openspec/changes/archive/2026-12-11-rag-ingest-robustness/`）

---

## 1. 背景与问题

Change 1 把入库单元改成 section + 子 chunk 后，检索侧仍是旧形态：

- 召回四层（向量 / Meili / ILIKE chunk / ILIKE 文档）等权进 RRF，`ang/ng` 这类助词做子串匹配，命中 `change/shipping` 内部，制造噪声；整篇兜底层对所有有 active chunk 的文档都排除，实际 0 命中，是死层。
- Meili 的 Tagalog 问句进不了 BM25：`ano ang rules ng platform` 实测 0 命中。
- rerank 只拿 20 条候选、只传 `content`，rerank 后立刻 `slice(0, topK)`；同一文档的多段命中各占一个结果位，不合并、不还原章节。
- `buildRagDocuments` 把 2500 token 预算按结果条数均分，长文档被静默截断成固定等分。

## 2. 目标与非目标

**目标**

- 召回收敛为向量 + 全文两层；非英文查询走服务端归一化，保证 Tagalog / 中文问句进入 BM25。
- 向量与全文各取 30–40 条候选，去重后整池重排；重排输入含标题、章节路径与正文；超时可回退。
- 重排后按文档分组、组内按章节顺序还原，同文档只占一个结果位；按组分数截断到 topK。
- 预算按内容分配，不再按条数均分；截断优先章节边界，表格整表保留或整表省略。

**非目标（留给 Change 3–4）**

- broad 文档模式与查询路由、section 摘要生成。
- 入库格式校验、parse 失败落库、reconcile。
- 生产部署、env、Flutter、Memory V2 开关、判官 rubric。

## 3. 召回与索引设置

**Meili（`ensureIndex` 每次启动重写，幂等收敛）**

- `searchableAttributes` 顺序：`title → keywords → headingPath → content`（标题/章节路径优先）。
- `synonyms`：rules/policy、appeal/dispute、penalty、shipping/delivery、refund/return 等双语对照。
- `typoTolerance.disableOnNumbers: true`（订单号/SKU/金额不被纠错改写）；查询期 `matchingStrategy: 'last'`、`showRankingScore: true`。
- 刻意**不配**索引侧 `stopWords`：Meili 的 stopWords 会同时从索引词项里删字，违反「英文检索不退化」。停用词归一化只放在查询侧。

**服务端归一化（`query-language.ts`）**

- `isNonEnglishQuery`：含 CJK，或含 Tagalog 触发词（`ang / ng / mga / ano / sino / paano / saan / kailan / bakit / magkano …`）。`at / sa / na / ay / ko / mo` 只作归一化停用词，不单独触发。
- `normalizeNonEnglishQuery`：非英文问句生成去停用词串，先搜归一化串，0 命中再搜原串，按 chunkId 合并取较高分。`ano ang rules ng platform` → `rules platform`。
- 纯英文不归一化、不改写；数字/单号/SKU/金额在归一化中保留。

**层收敛**

- 默认只有向量层与全文层；ILIKE 子串层与整篇兜底层默认停用，保留 `retrieval.legacyKeywordLayer.enabled` 一个版本做回滚，打开后行为与改造前一致。
- 全文命中仍校验文档存在、未删除、启用；校验查询失败丢弃全部全文命中。

## 4. 重排与文档归并

- `collectK = min(retrieval.rerankMaxCandidates(40), max(30, topK*8))`，向量与全文各取 collectK；合并去重后整池送 reranker（实测 40–73 条）。
- 输入 `${title}\n${headingPath}\n${content}`；query 用原问句（变体只用于召回）。
- 超时默认 1800ms（`retrieval.rerankTimeoutMs`）：超时按 RRF 排序继续，trace 标记 `rerankTimedOut`，不返回空结果。
- 分组：按 `documentId` 分组，组内按 `sectionIndex → chunkIndex → charStart` 排序；选中 chunk 覆盖 section ≥60% 字符时取 section 全文，否则按 `charStart/charEnd` 拼接并以 `…` 标缺口；组分数取组内最高；按组分数截断到 topK 个文档。分组顺序保留 reranker/RRF 的首次出现顺序，不按组分数重排。
- 门卫用分组最高分；`hasLexicalAnchor` 的 haystack 增加 `headingPath`，让「处罚表在哪一节」这类带章节指向的问句可通过。

## 5. 查询改写与预算

- 改写触发从「仅 CJK」扩为「非英文（CJK 或 Tagalog 标记）」；超时默认 1200ms（`retrieval.rewriteTimeoutMs`），失败回退原问句、不中止本轮。
- `buildRagDocuments`：每条先扣 manifest 开销（标题/章节头/版本提示），剩余按 `min(内容 token, 公平份额)` 分配；`truncateRagTextToTokenBudget` 按空行切 block，整块保留，markdown 表格放不下时整表省略，末尾标 `…[truncated]`，不切半张表。

## 6. 配置键（AI config，无新增 env）

| 键 | 默认 | 说明 |
|---|---|---|
| `retrieval.rerankMaxCandidates` | 40 | 每层候选上限（下限 30） |
| `retrieval.rerankTimeoutMs` | 1800 | 重排超时，超时回退 RRF |
| `retrieval.legacyKeywordLayer.enabled` | false | 回滚开关：恢复 ILIKE 两层 |
| `retrieval.rewriteTimeoutMs` | 1200 | 非英文问句改写超时 |

## 7. 观测

`ai_traces` / 检索 stage 事件记录 `layers`（vector / fulltext / 可选 legacy）、`candidates`、`rerankInput`、`rerankTimedOut`、`groups`、`returned`、`topScoreBeforeRerank`、`topVectorScore`、`relevanceGate`。管理端 `POST /admin/rag/documents/search?debug=true` 返回同一份结构。

## 8. 验证结果

本地 Docker（db/redis/meili/backend；当时验证环境为 Jina embedding + rerank，属历史记录——现行口径为线上 InfinityProvider bge-m3 远程 embedding（本地无需运行 embedding 模型）+ Jina reranker，Jina embedding 回退已移除），详见归档目录 `verification.md`：

- `ano ang rules ng platform?`：全文命中 40（改造前 0），每层 40、合并池 59 进重排，groups 16，首条 platform-rules。
- 6 题正样本全部首条命中（platform-rules ×4、coupon-rules、refund-policy）；`ano ang weather bukas?` 返回空，门卫 `below_floor` 拦下。
- 129 题 RAG golden 回放（`tools/eval/rag/reports/20261211-001553.json`）：Hit@1 78.9% → 92.7%，Hit@3 97.2% → 100%，MRR 0.878 → 0.956，负样本误召回 1/20 不变，p95 1558 → 1528ms。
- api `tsc --noEmit` 0；全量 Jest 244 suites / 3041 tests 通过。

## 9. 风险与回滚

| 风险 | 处理 |
|---|---|
| 移除 ILIKE 导致召回退化 | `retrieval.legacyKeywordLayer.enabled=true` 恢复旧层 |
| 全池重排延迟 | 候选上限 40/层 + 1800ms 超时回退 RRF |
| 分组后同文档只留一条可能漏细节 | 组内按章节顺序还原、覆盖 ≥60% 取整节；未覆盖部分以缺口标记 |
| 本地 embedding 空间漂移（12-09 入库 provider 与当前查询侧不一致） | 全量 reindex 对齐后向量分数恢复 0.6+；根治属 Change 4 的入库健壮性/reconcile |
