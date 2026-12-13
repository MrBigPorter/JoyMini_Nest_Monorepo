# Proposal

## Why

AI 运营的多数写操作目前只能「向前走」：知识正文被编辑后旧正文无法恢复，few-shot 替换后无法回到上一组例句，候选批准、客服关闭、消息撤回等动作没有对称撤销路径。运营出错时只能手工修数据，既慢又不可审计。本变更补齐版本、撤销与历史三类能力，让每次高风险操作都有可回退路径。

## What Changes

- 知识文档新增正文快照表 `knowledge_document_versions`；上传、正文更新、回滚都在同事务写快照。回滚创建新版本（version+1）恢复旧正文并重切/重向量化，旧分块保留期清理不再影响回滚。
- 新增知识版本 API：列表、单版本、与当前正文 diff、按版本回滚（expectedVersion CAS + 原因）。
- few-shot 新增域级快照表 `intent_example_versions`，`IntentExampleConfig` 增加 `version` 做 CAS；replace/append/reindex/rollback 同事务写快照，回滚按快照重建向量。
- 候选三类撤销：KEYWORD 沿用 30 天窗口；INTENT_EXAMPLE 删除来源为候选的句子并写新快照；GOLDEN_QUERY 置 `enabled=false` 保留溯源。拒绝可直接回到 PENDING。
- 客服会话支持 CLOSED → NORMAL 重开，写系统消息与审计。
- 撤回消息保留 `recalledContent/recalledBy/recalledAt`，用户侧不可见，管理端可追溯。
- 标注、反馈分诊、安全处置不新建 history 表，用既有审计 `from/to/meta` 表达历史，并在管理端提供按目标查询历史。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `admin-ai/knowledge-lifecycle`: 新增正文快照恢复式回滚与候选撤销要求。
- `ai-customer/intent-classification`: 新增 few-shot 配置版本化与回滚要求。
- `admin-ai/support-workbench`: 新增会话重开与撤回原文留存要求。
- `admin-ai/quality-loop`: 新增标注变更历史可追溯要求。
- `admin-ai/security-events`: 新增安全处置历史可追溯要求。

## Impact

- 数据库：新增 `knowledge_document_versions`、`intent_example_versions`；`knowledge_documents`、`intent_example_configs`、`chat_messages` 增列。
- API：RAG 文档版本与回滚、intent-examples 版本与回滚、KB 候选 undo、客服 reopen/recall。
- 管理端：知识版本历史抽屉、few-shot 版本历史、候选撤销按钮、会话重开按钮、撤回原文查看。
- 不部署生产、不改 env/CI、不碰 Flutter。
