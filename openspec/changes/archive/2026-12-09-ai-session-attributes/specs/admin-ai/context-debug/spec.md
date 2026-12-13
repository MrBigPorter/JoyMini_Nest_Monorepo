# Spec Delta

## MODIFIED Requirements

### Requirement: 上下文槽位必须按来源只读分类

admin 上下文调试页 SHALL 把会话槽位按“会话事实 / 工具事实 / 其他”三组只读展示；分组 MUST 由后端按当前生效的会话属性 schema 与固定工具事实键计算，旧内置键 MUST 归入“其他”；前端 MUST NOT 自行推断；页面 MUST NOT 提供写入、编辑、保存或触发模型的入口。

#### Scenario: 三类分组

- **WHEN** 调试快照包含当前 schema 中的 `deadline` 与工具事实 `walletBalance`
- **THEN** `deadline` 归入“会话事实”，`walletBalance` 归入“工具事实”

#### Scenario: 未知键归其他

- **WHEN** 快照中的键不在当前会话属性 schema 或工具事实白名单内
- **THEN** 该键归入“其他”

#### Scenario: 旧内置键归其他

- **WHEN** 快照包含已移除的内置键 `codeword`
- **THEN** 该键归入“其他”

#### Scenario: 旧快照回退

- **WHEN** 快照缺少来源分类字段
- **THEN** 所有槽位键归入“其他”，页面正常展示

#### Scenario: 分类跟随 schema 变更

- **WHEN** 管理端从 schema 删除某属性
- **THEN** 该键在后续调试快照中归入“其他”

#### Scenario: 只读约束

- **WHEN** 管理员查看槽位分组
- **THEN** 页面不提供写入、保存或触发模型的按钮
