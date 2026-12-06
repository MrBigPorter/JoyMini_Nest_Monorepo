# Spec Delta

## MODIFIED Requirements

### Requirement: 队列状态必须可视化

系统 SHALL 在 admin 展示所有 AI 相关队列的 waiting/active/failed/delayed/paused 状态；`rag-embedding` MUST 纳入监控范围。队列依赖不可用时 MUST 显示「未知/连接失败」，MUST NOT 显示为 0。

#### Scenario: 查看队列

- **WHEN** 运营打开 `/ai-ops/runtime`
- **THEN** 页面展示队列列表与各状态数量

#### Scenario: 队列依赖断开

- **WHEN** Redis 或队列服务不可用
- **THEN** 队列区域 MUST 显示「未知/连接失败」与重试入口，MUST NOT 显示各状态为 0

### Requirement: Outbox 必须可查询与重放

系统 SHALL 展示 `ai_task_outbox` 的状态、尝试次数、最后错误与下次投递时间；FAILED 行 MUST 可重放。查询存在条数上限时 MUST 在页面标注「最多 N 条」，MUST NOT 让运营误以为看到全量。

#### Scenario: Outbox 失败

- **WHEN** 消息已落库但入队失败
- **THEN** 页面能看到 FAILED 行，并可重放

#### Scenario: 达到查询上限

- **WHEN** 返回条数达到接口上限
- **THEN** 页面 MUST 标注「最多 N 条」并提示可能存在未展示的记录
