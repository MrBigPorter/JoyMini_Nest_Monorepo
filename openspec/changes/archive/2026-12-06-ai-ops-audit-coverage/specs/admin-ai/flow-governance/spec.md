# Spec Delta

## MODIFIED Requirements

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
