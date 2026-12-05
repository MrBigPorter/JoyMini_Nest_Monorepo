# admin-ai/problem-analysis Specification

## Purpose

规定管理端 AI 问题事件与指标窗口的验收流量排除口径，以及告警输入与标注样本的流量分类口径，使运营指标只统计业务流量，并把验收流量单独标记。

## Requirements

### Requirement: 问题事件与运营指标必须区分业务流量与验收流量

系统 SHALL 按会话流量来源分类为 `real`、`sim` 或 `acceptance`。问题事件与指标分母 MUST 排除 `acceptance`；标注/采样行 SHALL 携带该分类，告警输入 SHALL 只使用已排除 `acceptance` 的业务指标。`simulation_support_v1` 仍 SHALL 计入业务流量。窗口内只有验收流量时指标 MUST 返回分母 0 与排除计数/原因，趋势 MUST 呈现空值，MUST NOT 呈现 0% 或把验收算作业务。

#### Scenario: 只有验收流量

- **WHEN** 某 UTC 日只有 `acceptance` 流量的会话
- **THEN** 指标窗口返回分母 0 与排除计数/原因，趋势呈现空值，MUST NOT 呈现 0% 或把该日算作业务样本

#### Scenario: 混合流量日

- **WHEN** 同一窗口同时存在 `real`、`sim` 与 `acceptance` 会话
- **THEN** 业务分母只含 `real` 与 `sim`，标注/采样行中的 `acceptance` 行保留并可单独识别；分析事件与指标不含 `acceptance`

#### Scenario: 队列与样本行

- **WHEN** 标注队列或采样返回会话行
- **THEN** 每行 `source` MUST 如实标记 `real`、`sim` 或 `acceptance`，MUST NOT 把验收流量标成 `real`

#### Scenario: 模拟流量仍计入业务

- **WHEN** 窗口只有 `simulation_support_v1` 会话
- **THEN** 该流量 SHALL 计入业务分母并标记为 `sim`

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
