# Spec Delta

## MODIFIED Requirements

### Requirement: 问题事件与运营指标必须区分业务流量与验收流量

系统 SHALL 按会话流量来源分类为 `real`、`sim` 或 `acceptance`。默认业务口径 MUST 排除 `acceptance`，`simulation_support_v1` 仍 SHALL 计入业务流量；问题分析 SHALL 允许按 `business`（业务流量，默认）、`acceptance`（验收流量）、`all`（全部流量）范围查询运行、指标、问题事件与问题簇，响应 MUST 标注当前范围与纳入/排除计数。业务口径窗口内只有验收流量时指标 MUST 返回分母 0 与排除计数/原因，趋势 MUST 呈现空值，MUST NOT 呈现 0% 或把验收算作业务。标注/采样行 SHALL 携带该分类，告警输入 SHALL 只使用已排除 `acceptance` 的业务指标。

#### Scenario: 只有验收流量

- **WHEN** 某 UTC 日只有 `acceptance` 流量的会话且以默认 `business` 范围查询
- **THEN** 指标窗口返回分母 0 与排除计数/原因，趋势呈现空值，MUST NOT 呈现 0% 或把该日算作业务样本

#### Scenario: 混合流量日

- **WHEN** 同一窗口同时存在 `real`、`sim` 与 `acceptance` 会话
- **THEN** 业务分母只含 `real` 与 `sim`，标注/采样行中的 `acceptance` 行保留并可单独识别；业务范围的分析事件与指标不含 `acceptance`

#### Scenario: 队列与样本行

- **WHEN** 标注队列或采样返回会话行
- **THEN** 每行 `source` MUST 如实标记 `real`、`sim` 或 `acceptance`，MUST NOT 把验收流量标成 `real`

#### Scenario: 模拟流量仍计入业务

- **WHEN** 窗口只有 `simulation_support_v1` 会话
- **THEN** 该流量 SHALL 计入业务分母并标记为 `sim`

#### Scenario: 按验收范围查询

- **WHEN** 某 UTC 日只有 `acceptance` 会话且以 `acceptance` 范围运行或查询
- **THEN** 返回验收口径的指标、问题事件与问题簇，响应标注范围为 `acceptance` 与纳入/排除计数，MUST NOT 呈现「暂无样本」或把验收口径当作业务口径

#### Scenario: 按全部范围查询

- **WHEN** 以 `all` 范围运行或查询同一窗口
- **THEN** 指标与问题事件涵盖 `real`、`sim` 与 `acceptance`，响应标注范围为 `all` 与各类纳入/排除计数，且 MUST NOT 改变同一窗口已有的业务范围结果

## ADDED Requirements

### Requirement: 问题分析必须支持按流量范围统计

分析运行、指标、问题事件与问题簇 MUST 携带流量范围；同一窗口 SHALL 支持按 `business`、`acceptance`、`all` 分别运行与读取结果。管理端页面 MUST 提供流量范围选择并默认业务流量，运行记录 MUST 展示本次范围。请求未传范围时 MUST 默认按 `business` 处理并保持既有行为兼容。

#### Scenario: 同一窗口按三个范围分别运行

- **WHEN** 对同一 UTC 日分别运行 `business` 与 `acceptance` 范围
- **THEN** 两条运行记录并存且各自展示范围，指标、事件与问题簇分别可按范围读取，互不替代

#### Scenario: 未传范围默认业务

- **WHEN** 请求运行或查询时未指定流量范围
- **THEN** 系统按 `business` 范围处理，返回结果与既有业务口径一致

#### Scenario: 页面选择范围

- **WHEN** 管理员打开问题分析页
- **THEN** 流量范围选择默认停在「业务流量」；切换到「验收流量」或「全部流量」后，指标、问题事件与问题簇按所选范围刷新，且运行分析时使用当前所选范围

#### Scenario: 运行记录展示范围

- **WHEN** 查看分析任务运行记录
- **THEN** 每条记录 MUST 展示本次运行使用的流量范围

### Requirement: 各流量范围的分析结果与告警必须隔离

不同流量范围的分析运行、指标、问题事件与问题簇 MUST 互不覆盖。同一范围重跑 MUST 只清理该范围不再成立的结果；重复重跑 MUST 幂等，多实例并发 MUST NOT 产生重复或串写结果。某范围运行失败 MUST 记录 `FAILED`，且 MUST NOT 覆盖其他范围或本范围上次成功的结果。告警 MUST 仅由 `business` 范围产生；`acceptance` 与 `all` 范围 MUST 只展示指标、问题事件与问题簇，MUST NOT 产生或修改告警。

#### Scenario: 重跑验收不影响业务

- **WHEN** 同一窗口已有 `business` 结果后重跑 `acceptance` 范围
- **THEN** 只更新 `acceptance` 范围的运行、指标、问题事件与问题簇，`business` 范围的结果保持不变

#### Scenario: 并发重复重跑

- **WHEN** 同一窗口同一范围被并发或重复触发多次
- **THEN** 结果幂等且不产生重复运行记录、重复事件、重复指标或重复簇，不出现不同范围结果串写

#### Scenario: 某范围失败隔离

- **WHEN** 某一范围的运行在中途失败
- **THEN** 该范围运行记录标记为 `FAILED` 并保留失败原因，其他范围以及该范围上次成功的结果 MUST NOT 被覆盖或删除

#### Scenario: 验收流量不产生告警

- **WHEN** `acceptance` 或 `all` 范围窗口内指标看似异常上升
- **THEN** 系统 MUST NOT 创建或修改任何告警；同一窗口的 `business` 范围告警只依据业务范围指标产生
