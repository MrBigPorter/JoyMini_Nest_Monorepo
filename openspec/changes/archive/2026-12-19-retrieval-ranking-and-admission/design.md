# Design

## Rerank 输入

`RagRetrievalService.rerank` 构造候选文本时加入文档关键词：

```text
[title, headingPath, keywords.join(', '), content]
```

关键词为空时不增加空行；原问句/改写变体的择优规则不变。

## 章节扩展

`expandSelectedDocuments(query, documents, queryVariants)`：

- 词项来自 `buildQueryList(query, queryVariants)` 分词并集；
- 词形归一仅在章节匹配内部使用（如 `shipped/shipping/shipment → ship`、`delivered/delivery → deliver`、`days → day`）；
- 匹配范围：章节标题与 `headingPath` 去掉文档标题首段后的子路径权重 2（摘要命中权重 2，正文权重 1；标题优先于同级正文）；预算与整节省略规则不变。
- 区分度过滤：命中只在文档标题中出现的单个主题词，或只命中单个摘要/正文词项时不触发扩展；必须命中非文档标题的章节标题/子路径，或至少命中 2 个不同词项，避免无关章节挤占上下文预算。

## 最终入选

顺序保持：rerank → 按文档分组 → 相关性门卫 → 最终入选 → 章节扩展。

- 先取门卫结果前 `topK` 篇作为保底。
- 仅在门卫接受且 rerank 成功、`retrieval.lexicalGuarantee.enabled !== false` 时，对未入选候选按查询词项（原问句 + 变体）匹配 `title` / `keywords`，关键词命中优先于标题命中，最多补入 `retrieval.lexicalGuarantee.maxExtra`（默认 1，clamp 0–2）篇。
- 命中强度按候选池内词项区分度加权：同一词项命中越多候选文档，权重越低（`1 / df`），避免 `order` / `订单` 这类泛词压过 `shipping` / `发货` 等更具体的查询词；同分时按原始 rerank 顺序稳定取舍。
- 门卫整体拒绝或无候选时不产生保底结果；后续 token 预算仍由 `buildRagDocuments` 约束。

## 观测

`RetrievalDebug.selection` 记录 `topK`、门卫后候选数、`guaranteed`（docId、匹配词、来源 keyword/title）与 `dropped`；trace 的 `retrieval` stage 记录同样的摘要信息。
