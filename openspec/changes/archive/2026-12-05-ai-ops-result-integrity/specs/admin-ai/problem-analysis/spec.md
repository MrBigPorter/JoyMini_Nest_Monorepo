# Spec Delta

## ADDED Requirements

### Requirement: 窗口重跑必须清除不再成立的结果

重跑同一指标窗口时，系统 SHALL 以本轮计算结果为准：本轮不再产生的问题事件、不再满足条件的告警、已无事件的聚类 MUST NOT 继续以原状态可见。运行记录 MUST 记录本次操作人；排除计数 MUST 使用明确口径。删除与重建 MUST 在既有重跑锁内完成，重复重跑结果一致。

#### Scenario: 重跑后事件归零

- **WHEN** 某窗口重跑后业务问题事件为 0
- **THEN** 该窗口事件列表 MUST 返回空，MUST NOT 残留旧 ZERO_HIT 或验收流量事件

#### Scenario: 重跑后告警撤销

- **WHEN** 重跑后指标分母不足或不再满足告警条件
- **THEN** 该窗口的旧告警 MUST 被删除或标记失效，MUST NOT 继续出现在告警列表

#### Scenario: 空簇不再展示

- **WHEN** 删除事件后某聚类不再有任何事件
- **THEN** 簇列表 MUST NOT 返回该簇或 MUST NOT 计入待处理，且 MUST NOT 允许从该簇创建回归用例

#### Scenario: 操作人可追溯

- **WHEN** 管理员触发窗口重跑
- **THEN** 运行记录 MUST 记录本次操作人，MUST NOT 沿用首次创建时的操作人

#### Scenario: 排除计数可解释

- **WHEN** 窗口存在验收流量
- **THEN** `excludedAcceptance.events` MUST 表示因验收流量被移除的事件总数，MUST NOT 只表示本轮草稿被过滤数；响应 MUST 另提供 `draftsFiltered` 区分两者

### Requirement: 告警只在指标确实高于基线时产生

告警 MUST 仅在当日值显著高于近 7 天基线且达到最小绝对水位时产生；当日值不高于基线时 MUST NOT 产生「高于基线」告警。告警文案 MUST 与判定方向一致，MUST 同时包含当日值、基线与样本量；重跑后不再满足条件的告警 MUST 撤销。

#### Scenario: 低于基线

- **WHEN** 当日值小于或等于近 7 天基线
- **THEN** 系统 MUST NOT 产生「高于基线」告警

#### Scenario: 显著上升

- **WHEN** 当日值大于基线的 1.5 倍且不低于 20%
- **THEN** 系统 MUST 产生告警，文案 MUST 同时给出当日值、基线与样本量

#### Scenario: 低于绝对水位

- **WHEN** 当日值高于基线但低于 20%
- **THEN** 系统 MUST NOT 产生告警

#### Scenario: 样本不足

- **WHEN** 告警候选的样本量小于 5
- **THEN** 系统 MUST NOT 产生告警
