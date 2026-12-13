# admin-ai/runtime-console Specification

## Purpose

规定 admin 端 AI 运行时队列、死信与 Outbox 的可视化与操作契约。目标是让运营在不登录服务器的情况下发现并处理 AI 投递故障。

## Requirements

### Requirement: 队列状态必须可视化

系统 SHALL 在 admin 展示所有 AI 相关队列的 waiting/active/failed/delayed/paused 状态；`rag-embedding` MUST 纳入监控范围。队列依赖不可用时 MUST 显示「未知/连接失败」，MUST NOT 显示为 0。

#### Scenario: 查看队列

- **WHEN** 运营打开 `/ai-ops/runtime`
- **THEN** 页面展示队列列表与各状态数量

#### Scenario: 队列依赖断开

- **WHEN** Redis 或队列服务不可用
- **THEN** 队列区域 MUST 显示「未知/连接失败」与重试入口，MUST NOT 显示各状态为 0

### Requirement: 死信必须可查询与重放

系统 SHALL 展示 AI 队列 failed 任务并允许单条重放；已有 AI 回复的任务 MUST 被拒绝重放。

#### Scenario: 重放死信

- **WHEN** 运营对一个 failed job 点击 Replay
- **THEN** 后端调用 `Job.retry()`，页面刷新后状态更新

### Requirement: Outbox 必须可查询与重放

系统 SHALL 展示 `ai_task_outbox` 的状态、尝试次数、最后错误与下次投递时间；FAILED 行 MUST 可重放。查询存在条数上限时 MUST 在页面标注「最多 N 条」，MUST NOT 让运营误以为看到全量。

#### Scenario: Outbox 失败

- **WHEN** 消息已落库但入队失败
- **THEN** 页面能看到 FAILED 行，并可重放

#### Scenario: 达到查询上限

- **WHEN** 返回条数达到接口上限
- **THEN** 页面 MUST 标注「最多 N 条」并提示可能存在未展示的记录

### Requirement: 写操作必须二次确认

系统 SHALL 对 pause/resume/clean/replay 要求二次确认；VIEWER MUST NOT 执行写操作。

#### Scenario: 暂停队列

- **WHEN** ADMIN 点击 Pause
- **THEN** 页面要求确认，确认后队列暂停

### Requirement: 空态与错误必须可理解

系统 SHALL 在无队列/无死信/无 Outbox 时显示空态，在接口失败时显示错误与重试入口。

#### Scenario: 没有死信

- **WHEN** failed 列表为空
- **THEN** 页面显示“没有死信”，而不是空白

### Requirement: 运行时开关必须可配置且失败安全

系统 SHALL 让 AI 功能开关（反馈入口、评测触发等）与发布门禁模式的生效值优先来自配置中心，env 仅作兜底；开关读取失败时 MUST 采用保守值（关闭/不触发）并在管理端展示 stale 与兜底来源，MUST NOT 静默把关闭的开关当作开启。

#### Scenario: 打开功能开关

- **WHEN** 运营在配置中心把一个功能开关从 off 改为 on
- **THEN** 消费方在 15 秒内按 on 生效，管理端读取接口返回新值与来源

#### Scenario: 配置不可读

- **WHEN** 配置中心依赖不可用
- **THEN** 开关按保守值处理，接口标记 stale，页面可见兜底来源

#### Scenario: 发布门禁模式

- **WHEN** 运营修改发布门禁模式
- **THEN** 评测发布路径在 5 秒内按新模式判断，且变更写审计
