# Design

## Context

知识库的读取路径与写入路径目前不一致：`KnowledgeDocument.deletedAt` 已存在，但只有生成候选一侧使用；主列表、详情、质量统计、域列表、全量重建与三条检索 SQL 都未过滤。删除接口仍物理删除文档及其子表。向量化队列在入队后立刻写 `embedded`，在激活前写 `indexed`，三处入队失败与激活失败只写日志。意图侧保留了一个未注册的 human_support 示例目录、一段不会被执行的 BM25 惩罚与历史表行。

本设计只覆盖后端与数据库；管理端 UI 见后续变更。

## Goals / Non-Goals

**Goals:**

- 删除可恢复，默认读取与检索都不再返回已删文档。
- Meili 删除失败或延迟不会造成检索泄漏。
- 处理失败在文档上可观察、可重试，完成状态只在真实完成后写入。
- 30 天后自动清理已删文档，清理可重入且不与恢复冲突。
- human_support 的代码与数据可安全、可审计地移除。

**Non-Goals:**

- 不新增独立回收站路由、批量恢复或恢复通知。
- 不做 job 级失败列表或重放界面。
- 不改变 `isActive` 的启停语义，不回溯历史删除数据。
- 不修改 Meili 索引结构，不做全量重建。
- 不修改 `tools/eval`。

## Decisions

### 1. 删除采用「数据库先标、Meili 尽力删、检索读时过滤」

删除事务只写 `deletedAt`，保留分块、候选、运行与黄金数据；事务提交后再 best-effort 调用 Meili 删除。检索侧对 Meili 命中按 `documentId` 做一次批量存活校验（存在、未删除、启用），校验失败时丢弃全部 Meili 命中。

选择理由：Meili 删除是异步任务，现有封装在 client 不可用时直接返回，不能作为正确性边界。数据库是权威存储，先标删除能立即生效；读时过滤保证即使 Meili 残留也不会泄漏。

备选：Meili 先删、失败即拒绝删除。该方案把删除可用性绑定到外部依赖，且现有 `deleteDocuments` 不等待任务，仍然无法保证完成，故放弃。备选：事务内写 outbox 异步补偿。当前单服务规模不需要，增加复杂度。

### 2. `deletedAt` 是唯一删除标记，`isActive` 保持启停

列表新增 `status=active|deleted|all`，默认 `active`；`deleted` 只看 `deletedAt`，`isActive` 不参与删除判定。质量统计、域列表、全量重建与详情默认排除已删；域列表按当前状态返回，避免回收站里只有已删文档的域消失。

备选：复用 `isActive` 表达删除。会丢失「禁用但未删除」状态，且与现有页面语义冲突，放弃。

### 3. 恢复以最后已激活版本为目标，状态回到 `chunked`

恢复清除 `deletedAt` 与失败字段，目标版本取 `activeVersion > 0 ? activeVersion : version`，状态置 `chunked`，然后入队 `embed(force=true)`。入队失败只持久化失败，不抛 500。

选择理由：`version` 可能是一个尚未通过激活校验的待发布版本，直接把它推上线会绕过版本门禁；以已激活版本为目标可保证恢复后内容与删除前一致。状态置 `chunked` 是对「索引尚未重建」的诚实表达。

备选：恢复原 `processStatus='indexed'`。Meili 可能已被删除，页面会显示可用但检索为空，放弃。备选：只回填 Meili、不重新向量化。缺少可验证的版本路径，且分块可能已被清理，放弃。

### 4. 处理失败记录在文档上，不建独立 job 表

`KnowledgeDocument` 新增 `processError`、`processFailedAt`、`processFailedStage`、`processAttempts`。入队失败写 `enqueue`；处理器在最后一次尝试失败时写 `embedding`；激活失败写 `activate`。所有状态写入使用 `updateMany({ where: { id, deletedAt: null } })`，已删文档自然 no-op。

选择理由：失败是文档级状态，管理端只需要「这份文档为什么没成功、能否重试」。BullMQ 的 job 数据在 `removeOnComplete` 后不可依赖，且没有对应 UI。

