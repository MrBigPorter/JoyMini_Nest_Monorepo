# Design

## Context

动机见 `proposal.md`，行为契约见 `specs/admin-ai/audit-trail/spec.md` 与 `specs/admin-ai/flow-governance/spec.md`。

当前实现约束：

- `AdminOperationLog`（表 `admin_operation_logs`）已有 `created_at / admin_id / admin_name / module / action / details / request_ip`，`details` 是序列化 JSON 字符串；索引只有 `adminId`、`(module, action)`、`createdAt`。
- 两条写入路径并存：`AuditLogService.record`（结构化，fail-open，已有失败指标）与 `OperationLogService.log`（松散字符串）。
- `AUDIT_MODULE / AUDIT_ACTION` 只定义 4 个 module；没有全局拦截器或装饰器，审计靠各 service 手动调用。
- `common/logger/trace-context.ts` 已用 `AsyncLocalStorage` 绑定 `traceId / userId`，但只在 client AI 链路使用；admin 请求没有上下文。
- `AdminJwtAuthGuard` 在 guard 阶段把 `{ id, role, username }` 挂到 `request.user`，早于拦截器执行。
- 既有主 spec 对失败语义有明确要求：`admin-ai/flow-governance`、`quality-loop`、`problem-analysis` 要求审计失败 MUST NOT 阻塞主流程；`admin-ai/api-contract` 要求被拒绝的请求不留下审计。本设计不得静默改变这些契约。

## Goals / Non-Goals

**Goals:**

- AI 写接口 100% 有审计，且每次成功调用恰好一条。
- 审计字段统一、操作者只来自凭证；批量接口写聚合记录。
- 失败策略按风险分级，并与既有 spec 的 fail-open 语义一致。
- 审计可按 module/action/actor/target/时间查询与分面，页面不靠白名单。

**Non-Goals:**

- 不改业务语义、不改角色权限模型。
- 不做通用事件溯源；`details` 只保留 target/from/to/reason 等轻量字段，不存完整 before-image。
- 不覆盖非 AI 的管理端写操作（共享设施可复用，但本次只迁移 AI 模块）。
- 不做审计保留期/归档策略、不部署生产、不改 env/CI。

## Decisions

### D1 单一写入入口与共享常量

新建统一入口：`AuditLogService.record`（fail-open）与 `AuditLogService.recordTx`（同事务、fail-closed）。module/action 常量与类型放 `packages/shared`，前后端共用；旧 module 字符串（`ai-ops-clusters`、`ai-ops-alerts`、`ai-eval`、`ai-prompt`）原值保留，避免历史记录与既有查询失效。`OperationLogService.log` 仅保留给登录等非 AI 普通操作，不再新增 AI 调用。

替代方案：继续在各 service 拼字符串 → 前后端枚举漂移、无法枚举验收；放弃。新建独立审计表 → 与现有查询/页面双写、历史割裂；放弃。

### D2 请求上下文扩展

在 `trace-context.ts` 的 `RequestContext` 上增加 `actorId / actorName / role / ip / requestId / route`，提供 `runWithAuditContext` 与 `getAuditContext`。新增全局 `AuditContextInterceptor`，在 `request.user` 已挂载后建立上下文，覆盖 handler 与 service 的整个异步链。

生命周期依据：Nest 执行顺序是 middleware → guard → interceptor → pipe → handler。`AdminJwtAuthGuard` / `RolesGuard` 先于拦截器，因此 401/403 不会进入拦截器，也就不会产生审计，天然满足「被拒绝的请求不得留下审计」。

替代方案：middleware 建立上下文 → 此时还没有用户身份，且无法区分路由元数据；放弃。

### D3 `@Audit` 装饰器 + 全局拦截器（显式 + 基线双保险）

新增 `@Audit({ module, action, targetParam?, risk?, reasonParam?, fromParam?, toParam? })`，元数据经 `SetMetadata` 挂在 handler 上。`AuditInterceptor` 的行为：

