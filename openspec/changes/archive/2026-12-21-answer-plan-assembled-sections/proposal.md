# Proposal

## Why

生成层漏答（r07/r21）的根因不是上下文缺失，而是必答事实计划只覆盖 top chunk 或 broad 的 `includedSections`，看不到同文档其他命中章节与语义扩选章节。直接把全部候选事实注入 prompt 又会事实膨胀并在覆盖闸门 fail-closed，需要按实际装配章节收集候选并按问题做相关性筛选。

## What Changes

- 检索结果统一暴露实际装入内容的完整章节 `includedSections` 与组内命中分块 `matchedChunkIds`，覆盖分组、语义/词面扩选与 broad。
- 事实计划只从实际进入 RAG 提示词的章节/分块收集候选事实，再经问题相关性筛选后生成计划。
- 相关性筛选只读取用户问题与候选事实；失败、超时、畸形或空选择时退回旧 RAG prompt，不注入全量候选、不调用覆盖闸门。
- 保持现有总开关 `switches.answerFactContractEnabled` 默认关闭；不新增数据库、API、页面、judge/metric 变更。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `ai-customer/answer-grounding`: 事实计划覆盖实际交付章节并增加相关性筛选与失败降级契约。
- `ai-customer/rag-retrieval`: 检索结果暴露实际装配章节与命中分块范围。

## Impact

影响 `apps/api/src/client/ai-customer` 的检索元数据、事实计划、RAG 编排与 LLM 配置接线；不改数据库 schema、env、生产配置与评测版本。
