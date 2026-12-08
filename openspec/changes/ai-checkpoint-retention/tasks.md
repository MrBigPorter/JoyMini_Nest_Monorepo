# Tasks

## 1. 配置项与常量

- [x] 1.1 [Req: 检查点保留期必须可配置] 在配置注册表新增 `checkpoints.retentionDays`（number，默认 90，7–365，env `AI_CHECKPOINT_RETENTION_DAYS`，group `retention`，runtime）；验证：registry 单测覆盖默认值、越界拒绝与注册表自检通过
- [x] 1.2 [Req: 清理必须并发安全、可观测且可一键关闭] 在配置注册表新增 `switches.checkpointRetentionEnabled`（boolean，默认 false，group `switches`，runtime）；验证：registry 单测断言默认值与环境变量兜底
- [x] 1.3 [Req: 孤儿检查点必须被清理] 定义检查点三表名常量与「thread 存在但会话不存在」的 UNION + NOT EXISTS SQL 常量；验证：常量单测或 e2e 实际查询通过

## 2. 维护服务与清理核心

- [x] 2.1 [Req: 清理必须并发安全、可观测且可一键关闭] 新增 `AiCheckpointMaintenanceService`，提供 `{ available, deleteThread }` 注册位；未注册或降级时清理 no-op；验证：单测覆盖已注册、未注册、降级三种状态
- [x] 2.2 [Req: 过期不活跃会话检查点必须被每日清理] 实现过期会话扫描：按 type/threadId/handlerId/status/lastMsgTime 条件取批，CAS 解绑成功后调用 `deleteThread`，每批 200、最多 10 批；验证：单测覆盖过期清理、活跃保留、转人工保留、CAS 未命中跳过、删除失败计数
- [x] 2.3 [Req: 孤儿检查点必须被清理] 实现孤儿 thread 扫描与分批删除（每批 500），并设置 backlog gauge；验证：单测覆盖孤儿删除、被引用 thread 保留、重复执行幂等、backlog 值
- [x] 2.4 [Req: 清理必须并发安全、可观测且可一键关闭] 注册 `ai_checkpoint_retention_deleted_total` / `failed_total`（按 scope）与 `ai_checkpoint_retention_orphan_backlog`；验证：指标注册单测或本地 metrics 端点可见

## 3. 调度与删除路径接线

- [x] 3.1 [Req: 清理必须并发安全、可观测且可一键关闭] 新增每日任务：`30 3 * * *` UTC + `runWithLock('cron:ai_checkpoint_retention', 30min, cb, false)` + try/catch，抢锁失败直接返回；验证：任务单测覆盖抢锁失败不执行、异常不向调度器抛出
- [x] 3.2 [Req: 清理必须并发安全、可观测且可一键关闭] `AiCustomerService.initGraph` 在 postgres 模式注册 `deleteThread`，memory / memory-degraded 注册不可用；验证：单测覆盖两种模式注册结果
- [x] 3.3 新增 `@Global AiCheckpointRetentionModule` 并在 `AppModule` 中于 `AiCustomerModule` 之前导入；验证：`yarn workspace @lucky/api tsc --noEmit` 通过，应用启动无循环依赖报错
- [x] 3.4 [Req: 注销与最后一人退群必须解除检查点绑定] `AuthService.deleteAccount` 在会话删除事务中收集 `threadId`，事务提交后 best-effort 清理（`@Optional()` 注入）；验证：单测覆盖提交后调用、清理失败仍返回成功
- [x] 3.5 [Req: 注销与最后一人退群必须解除检查点绑定] `ChatService.leaveGroup` 在 `remaining === 0` 删除会话前读取 `threadId`，删除后 best-effort 清理；仍有成员时不清理；验证：单测覆盖最后一人清理与共享会话不清理

## 4. 集成验证

- [x] 4.1 [Req: 过期不活跃会话检查点必须被每日清理] 扩展 `test/helpers/qa-db.ts`：创建带 thread 的会话、写入检查点、构造孤儿与清理辅助；验证：helper 在 QA 55432 可创建并清理数据
- [x] 4.2 [Req: 过期不活跃会话检查点必须被每日清理] 新增 e2e：过期会话任务后 `threadId` 为空且三表该 thread 0 行；活跃与转人工会话保留；验证：`npx jest --config ./test/jest-e2e.json --runInBand <file>` 通过
- [x] 4.3 [Req: 孤儿检查点必须被清理] 新增 e2e：手工插入孤儿 thread，任务后三表归零且 backlog 为 0；验证：同一 e2e 命令通过
- [x] 4.4 [Req: 注销与最后一人退群必须解除检查点绑定] 新增 e2e：注销与最后一人退群后对应 thread 被删；清理失败不影响主流程；验证：同一 e2e 命令通过
- [x] 4.5 [Req: 清理必须并发安全、可观测且可一键关闭] 新增 e2e：开关关闭任务 no-op、内存降级 no-op、并发触发只有一轮执行；验证：同一 e2e 命令通过
- [x] 4.6 本地手动验收：开启开关运行任务，核对 `Conversation.threadId` 与三表行数、指标与日志；验证：`yarn workspace @lucky/api tsc --noEmit` 通过 + 定向 Jest 套件全绿 + 手动核对记录

## Workflow follow-up

- 实现与验证通过后运行 `openspec archive ai-checkpoint-retention`
- 生产开启 `switches.checkpointRetentionEnabled` 需另行确认