1. 无 `@Audit` 元数据 → 直接放行，不写审计。
2. 有元数据 → 在上下文中执行 handler。
3. handler 成功：
   - 若 service 已显式调用 `record` / `recordTx`，上下文中的 `auditHandled` 已置位 → 拦截器跳过基线写入；
   - 否则写一条基线审计，`target` 从 `targetParam` 指定的路由参数或 body 字段提取，提取不到时退化为 `METHOD route`。
4. handler 抛错 → 不写基线审计，原样抛出。

为什么两者都要：45 个接口全量改显式写入容易漏，基线保证「新接口默认有审计」；高风险操作需要 from/to/reason 与同事务语义，必须显式写。`auditHandled` 保证不会重复。

替代方案：只做显式写入 → 新接口容易回归；只做基线 → 无法表达高风险语义与事务；放弃。

### D4 风险分级与 `recordTx`

`record` 保持 fail-open：捕获异常、记 ERROR、`AUDIT_WRITE_FAILURES_TOTAL{module,action}` 计数，不向调用方抛错。`recordTx(tx, params)` 接收 Prisma 事务客户端，在业务事务内写入，失败直接抛出使事务回滚。

| 策略 | 适用操作 | 依据 |
|---|---|---|
| fail-open | 普通 CRUD；Flow bind/switch/rollback；簇/告警；评测 promote/cancel；问题分析 | 既有 spec 明确要求；普通操作不应因审计不可用而不可用 |
| fail-closed（`recordTx`） | 知识回滚、知识永久删除、Prompt 激活/回滚、安全处置、候选批量批准 | 本次新增的高风险操作；既有 spec 未规定失败语义 |

配置中心的写入留到 `ai-ops-config-center`，同样使用 `recordTx`，不在本 change 实现。既有 fail-open 模块 MUST 保持 fail-open，不在本 change 中「顺手收紧」。

### D5 覆盖分组（12 组 45 接口）

| 组 | module 常量 | 代表动作 | 写入方式 |
|---|---|---|---|
| RAG 文档 | `ai-knowledge` | create/update/delete/restore/upload/reindex/content/process | 普通走基线；delete/rollback/reindex 显式（target + from/to） |
| KB 候选 | `ai-kb-candidates` | review/approve/reject/batch-approve/generate | 单条走基线；批量批准显式 + fail-closed |
| 意图示例 | `ai-intent-examples` | replace/append/reindex/rollback | replace 与 rollback 显式（记录句子数变化） |
| 客服会话 | `ai-support-chat` | claim/close/reopen/reply/recall/transfer | close/recall/reopen 显式；其余基线 |
| 客服渠道 | `ai-support-channel` | create/update/toggle | 基线 |
| 反馈 | `ai-feedback` | triage/status | 显式（from/to） |
| 安全 | `ai-security` | triage/rule-toggle | 显式 + fail-closed |
| 评测/标注 | `ai-eval` | dataset CRUD、run/cancel/promote、annotation save | promote/cancel 保持既有显式 + fail-open；其余基线或显式 |
| Prompt | `ai-prompt` | create/update/delete/activate/rollback/versions/sync | activate/rollback 显式 + fail-closed；其余基线 |
| Flow | `ai-flows` | bind/switch/rollback | 沿用既有显式 + fail-open |
| 队列 | `ai-queues` | clean/replay/pause/resume/retry | 显式；把 `void` 改为 await，确保记录不丢 |
| 记忆 | `ai-memory` | delete/restore/purge | 显式；purge 记录数量 |

批量接口（如批量批准候选、reindex-all、queue clean）只写一条聚合记录，目标 id 列表限长 50，超出写数量。异步处理（chunk/embed）只记「触发 + 入队结果」，不逐 chunk 写。

### D6 分面查询与页面

新增 `GET /admin/operation-logs/facets`：

