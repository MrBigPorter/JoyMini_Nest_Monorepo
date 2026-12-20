# admin-ai/problem-analysis Specification

## Purpose

规定管理端 AI 问题事件与指标窗口的验收流量排除口径，以及告警输入与标注样本的流量分类口径，使运营指标只统计业务流量，并把验收流量单独标记。

## Requirements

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

### Requirement: 零命中必须按意图可解释

`zero_hit_rate` SHALL 按知识型与工具/流程型意图分别统计。工具/流程型意图的零命中 MUST NOT 计入知识缺口，MUST NOT 映射为 `KNOWLEDGE_GAP`；知识型意图零命中 SHALL 计入。问题事件 MUST 保留原始意图；无法判定意图时 MUST 标为 `unknown`，MUST NOT 默认算作知识缺口。

#### Scenario: 工具型意图零命中

- **WHEN** 查订单、退款、改地址等有工具或流程承接的意图发生检索零命中
- **THEN** 该事件 MUST NOT 计入知识缺口，MUST NOT 归因为 `KNOWLEDGE_GAP`

#### Scenario: 知识型意图零命中

- **WHEN** 知识问答、政策或流程解释意图发生检索零命中
- **THEN** 该事件 SHALL 计入零命中率并归因为 `KNOWLEDGE_GAP`

#### Scenario: 意图未知

- **WHEN** 事件没有可判定的意图
- **THEN** 意图 MUST 标为 `unknown`，且 MUST NOT 默认计入知识缺口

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
