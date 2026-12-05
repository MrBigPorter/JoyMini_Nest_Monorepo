# Spec Delta

## ADDED Requirements

### Requirement: 回归子集必须可由管理端受控触发

管理端 SHALL 允许 ADMIN/SUPER_ADMIN 在存在变更文档时触发子集回归。触发参数 MUST 由服务端从当前回归状态与服务端配置派生，MUST NOT 接受客户端提供的 `docIds`、`baseRunId`、仓库、分支或 API 基址。同一目标 API MUST 同时只允许一个在途触发；每次触发 MUST 写操作日志；开关关闭时 MUST NOT 派发。

#### Scenario: 管理员触发子集

- **WHEN** ADMIN 在存在变更文档时触发子集回归
- **THEN** 返回 202、触发记录与对应 GitHub 运行链接

#### Scenario: 只读角色触发

- **WHEN** VIEWER 调用触发接口
- **THEN** 返回 403，且不产生触发记录

#### Scenario: 客户端试图指定参数

- **WHEN** 请求携带自定义的 `docIds`、`baseRunId` 或 API 基址
- **THEN** 这些值被忽略，实际输入全部来自服务端派生

#### Scenario: 已有在途触发

- **WHEN** 同一目标 API 已存在进行中的触发
- **THEN** 返回 409，并给出该触发与对应 GitHub 运行信息

#### Scenario: 前置条件不满足

- **WHEN** 没有全量基线、当前无变更、存在待激活文档或受影响用例为 0
- **THEN** 返回 400，并给出对应的可读原因

#### Scenario: GitHub 派发失败

- **WHEN** GitHub API 超时或返回错误
- **THEN** 触发记录标记为失败并释放在途占位，返回 502，管理员可立即重试

#### Scenario: 开关关闭

- **WHEN** `EVAL_TRIGGER_ENABLED` 未开启
- **THEN** 触发接口返回 403，管理端不渲染触发按钮

#### Scenario: 运行完成

- **WHEN** 触发的 GitHub 运行结束
- **THEN** 触发记录进入成功或失败终态，操作日志包含操作人、运行链接与结论
