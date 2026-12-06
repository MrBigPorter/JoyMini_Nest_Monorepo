# Spec Delta

## MODIFIED Requirements

### Requirement: 处理失败必须持久化且完成状态不得提前写入

系统 MUST 为入队、向量化、激活失败记录失败阶段、原因、时间与次数；MUST NOT 在向量化完成前写 `embedded`，MUST NOT 在激活成功前写 `indexed`；已删除文档的异步任务 MUST no-op。入队依赖不可用时 MUST 在有限时间内返回可解释错误并记录失败，MUST NOT 挂起到请求超时，MUST NOT 返回 200 表示已入队。

#### Scenario: 激活失败

- **WHEN** 向量化完成但版本激活失败
- **THEN** 文档状态保持 `embedded`，并记录激活阶段的失败原因、时间与次数

#### Scenario: 最后一次重试失败

- **WHEN** 队列任务在最后一次尝试中失败
- **THEN** 失败信息被持久化到文档，供管理端展示与重试

#### Scenario: 已删文档的任务

- **WHEN** 异步任务开始处理一份已软删文档
- **THEN** 任务直接结束，不写状态、不调用激活

#### Scenario: 处理成功

- **WHEN** 向量化与激活均成功
- **THEN** 文档状态为 `indexed`，失败字段与失败次数被清空

#### Scenario: 入队依赖不可用

- **WHEN** Redis 或队列服务不可用，上传或重建尝试入队
- **THEN** 请求 MUST 在有限时间内返回非 200 错误，文档 MUST 记录失败阶段与原因，MUST NOT 挂起

## ADDED Requirements

### Requirement: 文档创建必须自动进入处理流水线

新建文档 SHALL 在创建成功后自动进入切片、向量化与索引流程，MUST NOT 要求运营再手动触发一次重建才可用。创建响应 MUST 反映文档处于处理中而非已完成。

#### Scenario: 新建文档

- **WHEN** 运营创建一份新文档
- **THEN** 系统自动排队处理，文档状态从「处理中」走到 `indexed`，无需手动重建

#### Scenario: 创建后查询

- **WHEN** 创建成功后立即查看文档
- **THEN** 页面 MUST 显示处理中状态，MUST NOT 显示「已完成」或 0 分块作为终态

### Requirement: 重建必须返回排队结果且状态如实回落

重建 SHALL 返回本次重建是否成功入队及分块数量；未入队时 MUST 返回失败原因，MUST NOT 返回成功提示。重建开始后文档状态 MUST 回落为处理中，完成前 MUST NOT 显示 `indexed`。

#### Scenario: 重建成功

- **WHEN** 运营点击重建且入队成功
- **THEN** 响应包含分块数与排队状态，页面提示可读的成功结果，MUST NOT 出现 `undefined`

#### Scenario: 重建失败

- **WHEN** 重建入队失败
- **THEN** 响应返回失败原因，页面显示失败并可重试

### Requirement: 文档列表必须报告真实总量

知识文档列表 SHALL 返回服务端总量并按页取数；页面 MUST 显示真实总量与分页控件，MUST NOT 把当前页条数当作总量。

#### Scenario: 文档超过一页

- **WHEN** 文档总数超过单页上限
- **THEN** 页面 MUST 显示真实总量并允许翻页，MUST NOT 静默截断

### Requirement: 知识写入口必须与角色一致

知识库的上传、新建、编辑、重建、删除与恢复入口 SHALL 按当前角色渲染；无权限角色 MUST NOT 看到可点击的写入口，MUST NOT 出现点击后必然 403 的按钮。

#### Scenario: VIEWER 查看知识库

- **WHEN** VIEWER 打开知识库列表
- **THEN** 上传、新建、编辑、重建、删除入口 MUST NOT 渲染，或渲染为禁用并说明无权限

#### Scenario: 管理员查看知识库

- **WHEN** ADMIN 打开知识库列表
- **THEN** 写入口可见，操作结果有成功或失败反馈
