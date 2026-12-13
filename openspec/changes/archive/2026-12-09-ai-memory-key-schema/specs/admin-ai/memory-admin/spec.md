# Spec Delta

## ADDED Requirements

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
