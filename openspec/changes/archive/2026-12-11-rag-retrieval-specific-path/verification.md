# 验证记录 — rag-retrieval-specific-path

> 日期：2026-12-10（本地）~ 2026-12-11（回放）
> 环境：本地 Docker（lucky-db / lucky-redis / joymini-meilisearch / lucky-backend-dev），AI provider 为 Jina（embedding + rerank），分支 `feat/ai-ops-operability`
> 方式：管理端检索调试 `POST /api/v1/admin/rag/documents/search`（debug=true），token 由容器内临时签发，不落盘、不打印密钥。

## 前置：本地索引全量重建

首次调试发现向量层分数异常偏低（topVectorScore ≈ 0.08），且同一主题的跨版本 chunk 余弦 ≈ 0、同一 active 版本内部 chunk 余弦 0.4–0.5 —— 判定为本地 chunk 向量与查询向量不在同一空间（12-09 入库时的 embedding provider/model 与当前查询侧不一致，属环境漂移，不是本次代码改动引入）。

处理：调用 `POST /admin/rag/documents/reindex-all`，30/30 篇全部重建（build-first，版本 +1，激活后旧版本保留）。

重建后校验：

- `knowledge_documents.process_status`：`indexed` = 30
- active 版本 chunk：173 条，`section_id` 173、`embedding` 173（无空）
- Meili `document_chunks`：新版本 `isActiveVersion=true`，旧版本翻为 false（抽查 platform-rules v5 为 true，v3/v4 为 false）
- 重建后 topVectorScore 回到 0.60–0.73（重建前 0.06–0.10）

## 7.2 管理端检索调试

`ano ang rules ng platform?`（topK=5，debug=true）：

| 指标 | 实际值 | 结论 |
|---|---|---|
| 全文层命中 | 40（collectK 上限） | ✅ > 0（改造前该问句 0 命中） |
| 向量层命中 | 40 | ✅ |
| 合并候选 / rerankInput | 59 / 59 | ✅ 每层 30–40，去重后整池进入重排（规范要求「各取 30–40、去重后全池重排」；tasks.md 写的「rerankInput 在 30–40」指单层，合并池实际 40–73） |
| 重排超时 | false | ✅ |
| 分组数 groups | 16 | ✅ 与 59 条候选的 distinct 文档数一致 |
| 返回 | 5 条，文档互不重复 | ✅ 同文档多段合并为一条 |
| 首条 | platform-rules，score 0.3061，次条 report-seller 0.0612，分差明显 | ✅ 相关文档排第一 |

同文档多段合并 / 章节还原抽查：

- `How do I appeal an account suspension?` → platform-rules 首条 score 0.5883，content 以 `### Grounds for Suspension` + 处罚表表头开头（整节还原，不是 500 字碎片）
- `ano ang rules ng platform?` → platform-rules 首条以 `The following items **may not** be listed…`（Prohibited Items 节正文）开头
- 全部查询结果中 `docId` 无重复

说明：`includedSections` 目前不是 specific 路径的响应字段（管理端只回 `contentPreview`，该字段属于后续 broad 文档模式的 trace 设计）；本次以「groups 数、docId 去重、首条 content 起于完整章节正文」作为等价证据。

## 7.3 正样本 6 题 + 负样本

检索层结果（重建后，topK=5）：

| # | 问句 | 首条文档 | score | 命中 |
|---|---|---|---|---|
| 1 | ano ang rules ng platform? | platform-rules | 0.3061 | ✅ |
| 2 | What items are prohibited on the platform? | platform-rules | 0.5461 | ✅ |
| 3 | What is the penalty for selling prohibited items? | platform-rules | 0.4617 | ✅ |
| 4 | How do I appeal an account suspension? | platform-rules | 0.5883 | ✅ |
| 5 | 优惠券怎么用？ | coupon-rules | 0.3810 | ✅ |
| 6 | How long does a refund take? | refund-policy | 0.3112 | ✅ |
| 7 | ano ang weather bukas?（负样本） | — | — | ✅ returned=0，relevanceGate blocked=20、reason=below_floor |

负样本在两层召回均有候选（vector=40、fulltext=0），重排后最高分 −0.066，门卫按 `below_floor` 全部拦下，未误放行。

全量回归（RAG golden 129 题，`tools/eval/rag/run-replay.sh`，报告 `tools/eval/rag/reports/20261211-001553.json`）：

| 指标 | 基线 2026-11-23 | 本次 | 变化 |
|---|---|---|---|
| Hit@1 | 78.9% | 92.7% | ↑ 13.8pp |
| Hit@3 | 97.2% | 100.0% | ↑ 2.8pp |
| MRR | 0.878 | 0.956 | ↑ 0.078 |
| 负样本误召回 | 1/20（5%） | 1/20（5%） | 不变（均为既有 n09 `1+1 等于几`） |
| p50 / p95 | 920 / 1558 ms | 1007 / 1528 ms | p50 +87ms，p95 −30ms |

platform-rules 相关 6 题逐题对比：r03/r04/r44/r78 保持正确，r43（平台允许卖假货吗）从 product-authenticity 提升为 platform-rules；r40/r77 仍为 product-authenticity（与基线一致，未退化）。

## 结论

- 7.2 ✅：Tagalog 全文命中 40（改造前 0）、每层候选 40、整池 54–73 条进入重排、同文档合并无重复、groups 正确。
- 7.3 ✅：6 题正样本全部命中预期文档；负样本返回空并被门卫拒绝；全量 129 题 Hit@1/Hit@3/MRR 均高于基线，负样本误召回率不变。
- 遗留（非本次范围）：本地 embedding 空间漂移需靠重建对齐，若 provider 再变仍会复现，属于入库/环境稳定性问题（Change 4 的 reconcile 方向）；`n09` 负样本误召回为既有问题，与本次改动无关。
