# Spec Delta

## MODIFIED Requirements

### Requirement: 运营指标必须按完整 UTC 日留存并可重算

系统 SHALL 按 UTC 日持久化运营指标；同一日重算 MUST 整体替换该日结果；分母为 0 时指标值 MUST 为空值，MUST NOT 写 0。

快照业务分母 MUST 只排除 `acceptance` 流量，保留 `real` 与 `sim`，`simulation_support_v1` 计入业务，与 `problem-analysis` 主 spec 的口径一致。可归属会话的指标（会话量、转人工、动作、反馈、延迟、意图）MUST 排除属于验收会话的记录；无法归属会话的指标（SLA 快照、按用户日用量）MUST 保持现有口径，并在趋势诊断中标注「不可隔离 acceptance」，MUST NOT 声称已排除。

快照 MUST 记录被排除的 acceptance 计数与原因。排除计数 MUST 可读取，但 MUST NOT 混入业务指标序列。某日只有验收流量时，可归属会话的指标 MUST 为空值并给出排除原因，MUST NOT 呈现 0% 或把验收流量算作业务；不可归属会话的指标保持原值并带不可隔离标注。

#### Scenario: 重复重算同一天

- **WHEN** 同一 UTC 日的快照任务执行两次
- **THEN** 该日指标只有一份结果，数值以最后一次计算为准，MUST NOT 累加

#### Scenario: 分母为零

- **WHEN** 某指标当日的分母为 0
- **THEN** 趋势接口对该点返回 `value: null`，MUST NOT 返回 0

#### Scenario: 验收流量不进入分母

- **WHEN** 同一 UTC 日同时存在 `real`、`sim` 与 `acceptance` 流量
- **THEN** 可归属会话的业务指标分母只含 `real` 与 `sim`，被排除的 acceptance 计数与原因可读取，且排除计数不出现在业务指标序列中

#### Scenario: 仅模拟流量计入业务

- **WHEN** 某 UTC 日存在 `simulation_support_v1` 流量且没有 acceptance 流量
- **THEN** 该流量计入业务分母，不被排除

#### Scenario: 只有验收流量

- **WHEN** 某 UTC 日只有 `acceptance` 流量
- **THEN** 可归属会话的指标值为空值（分母 0）并给出排除原因，MUST NOT 呈现 0% 或把该日算作业务样本

#### Scenario: 不可隔离的指标

- **WHEN** 快照计算 SLA 或按用户日用量等无会话关联的指标
- **THEN** 指标保持现有口径，趋势诊断标注「不可隔离 acceptance」，MUST NOT 将其计入或声称为已排除
