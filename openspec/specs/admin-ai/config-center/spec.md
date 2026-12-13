# admin-ai/config-center Specification

## Purpose

让运营可以在管理端自助调整 AI 行为参数（开关、阈值、模式、检索、模型、配额），每次修改都有版本、原因、审计与回滚，并在多实例部署下收敛生效。

## Requirements

### Requirement: 配置键必须先注册

系统 SHALL 只接受注册表中声明的配置键；未注册键、密钥类键（含 api_key/secret/token/password 语义）、以及类型或范围不合法的值 MUST 被拒绝，且不产生任何写入。

#### Scenario: 写入未注册键

- **WHEN** 调用方 PATCH 一个注册表不存在的 key
- **THEN** 系统返回 4xx，配置表与版本表都不新增记录

#### Scenario: 写入密钥类键

- **WHEN** 调用方试图写入 `DEEPSEEK_API_KEY`、JWT 密钥或数据库连接串
- **THEN** 系统返回 4xx，并记录一条被拒绝的审计

#### Scenario: 越界数值

- **WHEN** 注册表声明某数值项范围为 1–100，调用方提交 0 或 101
- **THEN** 系统返回 4xx，当前值保持不变

### Requirement: 配置写入必须版本化且可回滚

系统 SHALL 为每次成功写入递增版本并保存不可变快照；写入携带期望版本，不匹配时 MUST 返回 409 且不修改任何数据；回滚 SHALL 以新版本恢复历史值，重置 SHALL 以新版本恢复注册表默认值。

#### Scenario: 并发写入冲突

- **WHEN** 两个管理员以同一 expectedVersion 提交不同值
- **THEN** 只有一个成功并产生新版本，另一个返回 409

#### Scenario: 回滚历史版本

- **WHEN** 运营对某个 key 回滚到 v2
- **THEN** 系统生成 v4（当前 v3 + 1），当前值等于 v2 的快照值，并记录回滚原因与来源版本

#### Scenario: 重置为默认值

- **WHEN** 运营对已被覆盖的 key 执行 reset
- **THEN** 系统生成新版本，当前值等于注册表默认值，读取接口的 source 变为 default/env 对应来源

### Requirement: 配置读取必须标识来源与新鲜度

系统 SHALL 按「进程内快照 → Redis 缓存 → DB → 环境变量兜底 → 注册表默认值」解析配置，并在读取接口返回生效值、版本、来源（db/redis-snapshot/env/default）与 stale 标记；Redis 或 DB 不可用时 MUST 继续用最后已知值或兜底值提供读取，MUST NOT 因依赖不可用而让读取失败。

#### Scenario: Redis 不可用

- **WHEN** Redis 断开时调用 GET 配置
- **THEN** 接口返回最后已知值，`stale=true`，HTTP 仍为 2xx

#### Scenario: 从未被覆盖的键

- **WHEN** 某个 key 只有 env 或注册表默认值
- **THEN** GET 返回该兜底值与对应 source，version 为 0

#### Scenario: DB 不可用时启动

- **WHEN** 实例启动时 DB 不可用
- **THEN** 进程仍可启动，读取返回 env/默认值并标记 stale，写入返回非 2xx

### Requirement: 多实例配置必须收敛生效

系统 SHALL 在写入提交后更新本实例快照并广播失效；普通配置 MUST 在 15 秒内、高风险配置 MUST 在 5 秒内对所有实例生效；广播不可用时 MUST 由缓存 TTL 收敛，不得无限期使用旧值。

#### Scenario: 两个实例

- **WHEN** 实例 A 修改一个普通配置
- **THEN** 实例 B 在 15 秒内读到新值

#### Scenario: 高风险配置

- **WHEN** 修改注入检测模式
- **THEN** 所有实例在 5 秒内按新模式生效

#### Scenario: 广播通道不可用

- **WHEN** pub/sub 发送失败
- **THEN** 各实例在 TTL 到期后重新从 DB 读取，不得永久缓存旧值

### Requirement: 配置权限必须分级

系统 SHALL 允许 VIEWER 读取；普通项 SHALL 仅允许 ADMIN 及以上修改；危险项 SHALL 仅允许 SUPER_ADMIN 修改且请求必须携带 confirm；越权写入 MUST 返回 403 且不产生写入。

#### Scenario: VIEWER 写入

- **WHEN** VIEWER 调用 PATCH
- **THEN** 返回 403，配置不变

#### Scenario: ADMIN 修改危险项

- **WHEN** ADMIN 修改注入模式或发布门禁
- **THEN** 返回 403

#### Scenario: SUPER_ADMIN 缺少 confirm

- **WHEN** SUPER_ADMIN 修改危险项但没有 confirm
- **THEN** 返回 4xx，配置不变

### Requirement: 配置写入必须与审计同事务

系统 SHALL 在同一事务内写配置变更与审计记录，审计 MUST 包含 key、from/to、原因、操作者与版本；审计写失败时 MUST 回滚配置变更（fail-closed）。

#### Scenario: 审计写失败

- **WHEN** 审计写入抛错
- **THEN** 配置值与版本都不改变，接口返回非 2xx

#### Scenario: 查看配置历史

- **WHEN** 运营打开某个 key 的版本历史
- **THEN** 看到按时间倒序的版本、值、原因、操作者与来源（update/rollback/reset）

### Requirement: 行为参数必须由配置中心生效

系统 SHALL 让注册表中的行为参数影响运行时：功能开关与发布门禁、注入检测模式、意图阈值与融合权重、SLA、检索参数、模型名与温度、trace 保留期、日/会话 token 配额；消费方 MUST 以配置中心为第一来源，env 仅作兜底。

#### Scenario: 修改检索参数

- **WHEN** 运营把检索 topK 从 8 改为 12
- **THEN** 后续检索请求使用 12，无需重启

#### Scenario: 配置不可读

- **WHEN** 配置中心依赖全部不可用
- **THEN** 消费方使用 env/注册表默认值，并可通过读取接口看到 stale 与兜底来源
