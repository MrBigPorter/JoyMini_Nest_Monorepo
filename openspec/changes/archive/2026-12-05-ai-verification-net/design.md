# Design

## Context

- 管理端 controller 目前 46 个带 `@UseGuards(AdminJwtAuthGuard, RolesGuard)`，但 `ai-analysis`、`ai-prompt`、`operation-log` 三个治理 controller 没有 controller 级测试；`ai-eval`、`ai-ops-*` 已有角色边界单测。
- `test/ai-ops/batch1-permissions.e2e-spec.ts` 已提供「真实 QA API + QA DB/Redis」的权限契约测试骨架；`test/ai-ops/eval-queue.e2e-spec.ts` 已覆盖同 run 重复入队只保留一个 job、进程重启后消费、取消幂等。
- `AiEvalProcessor` 单测已覆盖 job 透传、忽略未知 job、抛错冒泡；`executeRun` 的 FAILED 落库由 dataset spec 覆盖。
- checkpointer 已有单测覆盖初始化失败与写入追踪，但没有「两个实例共享同一 Postgres」的集成证据。
- 断连取消链路：socket 层在房间变空时发出 `AI_CANCEL_REQUESTED`，`AiMessageListener` 持有 `AbortController` 并把 signal 透传给 `chatStream`；handler 每轮检查 `signal.aborted`。现有实现注释明确「断连不等于取消、回复会落库补推」，本轮不改变该产品语义，只验证「收到取消事件后中止链路生效」。

## Goals / Non-Goals

**Goals:**
- 给治理 controller 补角色元数据、DTO 校验与「拒绝时服务不被调用」的单测。
- 用真实 QA API 补 401/403/400 的 HTTP 契约用例。
- 用两个独立 checkpointer 实例证明跨实例状态可读。
- 用取消事件驱动 listener 层集成，证明中止后不再推 token、不再计用量。
- 复用既有队列 e2e，只补缺失断言，避免重复测试。

**Non-Goals:**
- 不新增覆盖率阈值或 CI 门禁。
- 不改变 socket 断连语义，不重写队列或 checkpointer。
- 不引入新测试框架或外部服务。

## Decisions

### D1 单测与 e2e 分工

controller 单测不启动 HTTP：直接实例化 controller + mock service，用 `Reflect.getMetadata(ROLES_KEY)` 断言角色集合，用 `class-validator` 的 `validate()` 断言 DTO 非法，并断言服务未被调用。HTTP 状态码（401/403/400）由 e2e 用真实 QA API 覆盖。理由：单测可离线跑、快；e2e 验证全局 guard/pipe/filter 的真实组合。

替代方案：全部用 Nest `Test.createTestingModule` 起内存 app。放弃原因：仍需 mock 大量依赖，且不覆盖全局前缀与异常过滤器。

### D2 多实例 checkpointer 用真实 Postgres

新增 e2e spec：用 `createCheckpointer()` 创建两个独立实例，A 写入一个唯一 `thread_id`，B 读取并断言一致，结束后清理。理由：要验证的正是持久化共享，mock 掉 PG 等于没测。

替代方案：在单测里用内存 saver 模拟。放弃原因：无法证明跨进程/跨实例可读。

### D3 队列测试复用既有 e2e + 单测

重复投递、重启恢复、取消幂等继续用 `eval-queue.e2e-spec.ts`；processor 抛错与 `executeRun` FAILED 已由现有单测覆盖。本 change 只补「监听器失败原因可查」的断言，不复制已有用例。理由：避免同一行为两套测试，降低维护成本。

### D4 断连取消走 listener 集成而非 socket e2e

测试直接调用 listener 的取消入口触发 `AI_CANCEL_REQUESTED`，用一个可控的 `chatStream` 替身观察 signal 与后续调用，断言：signal 变为 aborted、取消后不再产生用量增量、部分输出保留。理由：socket e2e 需要起 gateway 与客户端，收益低；listener 是取消链路的收口点。

### D5 最小修复原则

只有测试暴露真实缺口时才改实现；每处修复必须在 tasks 中单列，并附失败用例 → 修复 → 用例转绿的记录。不做顺手重构。

## Risks / Trade-offs

- [e2e 依赖本地 QA 栈] → 关键断言尽量下沉到单测；e2e 在 QA 环境不可用时明确跳过并输出原因，不静默通过。
- [真实 Postgres 测试污染数据] → 使用唯一 `thread_id` 前缀，`afterAll` 清理；不写业务表。
- [断连语义存在产品争议] → 本轮只验证「取消事件 → 中止」链路，不改变「断连是否等于取消」的现有决定；若后续要改语义，另开 change。
- [controller 单测不经过 HTTP] → 401/403 的最终状态码仍由 e2e 兜底；单测只钉住角色元数据与「拒绝时无副作用」。
