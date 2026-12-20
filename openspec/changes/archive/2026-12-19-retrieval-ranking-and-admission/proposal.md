# Proposal

## Why

`order_by_id` 与 `order_logistics` 两条 read 用例持续失败，根因都在检索层：`shipping-policy` 已在候选池但因 rerank 输入缺 `keywords`、排名第 12 被 `topK` 硬截断；章节扩展只看原问句的标题/摘要词面匹配，改写变体和正文没有参与，导致 `Shipping Timeline` 补不进来。

## What Changes

- rerank 文档文本加入文档 `keywords`，恢复双语关键词的排序信号。
- 章节扩展使用原问句与英文改写变体的并集词项，做轻量英文词形归一，并把章节正文纳入匹配（标题/路径/摘要权重更高）。
- 最终入选从纯 `slice(0, topK)` 改为 `keep-top-k + 关键词/标题命中保底`，保底仅在门卫接受且 rerank 成功时生效，并受 `maxExtra` 与现有上下文预算约束。
- 检索 debug 增加入选明细（保底文档、命中词、命中来源、丢弃数），便于区分召回、排序与截断问题。
- 新增 `retrieval.lexicalGuarantee.enabled` / `retrieval.lexicalGuarantee.maxExtra` 配置键，默认开启、默认最多补 1 篇，可一键回退。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `ai-customer/rag-retrieval`: 增加检索排序信号、章节匹配与最终入选保底要求，以及入选 debug 可观测性。

## Impact

- 仅影响 api 侧 `ai-customer` 检索服务、配置注册与对应单测。
- 不改知识库内容、评测用例、判官口径、env、nginx、权限、前端或数据库结构。
- 不改变拒答语义；门卫整体拒绝时仍返回空结果。
