# admin-ai/audit-trail Specification

## Purpose

为管理端 AI 的每一次写操作提供统一、可追责、可查询的审计轨迹，让运营能回答「谁在什么时候把什么改成了什么」，并为高风险操作提供同事务的审计保障。

## Requirements

### Requirement: 审计必须覆盖全部 AI 写操作

管理端 AI 的每一个会改变状态的接口 SHALL 在被接受并执行后产生且仅产生一条审计记录；MUST NOT 存在零审计的写接口。只读接口 MUST NOT 产生审计。新增写接口在合入前 MUST 声明审计动作。

#### Scenario: 写操作产生审计

- **WHEN** 管理员调用任一 AI 写接口且请求被接受
- **THEN** 系统为这次调用写入恰好一条审计记录

#### Scenario: 只读接口不产生审计

- **WHEN** 管理员调用 AI 只读接口
- **THEN** 系统不写入审计记录

### Requirement: 审计记录必须包含可追责字段

每条审计记录 MUST 包含 module、action、target、actor（来自 JWT 凭证）、role、createdAt；在适用时 MUST 包含 from/to、reason、requestId。系统 MUST NOT 信任请求 body 中的 actorId/createdBy。

#### Scenario: 记录完整字段

- **WHEN** 管理员修改一个知识文档并填写原因
- **THEN** 审计记录包含操作者、角色、module/action、目标、from/to、原因、requestId 与时间

#### Scenario: 伪造操作者无效

- **WHEN** 请求 body 携带其他管理员的 actorId
- **THEN** 审计记录仍使用 JWT 中的当前管理员身份

### Requirement: 被拒绝的请求不得留下审计

因认证失败、权限不足或参数校验失败而未被执行的请求 MUST NOT 产生审计记录。

#### Scenario: 未授权请求

- **WHEN** VIEWER 调用仅 ADMIN 可用的写接口并收到 403
- **THEN** 系统不写入审计记录

#### Scenario: 参数校验失败

- **WHEN** 写请求因参数不合法返回 400
- **THEN** 系统不写入审计记录

### Requirement: 审计写入必须遵循风险分级失败策略

普通写操作的审计写入失败 MUST NOT 阻塞主流程，但 MUST 记录 ERROR 并计入可聚合的失败指标。高风险操作 SHALL 在同一事务内写入审计，审计失败时整个操作 MUST 回滚。既有 spec 已明确 fail-open 的模块 MUST 保持 fail-open。

#### Scenario: 普通操作审计失败

- **WHEN** 审计存储不可用且管理员执行普通写操作
- **THEN** 主流程完成，系统记录 ERROR 并增加失败计数

#### Scenario: 高风险操作审计失败

- **WHEN** 审计存储不可用且管理员执行知识回滚、Prompt 激活/回滚、安全处置或候选批量批准等高风险操作
- **THEN** 业务写入一并回滚，接口返回失败

#### Scenario: 既有 fail-open 模块保持

- **WHEN** Flow 切换/回滚、簇/告警处理或评测 promote/cancel 的审计写入失败
- **THEN** 主流程仍完成，不因审计失败而拒绝操作

### Requirement: 审计必须可查询并支持分面

审计查询 SHALL 支持按 module、action、actor、target、时间范围过滤，并按时间倒序返回记录与总数；查询 SHALL 返回 module/action 的聚合分面。分页 MUST 保证不重不漏。

#### Scenario: 按模块与动作过滤

- **WHEN** 运营选择知识库模块与删除动作查询
- **THEN** 返回匹配的审计记录与总数

#### Scenario: 分面聚合

- **WHEN** 运营打开审计页
- **THEN** 系统返回当前时间窗内各 module/action 的计数，用于筛选器选项

### Requirement: 审计必须在管理端可见

管理端审计页 SHALL 展示所有已注册及未注册 module 的审计记录；MUST NOT 用固定白名单隐藏记录。未知 module MUST 如实显示其原始值。每条记录 SHALL 可查看操作者、action、target、from/to、原因与时间。

#### Scenario: 查看知识库变更

- **WHEN** 运营在审计页选择知识库模块
- **THEN** 能看到文档创建、修改、删除、回滚等记录

#### Scenario: 未知模块如实展示

- **WHEN** 审计记录包含前端未预置的 module 值
- **THEN** 页面显示该原始值，不隐藏记录

### Requirement: 批量写操作必须写一条聚合审计

批量接口 SHALL 为一次调用写入一条聚合审计，包含动作、成功/失败数量与目标标识（限长）；MUST NOT 为每个子项逐条写入审计。异步处理步骤只记录「触发」与「入队结果」。

#### Scenario: 批量批准候选

- **WHEN** 管理员一次批准 50 个候选
- **THEN** 写入一条聚合审计，包含动作、数量与目标标识

#### Scenario: 重建触发

- **WHEN** 管理员触发文档重建
- **THEN** 审计记录触发动作与入队结果，不记录每个分块的处理
