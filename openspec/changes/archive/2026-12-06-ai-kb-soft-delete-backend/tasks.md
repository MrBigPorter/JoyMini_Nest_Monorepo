# Tasks

## 1. Schema 与迁移

- [x] 1.1 在 `KnowledgeDocument` 新增 `processError`、`processFailedAt`、`processFailedStage`、`processAttempts`，生成迁移并用 `prisma validate` 与人工审阅确认只含结构变更、无 DELETE [Req: 处理失败必须持久化且完成状态不得提前写入]
- [x] 1.2 新增 `deletedAt` 索引与 30 天保留期常量，确认迁移 SQL 只含 `CREATE INDEX` 且常量无 env 依赖 [Req: 默认读取必须排除已删除文档]

## 2. 软删主链路

- [x] 2.1 为列表 DTO 增加 `status=active|deleted|all` 并按状态过滤，单元测试覆盖默认、deleted、all 与「禁用但未删」 [Req: 默认读取必须排除已删除文档]
- [x] 2.2 让详情、质量统计、域列表与全量重建默认排除已删，单元测试覆盖已删详情返回未找到、统计数量下降、域列表随状态变化 [Req: 默认读取必须排除已删除文档]
- [x] 2.3 手工创建先查 `docId+locale`，冲突返回 409 并区分已删提示，单元测试覆盖活跃冲突与软删冲突均非 500 [Req: 上传与创建必须正确处理已删除业务键]
- [x] 2.4 更新、重索引与内容更新在入口拒绝已删文档，单元测试覆盖三类操作均返回明确错误且不改数据 [Req: 默认读取必须排除已删除文档]
- [x] 2.5 删除改为事务写 `deletedAt`、保留子表、best-effort Meili 删除并写操作日志，单元测试覆盖子表数量不变、重复删除幂等、Meili 失败不阻断 [Req: 删除必须写删除标记并保留关联数据]
- [x] 2.6 为删除与恢复加上 ADMIN/SUPER_ADMIN 守卫并注入当前用户，单元或 e2e 测试覆盖 VIEWER 403 与操作日志含操作人 [Req: 删除与恢复必须受角色保护并写操作日志]
- [x] 2.7 上传命中软删行时清空 `deletedAt` 与失败字段，单元测试覆盖复活后不新建重复文档 [Req: 上传与创建必须正确处理已删除业务键]

## 3. 恢复与回收站清理

- [x] 3.1 实现恢复服务与 `PATCH :id/restore`：目标版本取 `activeVersion > 0 ? activeVersion : version`，状态置 `chunked`，入队失败持久化且不抛 500；单元测试覆盖有/无激活版本与入队失败 [Req: 恢复必须清除删除标记并按已激活版本重建索引]
- [x] 3.2 实现 `RagRecycleService.purgeExpiredDeleted()`：30 天截止、每批 100、先 Meili 后事务、条件 `deleteMany` 防恢复竞态、事务超时 30 秒；单元测试覆盖边界、重跑幂等、恢复竞态与 Meili 失败跳过 [Req: 已删除文档必须在保留期后清理且与恢复互斥]
- [x] 3.3 注册每日清理任务，并让 `purgeStaleVersions`、`switchTo`、`rollback` 排除已删文档；单元测试覆盖旧版本不被提前清理、已删文档拒绝激活 [Req: 已删除文档必须在保留期后清理且与恢复互斥]

## 4. 检索过滤

- [x] 4.1 在向量检索与分块关键词 SQL 增加 `deleted_at IS NULL`，在文档关键词 where 增加 `deletedAt: null`；单元测试断言三层查询条件与删除后不命中 [Req: 检索必须排除已删除文档]
- [x] 4.2 在 Meili 命中合并前按 `documentId` 批量校验存活文档，校验失败时丢弃全部 Meili 命中；单元测试覆盖残留命中被过滤与查询失败归零 [Req: 检索必须排除已删除文档]
- [x] 4.3 让 Meili 按文档删除等待任务完成，并让版本删除在 client 不可用时抛错；单元测试覆盖等待调用与不可用时的明确失败 [Req: 删除必须写删除标记并保留关联数据]

## 5. 队列失败可见

- [x] 5.1 处理器开头对已删/不存在文档 no-op；`embedded` 在向量化完成后写，`indexed` 仅在激活成功后写；失败写阶段/原因/时间/次数，且只在最后一次尝试持久化；单元测试覆盖四条路径与成功清空 [Req: 处理失败必须持久化且完成状态不得提前写入]
- [x] 5.2 入队步骤不再提前写 `embedded`；入队失败持久化 `enqueue` 并返回 503；`getChunksByDocId` 排除已删；新增失败写入/清空辅助方法并截断错误信息；单元测试覆盖入队失败与已删 chunk 查询 [Req: 处理失败必须持久化且完成状态不得提前写入]

## 6. human_support 清理

- [x] 6.1 删除 human_support 示例文件、BM25 惩罚常量与相关注释，运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 确认无引用残留 [Req: human_support 不得出现在注册表、示例或分类逻辑中]
- [x] 6.2 新增 `cleanup-human-support` CLI：默认 dry-run 打印三张表行数与样本，`--apply` 精确删除且幂等；脚本测试覆盖 dry-run 不改数据与 apply 删除结果 [Req: human_support 不得出现在注册表、示例或分类逻辑中]

## 7. 集成验收

- [x] 7.1 新增 e2e：删除后默认列表与检索均不命中、`status=deleted` 可见、恢复后重新索引并命中；Meili 不可用时跳过 Meili 断言 [Req: 检索必须排除已删除文档]
- [x] 7.2 新增 e2e：VIEWER 删除/恢复返回 403，管理员操作后操作日志可见 [Req: 删除与恢复必须受角色保护并写操作日志]
- [x] 7.3 运行 `openspec validate ai-kb-soft-delete-backend --strict`、后端目标单测与 e2e，确认 quickwins 质量统计回归仍通过 [Req: 默认读取必须排除已删除文档]

## Workflow follow-up

- 代码评审通过后归档 change，并同步三条主 spec。
- 部署后先运行 human_support 清理 CLI 的 dry-run，确认行数与样本后再 `--apply`。
