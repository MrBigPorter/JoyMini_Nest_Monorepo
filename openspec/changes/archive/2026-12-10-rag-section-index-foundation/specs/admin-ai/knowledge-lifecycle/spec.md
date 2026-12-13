# Spec Delta

## ADDED Requirements

### Requirement: 章节结构必须随分块持久化

系统 SHALL 在每条正文写入路径（上传、创建、正文更新、重建、回滚、重新切片）于同一事务写入章节与分块；分块 MUST 带 `sectionIndex`、`headingPath`、`charStart`、`charEnd`。表格与代码块 MUST 作为原子块，MUST NOT 被分块边界切断。重建 MUST 生成新版本并保留旧版本章节与分块。

#### Scenario: Markdown 章节解析

- **WHEN** 一份含 H1–H6 标题的 Markdown 正文入库
- **THEN** 每个分块都带有非空 `headingPath`，且不存在只含标题、没有正文的纯标题分块

#### Scenario: 长表格不被切断

- **WHEN** 一张表格超过单块 token 上限
- **THEN** 分块在表格行边界切分，每个分块重复表头，单元格内容不被截断或丢失

#### Scenario: 写入路径一致

- **WHEN** 正文通过上传、创建、内容更新、重建、回滚或重新切片任一入口写入
- **THEN** 章节与分块在同一事务内完成，任一步失败时两者都不落库

#### Scenario: 重建保留旧版本

- **WHEN** 重建完成新版本的章节与分块写入
- **THEN** 旧版本的章节与分块仍可读取，直到保留期结束

### Requirement: 章节清单必须可查询

管理端 SHALL 按 `activeVersion` 返回有序章节清单（`sectionIndex`、`headingPath`、`title`、`tokenCount`），默认排除 `deletedAt` 非空文档；MUST NOT 返回其他版本或未激活的 staging 版本。

#### Scenario: 查询章节清单

- **WHEN** 管理员查询一份已激活文档的章节清单
- **THEN** 清单按 `sectionIndex` 连续升序返回，字段完整

#### Scenario: 多版本只返回激活版本

- **WHEN** 文档同时存在 staging 版本与旧 activeVersion
- **THEN** 章节清单只包含 `activeVersion` 的章节

#### Scenario: 已删文档

- **WHEN** 文档已软删，且请求未显式要求包含已删文档
- **THEN** 请求返回未找到，不返回章节清单

## MODIFIED Requirements

### Requirement: 正文更新必须保留旧版本

系统 SHALL 以追加新版本的方式更新正文、重建与重新切片，并在保留期内保留旧版本分块与章节；MUST NOT 先删除旧分块再重建，MUST NOT 以 `documentId` 单条件跨版本删除。回滚 SHALL 能在保留期内恢复上一激活版本，章节与分块按同一保留期成对清理。

#### Scenario: 更新后可回滚

- **WHEN** 正文更新完成且尚未超过保留期
- **THEN** 上一版本的分块仍可读取，可执行回滚

#### Scenario: 更新不销毁回滚窗口

- **WHEN** 运营通过内容更新接口修改正文
- **THEN** 旧版本分块保留至保留期结束，不因更新被立即删除

#### Scenario: 重建不删除旧版本

- **WHEN** 运营触发重建或重新切片
- **THEN** 旧 `activeVersion` 的章节与分块保留，直到新版本激活且保留期结束

#### Scenario: 保留期结束成对清理

- **WHEN** 某版本的保留期结束
- **THEN** 该版本的章节与分块同时被清理，不出现只清分块或只清章节的残留

### Requirement: 重建必须返回排队结果且状态如实回落

重建 SHALL 返回本次重建是否成功入队及分块数量；未入队时 MUST 返回失败原因，MUST NOT 返回成功提示。重建 SHALL 以 CAS 创建版本 +1 的 staging 版本，旧 `activeVersion` 在激活前继续服务；并发重建 MUST 只有一个成功。重建开始后文档状态 MUST 回落为处理中，完成前 MUST NOT 显示 `indexed`。

#### Scenario: 重建成功

- **WHEN** 运营点击重建且入队成功
- **THEN** 响应包含分块数与排队状态，页面提示可读的成功结果，MUST NOT 出现 `undefined`

#### Scenario: 重建失败

- **WHEN** 重建入队失败
- **THEN** 响应返回失败原因，页面显示失败并可重试

#### Scenario: 并发重建

- **WHEN** 两次重建请求同时提交
- **THEN** 只有一个进入排队，另一个返回冲突且不产生第二份 staging 版本

#### Scenario: 激活前继续服务

- **WHEN** staging 版本尚未完成向量化与激活
- **THEN** 检索与文档详情继续使用旧 `activeVersion`

#### Scenario: 向量化未完成不激活

- **WHEN** 新版本的向量化尚未完成
- **THEN** 新版本 MUST NOT 被激活，文档状态 MUST NOT 显示 `indexed`
