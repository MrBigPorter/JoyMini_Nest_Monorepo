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
