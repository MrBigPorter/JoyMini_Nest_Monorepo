# Tasks

## 1. 数据模型与摘要服务

- [x] 1.1 为 `AiMemorySummary` 增加 `coveredMessageCount Int @default(0)`、`status VarChar(16) @default("ACTIVE")`、`lastErrorCode VarChar(64)?` 并生成 Prisma 迁移；验证：本地 `prisma migrate dev` 通过、迁移文件含三列默认值、既有行可读。[Req: 滚动摘要必须按覆盖进度推进]
- [x] 1.2 新建摘要服务：读取 `status=ACTIVE` 且未过期的摘要；按九段模板调用现有 LLM factory 生成，只取 human/ai 文本，缺失分段填「（无）」，超 1,000 字按句子边界截断，带超时；验证：单测覆盖九段齐全、超长截断、工具原文被排除、解析失败返回失败。[Req: 滚动摘要必须按固定九段生成]
- [x] 1.3 实现游标推进写入：事务内 `pg_try_advisory_xact_lock(hashtext(threadId))`、条件更新（`coveredMessageCount < 新值`）、0 行丢弃、游标越界按消息总数截断并告警；验证：单测覆盖双写只有前进者生效、0 行丢弃、越界截断。[Req: 滚动摘要必须按覆盖进度推进]

## 2. 触发与注入

- [x] 2.1 在 ai-config 注册表新增 `switches.summaryEnabled`（默认关闭）与触发阈值常量（75% / 90% / 超时）；验证：registry 单测通过，开关关闭时 chatStream 不触发摘要生成也不注入。[Req: 滚动摘要必须在预算临界前生成]
- [x] 2.2 扩展 `snapshotBeforeStream` 返回 checkpoint 消息，用 `safeEstimateMessages` 估算历史 token；达到 75% 后台触发、达到 90% 同步兜底（8s 超时、单轮最多一次）；验证：单测覆盖低于 75%、75%、90% 三档与超时路径。[Req: 滚动摘要必须在预算临界前生成]
- [x] 2.3 把摘要从 chatStream 读入 graph state，并在 react 与 general_chat/rag/synthesizer 四条路径作为独立 SystemMessage 注入（检索记忆之后、最近原文之前）；验证：单测断言四路径注入摘要、`state.messages` 不含摘要文本。[Req: 摘要不得污染对话消息]
- [x] 2.4 失败回退：超时/解析失败时本轮使用 `formatContextSummary(contextState, pendingConfirm)` 并写 `lastErrorCode`，同一轮不再重试；验证：单测模拟超时与坏输出，断言回退内容、错误码与只调用一次模型。[Req: 摘要失败必须安全回退]

## 3. 生命周期与审计

- [x] 3.1 `clearConversationSummaries` 改为清空摘要内容并置 `status=CLEARED`，不再删除行；验证：单测断言清空后不进入注入、用户偏好与事实保留。[Req: 滚动摘要生命周期必须成对管理]
- [x] 3.2 注销删除与每日 purge 保持物理删除，并补审计：用户清历史写 `MEMORY_CLEAR`、purge 仅在删除数 >0 时写系统审计；验证：单测断言审计调用条件与字段，无删除时不写。[Req: 滚动摘要生命周期必须成对管理]

## 4. 观测

- [x] 4.1 新增 `ai_summary_generated_total{result}`、`ai_summary_failed_total{reason}`、`ai_summary_injected_total`、`ai_summary_coverage_lag_messages` 与 `event=summary.generate` 结构化日志（只含计数/枚举/耗时）；验证：metrics 渲染单测断言指标名，日志单测断言不含摘要正文。[Req: 滚动摘要必须可观测]

## 5. 管理端

- [x] 5.1 admin 接口返回 `coveredMessageCount/status/lastErrorCode`，用一次批量查询取 `Conversation.lastMsgSeqId` 计算覆盖率滞后；验证：service 单测断言返回字段、批量查询与滞后计算。[Req: 摘要必须展示覆盖进度]
- [x] 5.2 `/ai-ops/memory` 摘要区展示覆盖游标、滞后条数、最近生成时间；空态区分「尚未生成 / 生成失败 / 已清理」；验证：组件测试或 type-check 通过，空态三种文案可观察。[Req: 摘要无数据时必须说明]

## 6. 集成验证

- [x] 6.1 集成测试：同一 thread 并发触发只有前进者写入、90% 同步兜底超时回退、回滚后游标越界截断；验证：jest 集成用例通过。[Req: 滚动摘要必须按覆盖进度推进]
- [x] 6.2 全量验证：`yarn workspace @lucky/api tsc --noEmit` 0 错误、相关 jest 套件全绿、`openspec validate "ai-rolling-summary" --strict` 通过。[Req: 滚动摘要必须可观测]

## Workflow follow-up

- 实现并验证完成后，用 `openspec-archive-change` 归档 `ai-rolling-summary`，同步 delta 到主 spec。
- 提交/推送/部署仅在用户明确要求时执行；不修改 `deploy/.env*`、CI、workflow。