备选：新增失败表。查询与清理成本更高，当前不需要按 job 聚合。备选：直接把异常抛给调用方。异步任务没有调用方，失败仍会丢失。

### 5. 回收站清理是定时服务，不是迁移

新增 `RagRecycleService.purgeExpiredDeleted()`，由每日任务触发。每批 100 篇；每篇先尝试 Meili 删除，失败则跳过本轮；事务内删除候选、运行、黄金数据，再以 `deleteMany({ id, deletedAt: { lte: cutoff } })` 条件删除文档，删除数为 0 时回滚。事务显式超时 30 秒。

选择理由：条件删除同时解决「清理与恢复并发」；先删 Meili 再删数据库，避免留下无法定位的孤儿分块。迁移只做结构变更，生产数据清理保持可审计。

备选：在 Prisma 迁移里 `DELETE`。不可 dry-run、不可分批、失败会阻塞部署，放弃。

### 6. 创建与上传对已删业务键分别处理

手工创建先查 `docId+locale`：存在即返回 409，已删时提示恢复或上传覆盖。上传命中软删行时更新正文并清空 `deletedAt` 与失败字段，实现复活。

选择理由：唯一键冲突不应以 500 暴露；上传本身就是「以文件为准」的语义，复活比新建更符合运营预期。

### 7. 检索在数据库层过滤，在 Meili 层校验

`vectorSearch`、`keywordSearchChunks` 的 SQL 增加 `kd.deleted_at IS NULL`；`keywordSearchDocs` 的 where 增加 `deletedAt: null`。Meili 结果合并前收集 `documentId`，一次 `findMany` 校验；查询异常时 Meili 结果归零，数据库层结果继续。

选择理由：数据库层过滤是主路径；Meili 校验只处理异步删除窗口与删除失败。失败时丢弃 Meili 结果而不是放弃整轮检索，保证回答仍可基于数据库候选生成。

### 8. human_support 用 CLI 清理，默认 dry-run

移除示例文件、BM25 惩罚常量与相关注释。新增 `cleanup-human-support` 脚本：默认打印三张表将删除的行数与样本；`--apply` 才执行精确删除；重复执行幂等。迁移不包含 DELETE。

选择理由：生产数据删除需要先看样本；CLI 可重复、可审计，且不阻塞部署。转人工继续由 `transfer-detector` 的规则与情绪判断触发。

### 9. 权限与审计

删除、恢复均为 ADMIN/SUPER_ADMIN，控制器注入当前用户；服务写操作日志（模块 `knowledge-base`，动作 `delete`/`restore`）。错误信息截断 500 字符，不写堆栈或含凭据的 URL。

## Risks / Trade-offs

- **检索多一次批量查库** → 仅在 Meili 有命中时触发，按主键批量查询，成本可控。
- **恢复不是原子操作** → 先清标记再入队；入队失败时文档已恢复但显示失败，用户可重试。
- **回滚到旧代码会让已删文档重新可见** → 发布说明中标注；数据库层删除标记保留，回滚后需重新部署新版本或手工处理。
- **清理依赖 Meili 可用性** → Meili 不可用时跳过该文档，文档继续保留，不产生孤儿；代价是清理延迟。
- **失败字段可能被并发任务覆盖** → 所有写入使用 `deletedAt: null` 条件，成功路径最后清空，失败路径只在最后一次尝试写。
- **VIEWER 可能看到失败摘要** → 错误截断并去除凭据；如需更严格，后续可在响应层按角色隐藏详情。

## Migration Plan

1. 生成并检查仅含结构变更的 Prisma 迁移：新增四个失败字段与 `deleted_at` 索引。
2. 部署后端；确认列表默认排除已删、删除写标记、恢复可入队。
3. 在生产执行 `cleanup-human-support` 的 dry-run，确认行数与样本后再 `--apply`。
4. 观察一个清理周期，确认 30 天文档被物理清理且 Meili 无孤儿。
5. 回滚策略：代码可回滚；数据库新增列与索引可保留，无需回滚迁移。回滚后已软删文档会重新可见，需在发布说明中提示。
