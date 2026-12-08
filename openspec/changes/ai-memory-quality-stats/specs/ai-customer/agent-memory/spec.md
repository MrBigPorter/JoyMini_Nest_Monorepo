# Spec Delta

## ADDED Requirements

### Requirement: 用户纠正必须留下可聚合的质量信号

系统 SHALL 在用户纠正触发记忆 UPDATE 或 DELETE 时，为该事件记录 `reason='correction'`；`reason` MUST 是既有事件的增量标注，MUST NOT 改变事件既有字段，MUST NOT 写入用户原文或敏感值；历史事件 `reason` 可为空，MUST NOT 回填。

#### Scenario: 纠正触发更新或删除

- **WHEN** 用户明确改口且合并判定为 UPDATE 或 DELETE
- **THEN** 该事件 `reason='correction'`，旧值仍按既有变更历史保留

#### Scenario: 非纠正写入

- **WHEN** 记忆发生普通新增、非纠正更新或系统删除
- **THEN** 该事件 `reason` 为空或不等于 `correction`

#### Scenario: 事件读取不泄露原文

- **WHEN** 管理端读取纠正事件或使用聚合结果
- **THEN** 结果只含 key、动作、reason 等既有字段，不返回用户原文、敏感值或完整对话
