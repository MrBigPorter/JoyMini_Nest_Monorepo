# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: 记忆变更历史必须可查看

系统 SHALL 在管理端展示每条记忆的合并历史，包括旧值、动作、时间与来源；只展示蒸馏值，MUST NOT 展示原始对话或敏感值。

#### Scenario: 打开记忆历史

- **WHEN** 管理员查看一条记忆的详情
- **THEN** 页面展示该记忆的 ADD/UPDATE/DELETE/NO-OP 历史，以及每次变更前后的值

#### Scenario: 无历史

- **WHEN** 一条记忆自创建以来没有发生合并变更
- **THEN** 历史区显示空态说明，不伪造记录
