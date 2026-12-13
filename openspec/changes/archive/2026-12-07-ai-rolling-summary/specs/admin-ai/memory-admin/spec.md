# Spec Delta

## MODIFIED Requirements

### Requirement: 摘要无数据时必须说明

系统 SHALL 在 `AiMemorySummary` 为空时区分「从未生成 / 生成失败 / 已清理」三种状态并显示对应说明，MUST NOT 暗示摘要已正常工作。

#### Scenario: 摘要为空

- **WHEN** 用户只有偏好/事实且从未生成过摘要
- **THEN** 摘要区显示「尚未生成」空态说明

#### Scenario: 生成失败

- **WHEN** 该会话最近一次摘要生成失败且没有可用摘要
- **THEN** 摘要区显示失败原因分类与「生成失败」说明

#### Scenario: 已清理

- **WHEN** 会话摘要因清空历史被标记为已清理
- **THEN** 摘要区显示「已清理」说明，不提示摘要正在工作

## ADDED Requirements

### Requirement: 摘要必须展示覆盖进度

系统 SHALL 在管理端展示每份摘要覆盖到的消息条数、覆盖率滞后与最近生成时间；MUST NOT 展示越权内容。

#### Scenario: 打开用户摘要

- **WHEN** 管理员查看某用户的摘要
- **THEN** 页面展示已覆盖游标、覆盖率滞后条数与最近生成时间

#### Scenario: 覆盖率滞后

- **WHEN** 会话最新消息游标大于摘要已覆盖游标
- **THEN** 页面显示滞后条数，供管理员判断摘要是否及时

#### Scenario: 摘要为空

- **WHEN** 该用户没有任何摘要
- **THEN** 覆盖进度区与摘要区一致显示空态说明
