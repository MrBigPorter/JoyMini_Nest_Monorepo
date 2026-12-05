# Spec Delta

## ADDED Requirements

### Requirement: 簇与告警操作必须可审计

系统 SHALL 对现有写操作写入审计：簇的状态、负责人或修复类型变更，从簇创建回归，告警确认。每条记录 MUST 包含 actor、action、target、from/to（适用时）与 createdAt，并可分别按操作类型与时间查询。审计写入失败 MUST NOT 阻塞操作，但 MUST 以 ERROR 告警并计入可聚合指标。

创建/合并/撤销簇与撤销告警当前不存在对应接口，不在本要求范围；新增这些接口时 MUST 按同一审计契约补齐。

#### Scenario: 簇状态与归属变更留痕

- **WHEN** 管理员修改簇的状态、负责人或修复类型
- **THEN** 生成一条审计记录，包含操作者、动作、目标簇、from/to 与时间

#### Scenario: 从簇创建回归留痕

- **WHEN** 管理员从簇创建回归
- **THEN** 生成审计记录，包含操作者、目标簇、创建的回归标识与时间

#### Scenario: 告警确认留痕

- **WHEN** 管理员确认一条告警
- **THEN** 生成对应审计记录，可按操作与时间查到

#### Scenario: 审计写入失败

- **WHEN** 审计存储写入失败
- **THEN** 簇或告警操作仍然完成，系统 ERROR 告警并增加失败计数
