# Spec Delta

## ADDED Requirements

### Requirement: 已关闭会话必须可重开
系统 SHALL 允许有写权限的运营把 CLOSED 会话重开为 NORMAL，写入一条系统消息并写审计；MUST NOT 重开非 CLOSED 会话。重开后会话回到待处理列表并重新计算 SLA。

#### Scenario: 重开已关闭会话
- **WHEN** 运营对状态为 CLOSED 的会话执行重开
- **THEN** 会话状态变为 NORMAL，产生系统消息，审计记录操作者与原因
- **AND** 会话重新出现在待处理列表

#### Scenario: 非关闭状态拒绝重开
- **WHEN** 运营对 NORMAL 或等待中的会话执行重开
- **THEN** 返回 409，状态不变

### Requirement: 撤回消息必须保留原文供管理端追溯
系统 SHALL 在撤回消息时保存原文、撤回人与撤回时间；用户侧 MUST NOT 返回原文，管理端 SHALL 可查看撤回前内容。强制撤回 MUST 写审计。

#### Scenario: 管理端查看撤回原文
- **WHEN** 管理员打开一条已撤回消息的详情
- **THEN** 可看到撤回前原文、撤回人与时间
- **AND** 用户端接口仍只返回空内容或撤回提示
