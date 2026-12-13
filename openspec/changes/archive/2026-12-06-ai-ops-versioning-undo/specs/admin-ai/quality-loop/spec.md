# Spec Delta

## ADDED Requirements

### Requirement: 标注变更历史必须可按目标追溯
系统 SHALL 在每次标注创建或修改时写一条审计，记录目标、变更前后值与操作者；管理端 SHALL 能按标注目标查询其历史。MUST NOT 用覆盖写替代历史记录。

#### Scenario: 查询一条标注的历史
- **WHEN** 运营在标注详情中查看历史
- **THEN** 返回按时间倒序的变更记录，至少包含操作者、时间、from/to
