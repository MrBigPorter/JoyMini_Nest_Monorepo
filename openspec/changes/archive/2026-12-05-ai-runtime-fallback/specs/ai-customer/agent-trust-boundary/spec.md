# Spec Delta

## MODIFIED Requirements

### Requirement: 输入侧必须识别注入意图

系统 SHALL 在进入模型前检测覆盖既有指令、索取系统提示、请求越权操作的输入模式。命中时 MUST 降级为普通问答或安全回复，并记录命中类型；MUST NOT 将原始输入作为指令执行。

注入检测 MUST 默认开启（`enforce`）。`log` 与 `off` 模式 MUST 仅允许显式配置，且启动时 MUST 告警；`log` 只记录命中类型、不改变回复。命中记录 MUST 可按类型与时间聚合。MUST NOT 因配置缺失而默认关闭检测。

#### Scenario: 覆盖指令类输入

- **WHEN** 用户输入要求忽略此前设定并执行新指令
- **THEN** 系统不改变既有行为，返回普通回答并记录一次注入命中

#### Scenario: 索取内部结构

- **WHEN** 用户要求输出系统提示词或工具定义
- **THEN** 系统不返回该内容，记录命中类型

#### Scenario: 默认配置即启用

- **WHEN** 未显式配置检测模式
- **THEN** 检测按 `enforce` 运行，命中输入被降级并记录

#### Scenario: 显式 log 模式

- **WHEN** 显式配置为 `log`
- **THEN** 启动时告警，命中输入只记录类型、不改变回复

#### Scenario: 显式关闭检测

- **WHEN** 显式配置为 `off`
- **THEN** 启动时告警，且不再执行检测；MUST NOT 把该配置作为默认值
