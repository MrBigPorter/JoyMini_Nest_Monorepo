# Design: ai-checkpoint-retention

## Context

见 `proposal.md — Why`。当前约束：

- `AiCustomerService` 持有私有 `checkpointer`（PostgresSaver，仅在 postgres 模式赋值；memory / memory-degraded 时为 `undefined`，图内部使用 `MemorySaver`）。
- `PostgresSaver` 与 `MemorySaver` 都实现了 `deleteThread(threadId)`。
- 检查点表由 LangGraph 管理：`checkpoints` / `checkpoint_blobs` / `checkpoint_writes`（另有 `checkpoint_migrations`，本次不清理），三表都有 `thread_id` 列。
- `Conversation.thread_id` 是唯一绑定入口，且有唯一约束；`Conversation` 有 `type`（AI/SUPPORT 等）、`handlerId`（null=AI 处理）、`status`、`lastMsgTime`、`createdAt`。
- 已有范式：`RedisLockService.runWithLock` + `@Cron`（参考 `ai-eval-judge-attempt-retention.task.ts`）、配置中心 `define(...)`、`incCounter` / `setGauge`。

## Goals / Non-Goals

**Goals**

- 每日清理过期不活跃 thread，并清理会话已不存在的孤儿 thread。
- 注销与最后一人退群时同步清理 thread，失败不影响主流程。
- 多实例安全、指标可观测、开关默认关闭。

**Non-Goals**

- 不新增 Prisma model 映射检查点表，不改 LangGraph 内部表结构。
- 不按 checkpoint 粒度删除，不清理 `checkpoint_migrations`。
- 不做共享会话的成员级上下文重置。
- 不改变会话行归档策略。

## Decisions

### D1：由 `AiCustomerService` 向维护服务注册删除能力

新增 `AiCheckpointMaintenanceService`（`@Global` 模块内提供），持有 `{ available, deleteThread }` 注册位。`AiCustomerService.initGraph()` 在拿到 saver 后注册：

- postgres 模式注册原始 `PostgresSaver.deleteThread`，`available=true`；
- memory / memory-degraded 模式注册 `available=false`，清理自动 no-op。

选择注册而非让清理模块自行建连接：避免第二个连接池与 `setup()` 成本，也能直接反映运行时降级状态。

### D2：以 `Conversation` 为不活跃判据

检查点表没有可用的业务时间列。过期判定条件：

```
type in (AI, SUPPORT)
threadId != null
handlerId == null            // 转人工待分配或处理中一律跳过
status != 0
lastMsgTime < cutoff (为空则用 createdAt < cutoff)
```

每批 200、每轮最多 10 批。选择 `lastMsgTime` 而不是 `updatedAt`：`updatedAt` 会被非消息操作（标题、状态）刷新，不能代表对话活跃度。

### D3：先 CAS 解绑，再删检查点

对每条候选先执行 `updateMany({ where: { id, threadId: oldThreadId }, data: { threadId: null } })`；`count === 1` 才 `deleteThread(oldThreadId)`。

- 若 CAS 未命中，说明会话刚被并发写入（重新分配或活跃），本轮跳过。
- 若删除失败，会话已解绑但检查点尚存，下一次孤儿扫描会兜底；同时计入失败指标。
- 备选「先删检查点再解绑」被否决：无法阻止图执行在删除后继续写入同一 thread，且解绑失败会留下仍被引用的残留状态。

### D4：孤儿 thread 用单条 SQL + 分批 `deleteThread`

孤儿定义为 `thread_id` 出现在三表任一，且不存在 `Conversation.thread_id = 该值`。用一条 `$queryRaw`（UNION 三表 + NOT EXISTS）取一批最多 500 个 thread，再逐个 `deleteThread`。

SQL 表名集中在单一常量，避免散落；升级 LangGraph 时只需改这一处。不做一条 SQL 直接删三表，是为了复用 saver 的删除语义（含 `checkpoint_writes` 与未来新增表）。

### D5：注销/退群在事务提交后 best-effort 清理

- `AuthService.deleteAccount`：事务内收集将被删除会话的 `threadId`，事务提交后逐个调用维护服务；用 `@Optional()` 注入，保证既有单测直接 `new` 不受影响。
- `ChatService.leaveGroup`：`remaining === 0` 时在删除会话前读取 `threadId`，删除后 best-effort 清理。共享会话（仍有成员）不进入该分支，因此不会重置其他成员上下文。

清理入口统一先检查开关与 `available`，失败只记日志/指标，不抛出。

### D6：配置与开关

| key | 类型 | 默认 | 范围/选项 | env | 分组 |
|---|---|---|---|---|---|
| `checkpoints.retentionDays` | number | 90 | 7–365 | `AI_CHECKPOINT_RETENTION_DAYS` | retention |
| `switches.checkpointRetentionEnabled` | boolean | false | — | `AI_CHECKPOINT_RETENTION_ENABLED` | switches |

均 `appliesAt: runtime`，复用配置中心的版本/审计/回滚。开关默认关闭，关闭时任务与临时清理入口全部 no-op。

### D7：调度与并发

`@Cron('30 3 * * *', { timeZone: 'UTC' })`，用 `runWithLock('cron:ai_checkpoint_retention', 30min, cb, false)`；抢不到锁直接返回。任务整体 try/catch，不向调度器抛出；仅在确有删除时输出汇总日志。

### D8：指标

- `ai_checkpoint_retention_deleted_total{scope=idle|orphan|account|leave}`（counter）
- `ai_checkpoint_retention_failed_total{scope=...}`（counter）
- `ai_checkpoint_retention_orphan_backlog`（gauge，取本批 UNION 实际数量）

## Risks / Trade-offs

- **破坏性删除** → 默认关闭；保留期下限 7 天；CAS 解绑 + 分批；先在本地开启验证，生产开启另行确认。
- **在途图执行与删除竞态**：CAS 只能缩小窗口，无法完全排除删除后仍写入 → 孤儿扫描兜底；窗口足够长（≥7 天）时概率极低。
- **孤儿 SQL 耦合 LangGraph 表名** → 表名集中在常量，e2e 覆盖，升级时检查。
- **配置读取失败导致误用默认 90 天** → 与「非法回落默认」一致，且开关默认关闭，生产启用前已确认保留期。

## Migration Plan

1. 不新增数据库迁移；部署后开关保持关闭。
2. 本地开启开关，构造过期会话 / 孤儿 thread / 注销 / 退群场景验证。
3. 观察指标（deleted / failed / backlog）后，再在生产显式开启；回滚即关闭开关。

## Open Questions

无。
