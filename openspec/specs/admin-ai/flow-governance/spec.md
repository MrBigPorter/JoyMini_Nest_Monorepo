# admin-ai/flow-governance Specification

## Purpose
规定 admin 端流程定义版本、会话绑定、审计与安全切换的可视化契约，确保运营不靠 curl 也能治理 AI 流程版本。

## Requirements

### Requirement: 流程定义必须可查看

系统 SHALL 展示 flowType、version、definitionHash、status、createdBy、createdAt，并允许查看 payload。

#### Scenario: 查看定义

- **WHEN** 运营打开 `/ai-ops/flows`
- **THEN** 能看到定义版本列表与详情

### Requirement: 会话绑定必须可查询

系统 SHALL 支持按 conversationId 查询绑定，展示 flowType、version、flowStep、threadId、status。

#### Scenario: 查询绑定

- **WHEN** 输入 conversationId
- **THEN** 页面展示该会话的流程绑定

### Requirement: 审计必须可查询

系统 SHALL 提供 bind/switch/rollback 审计查询，返回 action、from/to version、actor、reason、createdAt。

审计查询 SHALL 按 `admin-ai/audit-trail` 的统一契约覆盖所有 AI 治理模块的写操作，包括但不限于现有簇写操作（状态/负责人/修复类型变更、从簇创建回归）、告警确认、评测 promote/cancel、Prompt 激活/回滚，以及知识库、KB 候选、意图示例、客服会话与渠道、反馈、安全、队列与记忆；每条记录 MUST 返回 actor、action、target、from/to（适用时）、reason（适用时）、createdAt，并按时间倒序呈现。既有 bind/switch/rollback 查询口径 MUST 保持不变。跨来源查询 MUST 保证分页不重不漏。审计写入失败 MUST NOT 阻塞被审计的主流程，但 MUST 以 ERROR 告警并计入可聚合指标，MUST NOT 静默丢弃。

#### Scenario: 查看审计

- **WHEN** 运营按 conversationId 查询
- **THEN** 页面展示时间倒序的审计记录

#### Scenario: 查询簇与告警操作

- **WHEN** 运营按操作类型与时间查询簇或告警操作
- **THEN** 返回对应的 actor、action、target 与时间

#### Scenario: 查询评测与 Prompt 操作

- **WHEN** 运营查询评测 promote/cancel 或 Prompt 激活/回滚
- **THEN** 返回对应的操作者、目标、from/to 与时间

#### Scenario: 既有 flow 审计不变

- **WHEN** 运营查询既有 bind/switch/rollback 审计
- **THEN** 仍返回原有字段与排序，不受新增来源影响

#### Scenario: 审计写入失败

- **WHEN** 审计存储写入失败
- **THEN** 主流程继续完成，系统以 ERROR 告警并增加可聚合的失败计数

#### Scenario: 新增来源可查询

- **WHEN** 运营查询知识库、意图示例、客服或安全模块的操作
- **THEN** 返回对应的 actor、action、target 与时间

#### Scenario: 多模块分面筛选

- **WHEN** 运营在审计页选择多个 module 与 action 组合查询
- **THEN** 返回匹配记录，分面计数与筛选结果一致

#### Scenario: 未知来源模块

- **WHEN** 审计记录来自新增或未预置的 AI 治理模块
- **THEN** 查询仍返回该记录，页面如实显示其 module 原始值

### Requirement: 操作者必须来自凭证

系统 SHALL 从 JWT 注入操作者；MUST NOT 信任 body 中的 actorId/createdBy。

#### Scenario: 伪造 actor

- **WHEN** 请求 body 携带其他 actorId
- **THEN** 审计记录仍使用当前管理员身份

### Requirement: 安全切换必须展示拒绝原因

系统 SHALL 返回并展示 `human_handling`、`thread_drift`、`flow_in_progress`、`pending_confirmation` 等拒绝原因。

#### Scenario: 人工接管中切换

- **WHEN** 会话由人工处理时尝试切换
- **THEN** 页面显示拒绝原因，不修改绑定
