# admin-ai/quality-console Specification

## Purpose

规定管理端 AI 质量台如何如实呈现状态、按角色承载四类决策，并保证质检主流程的每个操作都有可预期的结果与可追溯的证据。

## Requirements

### Requirement: 管理端页面必须如实呈现失败、禁用与未知

页面 SHALL 区分「加载中」「已禁用（无权限或开关关闭）」「请求失败」「无数据」四种状态；空值与未知 SHALL 显示为「未知」或「未检查」。外部运行的覆盖率与跨运行抖动 SHALL 按服务端口径呈现，不得另算；历史运行缺少这些字段时 MUST 显示「未记录」，MUST NOT 显示 0 或「暂无」。MUST NOT 把 403 吞成成功或 `undefined`，MUST NOT 用 0 或「暂无」代替未知，MUST NOT 把前端推断当作后端事实。同一页面的汇总数字与列表 MUST 使用同一口径与同一筛选条件。

#### Scenario: 无权限访问

- **WHEN** 当前角色无权访问某写操作或评测开关关闭
- **THEN** 页面 MUST 显示禁用态与原因，MUST NOT 渲染写入口或成功提示

#### Scenario: 指标未知

- **WHEN** 后端未返回某指标或请求失败
- **THEN** 页面 MUST 显示「未知」或「未检查」，MUST NOT 显示 0

#### Scenario: 前端推断

- **WHEN** 页面根据现有字段推断出某结论
- **THEN** 该结论 MUST 标注「推断」，MUST NOT 与后端事实同等呈现

#### Scenario: 历史运行缺少覆盖率

- **WHEN** 某次运行未记录覆盖率或判定翻转率
- **THEN** 页面 MUST 显示「未记录」，MUST NOT 显示 0、MUST NOT 用其他字段推算

#### Scenario: 历史运行缺少判官状态

- **WHEN** 历史 EXTERNAL 运行未记录 `judgeUnavailable`，但存在判官失败且已判用例为 0
- **THEN** 页面 MUST 显示「判官状态未记录」，MUST NOT 显示「判官正常」，MUST NOT 展示 `0/0` 或 0% 结论

#### Scenario: 两次运行不可比

- **WHEN** 差异接口返回不可比原因
- **THEN** 页面 MUST 展示原因，MUST NOT 渲染差异数字

#### Scenario: 汇总与列表同源

- **WHEN** 页面同时展示汇总卡片与下方列表
- **THEN** 两者 MUST 使用同一筛选条件与同一统计口径，数字不一致时 MUST 解释差异来源

### Requirement: 角色视图必须与决策对应

控制台 SHALL 按节奏拆分为独立入口，每个入口 SHALL 按角色提供默认视图：运营默认分诊队列，质量负责人默认运行、基线与证据，研发默认链路与检索调试，管理者默认趋势与成本；入口之间切换 MUST NOT 改变数据口径。MUST NOT 用单一默认视图承载四类决策，MUST NOT 在缺证据字段时展示百分比。

#### Scenario: 运营进入页面

- **WHEN** 运营角色打开质量台
- **THEN** 默认落在分诊入口，可直接认领与提交

#### Scenario: 质量负责人进入页面

- **WHEN** 质量负责人打开质量台
- **THEN** 默认落在评测入口，看到运行、基线与发布证据，缺证据时列出缺项

#### Scenario: 切换视图

- **WHEN** 同一用户切换视图
- **THEN** 同一运行的数字 MUST 保持一致，不得因视图不同而重算

#### Scenario: 切换入口

- **WHEN** 同一用户从分诊入口切换到评测入口
- **THEN** 同一运行的数字 MUST 保持一致，不得因入口不同而重算

### Requirement: 质检卡片必须可跳过且归因不得被默认值覆盖

跳过操作 SHALL 只移动当前游标，不提交、不回队首；归因初值 SHALL 取该条自身归因或当前筛选条件，切换条目 MUST 重置。MUST NOT 跳回第 1 条，MUST NOT 用固定默认值覆盖已有归因。

#### Scenario: 跳过第一条

- **WHEN** 运营在第一条点击跳过
- **THEN** 游标 MUST 后移到下一条，MUST NOT 停留在第一条

#### Scenario: 按归因筛选后进入

- **WHEN** 运营按某归因筛选后打开质检
- **THEN** 归因初值 MUST 为该筛选值或该条已有归因，MUST NOT 为固定的 `UNKNOWN`

