# admin-ai/memory-admin Specification

## Purpose
规定 admin 端用户长期记忆的查看与删除契约，满足运营排查与合规删除，同时限制敏感数据暴露。

## Requirements

### Requirement: 记忆必须按用户查看

系统 SHALL 按 userId 返回 `AiUserMemory` 与 `AiMemorySummary`，并展示来源、重要度与版本；MUST 仅允许 SUPER_ADMIN/ADMIN 访问；MUST NOT 展示原始对话或敏感值。

#### Scenario: 查看用户记忆

- **WHEN** 管理员输入 userId
- **THEN** 页面展示 kind/key/value/confidence/importance/status/version/expiresAt/lastUsedAt 与来源

### Requirement: 删除必须可审计

系统 SHALL 支持单条软删、恢复、整用户删除与过期物理清理；上述操作 MUST 写 `AdminOperationLog`，记录操作者、数量与原因。

#### Scenario: 删除用户全部记忆

- **WHEN** SUPER_ADMIN 确认删除
- **THEN** 记忆与摘要被删除，并记录操作者与数量

#### Scenario: 恢复记忆

- **WHEN** 管理员恢复一条已软删的记忆
- **THEN** 记忆回到 ACTIVE 并写审计，记录恢复前后的状态

#### Scenario: 物理清理

- **WHEN** 每日任务物理删除过期或软删超期的记忆
- **THEN** 系统写一条系统审计，记录删除数量与原因

### Requirement: 记忆变更历史必须可查看

系统 SHALL 在管理端展示每条记忆的合并历史，包括旧值、动作、时间与来源；只展示蒸馏值，MUST NOT 展示原始对话或敏感值。

#### Scenario: 打开记忆历史

- **WHEN** 管理员查看一条记忆的详情
- **THEN** 页面展示该记忆的 ADD/UPDATE/DELETE/NO-OP 历史，以及每次变更前后的值

#### Scenario: 无历史

- **WHEN** 一条记忆自创建以来没有发生合并变更
- **THEN** 历史区显示空态说明，不伪造记录

### Requirement: 摘要无数据时必须说明

系统 SHALL 在 `AiMemorySummary` 为空时区分「从未生成 / 生成失败 / 已清理」三种状态并显示对应说明，MUST NOT 暗示摘要已正常工作。

#### Scenario: 摘要为空

- **WHEN** 用户只有偏好/事实且从未生成过摘要
- **THEN** 摘要区显示「尚未生成」空态说明

#### Scenario: 生成失败

- **WHEN** 该会话最近一次摘要生成失败且没有可用摘要
- **THEN** 摘要区显示失败原因分类与「生成失败」说明

#### Scenario: 已清理

- **WHEN** 会话摘要因清空历史被标记为已清理
- **THEN** 摘要区显示「已清理」说明，不提示摘要正在工作

### Requirement: 权限必须 fail-closed

系统 SHALL 在非授权角色访问时返回 403；前端隐藏按钮只是体验，不是权限边界。

#### Scenario: VIEWER 删除

- **WHEN** VIEWER 调用删除接口
- **THEN** 后端返回 403

### Requirement: 摘要必须展示覆盖进度

系统 SHALL 在管理端展示每份摘要覆盖到的消息条数、覆盖率滞后与最近生成时间；MUST NOT 展示越权内容。

#### Scenario: 打开用户摘要

- **WHEN** 管理员查看某用户的摘要
- **THEN** 页面展示已覆盖游标、覆盖率滞后条数与最近生成时间

#### Scenario: 覆盖率滞后

- **WHEN** 会话最新消息游标大于摘要已覆盖游标
- **THEN** 页面显示滞后条数，供管理员判断摘要是否及时

#### Scenario: 摘要为空

- **WHEN** 该用户没有任何摘要
- **THEN** 覆盖进度区与摘要区一致显示空态说明

### Requirement: 记忆质量必须可聚合查看

系统 SHALL 提供只读聚合查询，按时间范围返回事件总数、各动作计数、纠正生效数与 Top keys，可选按天分桶；MUST NOT 返回记忆值或用户原文；MUST 仅允许 SUPER_ADMIN/ADMIN 访问，其他角色返回 403；管理端记忆页 SHALL 展示近 7 天只读卡片，变更历史 SHALL 对纠正事件标注「用户纠正」。

#### Scenario: 管理员查询近 7 天

- **WHEN** ADMIN 查询默认 7 天范围
- **THEN** 返回 200，包含总数、各动作计数、纠正生效数与 Top keys，不含记忆值或用户原文

#### Scenario: 非授权角色访问

- **WHEN** VIEWER 调用聚合查询
- **THEN** 后端返回 403

#### Scenario: 范围内无事件

- **WHEN** 查询范围内没有任何记忆事件
- **THEN** 返回 200 且总数为 0，前端卡片显示明确空态

#### Scenario: 时间参数越界

- **WHEN** 查询的 `days` 小于 1 或大于 90
- **THEN** 请求返回 400，不执行聚合

#### Scenario: 按天分桶不补零

- **WHEN** 请求按天分桶
- **THEN** 只返回有事件的日期，不生成零值日期

#### Scenario: 纠正事件标注

- **WHEN** 变更历史中的事件 `reason='correction'`
- **THEN** 管理端该事件显示「用户纠正」标签

### Requirement: 记忆键治理必须可预览且可回滚

系统 SHALL 提供只读 preview，返回生效 schema、未知键策略、生成的抽取指令、配置来源与版本；管理端记忆页 SHALL 按 `schema.label` → 既有标签 → 原始键 的顺序展示标签，并对未登记与停用键加徽标；键 schema 编辑 MUST 走配置中心版本化保存与 CAS 冲突控制，冲突返回 409；非授权角色 MUST 返回 403。

#### Scenario: 预览生效 schema

- **WHEN** 管理员打开记忆键治理预览
- **THEN** 返回生效 schema、未知键策略、含键字典的抽取指令、来源与版本

#### Scenario: 未登记键徽标

- **WHEN** 一条记忆的 key 不在生效 schema 中
- **THEN** 记忆页仍展示该键，并标注「未登记」

#### Scenario: 停用键徽标

- **WHEN** 一条记忆的 key 在生效 schema 中 `enabled=false`
- **THEN** 记忆页展示该键并标注「已停用」，历史值保持可读

#### Scenario: 标签跟随 schema

- **WHEN** 管理员修改 schema 中某键的 label
- **THEN** 记忆页在下一次加载后使用新标签，未登记键回退既有标签或原始键

#### Scenario: 并发保存冲突

- **WHEN** 两个管理员基于同一版本并发保存 schema
- **THEN** 后写者收到 409，不覆盖先写者的结果

#### Scenario: 非授权访问

- **WHEN** VIEWER 调用记忆键 preview 或保存接口
- **THEN** preview 按配置中心读取权限返回 2xx，保存返回 403
