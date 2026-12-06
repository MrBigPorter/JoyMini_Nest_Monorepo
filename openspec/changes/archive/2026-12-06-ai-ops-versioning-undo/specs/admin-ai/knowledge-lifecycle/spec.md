# Spec Delta

## ADDED Requirements

### Requirement: 知识正文版本必须可快照恢复
系统 SHALL 在每次正文写入（上传、创建、正文更新、回滚）时于同一事务保存一条不可变正文快照，包含正文、哈希、标题、域、语言、关键词、内容类型、优先级、来源、恢复来源、操作者与时间；快照 MUST NOT 因分块保留期清理而删除。回滚 SHALL 创建新版本并恢复目标快照正文，重新切分与向量化后再切换对外版本；MUST NOT 直接指回旧分块。

#### Scenario: 回滚恢复旧正文
- **WHEN** 文档 v1 正文为 A，v2 被改为 B，运营回滚到 v1
- **THEN** 系统创建 v3，正文为 A，分块按 A 重建并完成向量化后 activeVersion 为 3
- **AND** v1、v2 快照仍可查询

#### Scenario: 版本不匹配时拒绝回滚
- **WHEN** 请求携带的 expectedVersion 与当前 version 不一致
- **THEN** 返回 409，正文、分块与 activeVersion 均不变化

### Requirement: 候选决策必须可撤销
系统 SHALL 允许在撤销窗口内撤销已批准的候选：KEYWORD 在 30 天内；INTENT_EXAMPLE 删除来源为该候选的例句并生成新的 few-shot 快照；GOLDEN_QUERY 置为禁用并保留溯源。已拒绝的候选 SHALL 可直接回到待审状态。每次撤销 MUST 写审计。

#### Scenario: 撤销误批准的意图例句
- **WHEN** 运营撤销一条已批准且来源为 KB 候选的意图例句
- **THEN** 该候选来源的例句被移除，few-shot 生成新版本，候选回到待审
- **AND** 审计记录撤销前的候选状态与操作者

#### Scenario: 超出窗口拒绝撤销
- **WHEN** 运营尝试撤销超过 30 天的关键词候选
- **THEN** 返回 409 或 400，候选与关键词保持不变
