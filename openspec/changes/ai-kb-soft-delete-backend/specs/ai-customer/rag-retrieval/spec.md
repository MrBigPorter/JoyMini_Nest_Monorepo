# Spec Delta

## ADDED Requirements

### Requirement: 检索必须排除已删除文档

向量检索、分块关键词检索与文档关键词检索 MUST 排除 `deletedAt` 非空的文档；Meili 命中 MUST 按文档标识校验其仍存在、未删除且启用，校验查询失败时 MUST 丢弃全部 Meili 命中。

#### Scenario: 删除后检索不命中

- **WHEN** 一份文档被软删后用户提出相关问题
- **THEN** 向量层、分块关键词层与文档关键词层都不返回该文档

#### Scenario: Meili 残留命中被过滤

- **WHEN** Meili 仍保留已软删文档的分块并被检索命中
- **THEN** 系统按文档标识校验后丢弃该命中，不把文档交给回答模型

#### Scenario: 存活校验失败

- **WHEN** 校验 Meili 命中对应文档是否存活时查询失败
- **THEN** 系统丢弃全部 Meili 命中，只用数据库层结果继续，MUST NOT 返回未校验的 Meili 命中