#### Scenario: 切换条目

- **WHEN** 运营从一条切到另一条
- **THEN** 归因选择 MUST 重置为新条目的值

### Requirement: 分诊提交必须防重复且备注可选

同一条记录的提交 SHALL 在请求中禁用重复触发；备注 SHALL 可选且内联输入；认领与处理完成 MUST 在列表与卡片上分开呈现。MUST NOT 使用阻塞式弹窗收集备注，MUST NOT 在取消备注时仍提交，MUST NOT 让已认领记录显示为未处理。

#### Scenario: 双击提交

- **WHEN** 运营双击提交或连按 Enter
- **THEN** 同一条记录 MUST 只发出一次请求

#### Scenario: 取消备注

- **WHEN** 运营打开备注后取消
- **THEN** 系统 MUST NOT 提交该条分诊

#### Scenario: 已认领记录

- **WHEN** 一条记录已被认领但未处理完成
- **THEN** 列表 MUST 显示「已认领」，MUST NOT 显示「待处理」且未区分

### Requirement: 质检证据必须可追溯

质检卡片 SHALL 展示关联链路的失败步骤、错误摘要与建议归因；匹配 MUST 优先按消息标识精确匹配，回退到会话最新时 MUST 标「近似」；链路已清理时 MUST 标「证据已过期」。MUST NOT 在无链路时伪造归因，MUST NOT 展示与当前记录不对应的链路。评测基线 MUST 以可读标识呈现运行时间、模式、用例数与通过率，MUST NOT 只展示运行标识。

#### Scenario: 精确匹配

- **WHEN** 反馈可定位到具体消息的链路
- **THEN** 卡片 MUST 展示该链路中失败步骤的错误摘要

#### Scenario: 仅会话级匹配

- **WHEN** 只能回退到会话最新链路
- **THEN** 证据 MUST 标注「近似」

#### Scenario: 链路已清理

- **WHEN** 关联链路已超过保留期被清理
- **THEN** 卡片 MUST 标注「证据已过期」，MUST NOT 展示其他链路顶替

#### Scenario: 选择评测基线

- **WHEN** 运营打开基线选择器
- **THEN** 每个选项 MUST 至少显示运行时间、模式、用例数与通过率，MUST 标记当前基线

### Requirement: 分页必须在总量缩水后回退

列表 SHALL 在总数缩水导致当前页越界时自动回退到最后一页并重新取数。MUST NOT 停在空页，MUST NOT 把空页判定为「暂无数据」。

#### Scenario: 处理完当前页最后一条

- **WHEN** 当前页最后一条被处理导致总数缩水
- **THEN** 列表 MUST 自动回退并展示上一页数据

#### Scenario: 总数归零

- **WHEN** 筛选结果确实为零
- **THEN** 列表 MUST 显示真正的空状态，不得与越界空页混淆

### Requirement: 控制台入口必须按运营节奏组织

管理端 AI 运营控制台 SHALL 按「从这里开始 / 每天 / 每次发版 / 知识维护 / 故障排查」五个分区组织导航；每个入口 SHALL 只服务一条节奏，跨节奏的数据 MUST 以链接指向对应入口。每个功能页的标题下 SHALL 展示一行中文说明，写清「什么时候来、能做什么」，且说明 MUST 与所在分区一致。旧入口链接 MUST 继续可用并落到对应新入口，深链参数 MUST 保留。MUST NOT 让入口名称与实际用途不一致。

#### Scenario: 值班运营找入口

- **WHEN** 值班运营打开控制台导航
- **THEN** 在「每天」分区看到反馈分诊、转人工、运营指标三个入口，点击分诊直达待处理队列

#### Scenario: 工程准备发版

- **WHEN** 工程准备发版并打开控制台导航
- **THEN** 在「每次发版」分区看到评测、知识质量、人工标注、评测报告四个入口

#### Scenario: 页面头部说明

- **WHEN** 用户打开任一功能页
- **THEN** 标题下展示一行中文说明，内容与该页所在分区的职责一致

#### Scenario: 旧入口兼容

- **WHEN** 用户访问 `/ai-ops/quality?tab=eval` 或 `/ai-ops/quality?tab=knowledge`
- **THEN** 分别重定向到评测入口与知识质量入口，原查询参数不丢失

#### Scenario: 只读角色不越权

- **WHEN** 只读角色打开「每天」或「每次发版」分区
- **THEN** 看不到写操作入口，可访问的只读页面正常展示
