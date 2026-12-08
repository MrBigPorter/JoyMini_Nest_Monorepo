# Spec Delta

## ADDED Requirements

### Requirement: 记忆质量必须可聚合查看

系统 SHALL 提供只读聚合查询，按时间范围返回事件总数、各动作计数、纠正生效数与 Top keys，可选按天分桶；MUST NOT 返回记忆值或用户原文；MUST 仅允许 SUPER_ADMIN/ADMIN 访问，其他角色返回 403；管理端记忆页 SHALL 展示近 7 天只读卡片，变更历史 SHALL 对纠正事件标注「用户纠正」。

#### Scenario: 管理员查询近 7 天

- **WHEN** ADMIN 查询默认 7 天范围
- **THEN** 返回 200，包含总数、各动作计数、纠正生效数与 Top keys，不含记忆值或用户原文

#### Scenario: 非授权角色访问

- **WHEN** VIEWER 调用聚合查询
- **THEN** 后端返回 403

#### Scenario: 范围内无事件

- **WHEN** 查询范围内没有任何记忆事件
- **THEN** 返回 200 且总数为 0，前端卡片显示明确空态

#### Scenario: 时间参数越界

- **WHEN** 查询的 `days` 小于 1 或大于 90
- **THEN** 请求返回 400，不执行聚合

#### Scenario: 按天分桶不补零

- **WHEN** 请求按天分桶
- **THEN** 只返回有事件的日期，不生成零值日期

#### Scenario: 纠正事件标注

- **WHEN** 变更历史中的事件 `reason='correction'`
- **THEN** 管理端该事件显示「用户纠正」标签
