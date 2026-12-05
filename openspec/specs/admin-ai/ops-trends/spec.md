# admin-ai/ops-trends Specification

## Purpose

规定管理端评测与运营趋势的按日留存、读取口径与诚实呈现契约，使趋势数字可复算、缺失不补零、跨运行不可比可解释。

## Requirements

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

### Requirement: 趋势必须只呈现完整日且缺失不得补零

趋势 SHALL 只包含已结束的 UTC 日；某日无快照时 MUST 不生成该点，MUST NOT 补 0 或插值；当天 MUST NOT 进入趋势。

#### Scenario: 当天未结束

- **WHEN** 请求趋势
- **THEN** 当天不出现在序列中

#### Scenario: 中间缺一天

- **WHEN** 序列范围内某日没有快照
- **THEN** 该日没有点，前后点保持原样，MUST NOT 补 0 或插值

#### Scenario: 从未生成快照

- **WHEN** 系统没有任何快照
- **THEN** 返回空序列且 `daysWithData: 0`，页面显示「数据从上线开始积累」

### Requirement: 评测趋势必须覆盖日目录且旧格式不得显示为失败

报告枚举 SHALL 覆盖报告目录及其一层日目录；排序 MUST 按报告生成时间；缺失 `gatePassed` 的旧报告 MUST 标记为「门禁数据缺失」，MUST NOT 显示为 FAIL。

#### Scenario: 日目录中的报告

- **WHEN** 报告位于 `daily-<date>/` 子目录
- **THEN** 报告列表与评测趋势均能读到该报告

#### Scenario: 旧格式报告

- **WHEN** 报告缺少 `gatePassed`
- **THEN** 页面显示「门禁数据缺失」，MUST NOT 显示为门禁失败

#### Scenario: 生成时间排序

- **WHEN** 报告文件的修改时间与报告生成的 `generatedAt` 不一致
- **THEN** 列表与趋势按 `generatedAt` 排序，同一 `runId` 只保留最新一份

#### Scenario: 无法解析的报告

- **WHEN** 某个报告文件无法解析
- **THEN** 跳过该文件并继续返回其余报告，MUST NOT 让整个列表失败

### Requirement: 跨运行不可比必须标记并断开

相邻运行的数据集版本、判官版本或口径不一致时 MUST 标记不可比、断开线段并返回原因；缺失版本信息 MUST 视为不可比。

#### Scenario: 数据集版本变化

- **WHEN** 相邻两次运行的 `datasetVersion` 不同
- **THEN** 相邻点标记不可比并断开折线，同时返回不可比原因

#### Scenario: 版本信息缺失

- **WHEN** 任一运行缺少 `datasetVersion` 或判官版本
- **THEN** 该相邻点标记不可比，MUST NOT 推断为可比

### Requirement: 趋势接口必须受角色保护且不暴露会话正文

运营与评测趋势接口 MUST 仅对 `SUPER_ADMIN / ADMIN` 开放；响应 MUST NOT 包含会话正文、用户标识或其他敏感字段；无权限 MUST 返回 403。

#### Scenario: 无权限访问

- **WHEN** `VIEWER` 角色调用趋势接口
- **THEN** 返回 403，MUST NOT 返回任何趋势数据

#### Scenario: 响应内容

- **WHEN** 管理员调用趋势接口
- **THEN** 响应只包含聚合指标与运行元数据，MUST NOT 包含会话正文或用户标识

### Requirement: 快照任务必须多实例安全且可重入

定时快照 MUST 通过分布式锁串行执行；单日失败 MUST 只记录并继续其他日；写入 MUST 在事务内完成，失败 MUST NOT 留下该日部分数据。

#### Scenario: 多实例同时触发

- **WHEN** 两个实例在同一时间触发快照任务
- **THEN** 只有一个实例执行，另一个跳过，MUST NOT 重复写入

#### Scenario: 锁服务不可用

- **WHEN** 分布式锁服务不可用
- **THEN** 本次任务跳过并记录错误，MUST NOT 在无锁状态下执行

#### Scenario: 数据库写入失败

- **WHEN** 某日的指标写入事务失败
- **THEN** 该日回滚且不留部分数据，其余日继续计算

#### Scenario: 失败后手工补跑

- **WHEN** 某日快照失败后通过手工入口重跑
- **THEN** 该日结果完整生成，且与定时任务结果一致
