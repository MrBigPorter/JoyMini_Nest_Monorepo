# Spec Delta

## ADDED Requirements

### Requirement: 安全处置历史必须可按事件追溯
系统 SHALL 在每次安全事件处置时写审计，记录事件、处置前后状态、原因与操作者；管理端 SHALL 能按事件查询处置历史。MUST NOT 只保留事件当前状态。

#### Scenario: 查询安全事件处置历史
- **WHEN** 运营打开一条安全事件的历史
- **THEN** 返回按时间倒序的处置记录，包含状态 from/to、原因、操作者