- 入参：`from / to / module? / action?`；
- 出参：`{ window: {from,to}, modules: [{value,count}], actions: [{module,value,count}] }`；
- 时间窗默认 7 天、上限 90 天；结果按时间窗起点分桶缓存 60s；Redis 不可用时直接查库并返回，不因缓存失败报错。

列表接口 `GET /admin/operation-logs` 增加 `module/action/actor/target/from/to` 过滤，既有分页与排序不变。`/ai-ops/audit` 删除 `GOVERNANCE_MODULES` 白名单，module 多选来自 facets，action 随所选 module 联动；新增通用 `AuditTimeline` 与 `AuditDetailDrawer`；label map 查不到时显示原始值。`/operation-logs` 补 module/action 过滤。

### D7 Schema 与索引

`AdminOperationLog` 增加可空 `requestId @map("request_id") @db.VarChar(64)`，并补 `@@index([module, createdAt])`、`@@index([action, createdAt])`、`@@index([adminId, createdAt])`。`details` 结构不变，避免破坏现有读取方；`from/to/reason/target` 仍在 `details` 中。

迁移为纯增量：可空列 + 索引，无回填、无锁表风险。回滚只需回退代码；列与索引保留也不影响旧代码。

替代方案：把 from/to/reason 拆成独立列 → 需要回填历史 `details` 且改动所有读取方，收益不足；放弃。

### D8 迁移顺序与兼容

先上基础设施（常量、迁移、上下文、拦截器、`recordTx`），此时只有已标注接口生效；再按 12 组逐组加 `@Audit` 与显式写入；最后改 facets 与页面。历史 module 值不重命名；`OperationLogService` 旧记录仍可查询。

### D9 可观测性

沿用 `AUDIT_WRITE_FAILURES_TOTAL`；基线写入失败同样计数并记 ERROR。新增 `audit_baseline_total{module,action}` 便于确认「基线是否在兜底」。`recordTx` 失败由业务错误日志带出，不重复计数。

### D10 测试

- 表驱动：枚举所有 AI 写控制器 handler 与 `@Audit` 元数据；断言成功调用恰好写一条、403/400 零条、显式 + 基线不重复。
- 单测：拦截器上下文、`auditHandled` 抑制、基线 target 提取、`recordTx` 回滚、facets 缓存与降级。
- 集成：本地 Postgres + Redis，验证 `requestId` 落库、过滤与分页不重不漏。

## Risks / Trade-offs

- [基线 target 提取是启发式] → 用 `targetParam` 精确指定并在测试中断言；提取不到时记录 `METHOD route`，不阻塞。
- [拦截器与显式写入重复] → `auditHandled` 置位 + 表驱动测试断言恰好一条。
- [AsyncLocalStorage 上下文泄漏] → 只在拦截器内 `run`，不写模块级可变状态；请求结束自动释放。
- [fail-closed 在审计库故障时拒绝高风险操作] → 仅限明确列出的高风险动作，与 spec 一致；普通操作保持可用。
- [facets 全表聚合变慢] → 时间窗 + 复合索引 + 60s 缓存；超窗返回空并提示，不扫全表。
- [批量 target 列表过长] → 限长 50，超出只记数量。
- [队列/Flow 的 `void` 审计在进程退出时丢失] → 改为 await（或纳入事务），并在测试中覆盖。
- [历史 module 值无法与新增枚举统一] → 保留原值 + label map 兼容；不迁移历史数据。

## Migration Plan

1. `packages/shared` 常量 + Prisma 迁移（可空列与索引）。
2. 扩展 trace context、新增拦截器/装饰器、`recordTx`；此阶段无接口行为变化。
3. 按 12 组标注 `@Audit` 并补显式写入；逐组跑表驱动测试。
4. facets API、`/ai-ops/audit` 与 `/operation-logs` 页面改造。
5. 全量类型检查与单测。

回滚：回退代码即可；新增列与索引可保留。不触碰生产环境，上线另行审批。

## Open Questions

无。
