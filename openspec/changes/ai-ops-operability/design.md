# Design

## Context

基线见 `docs/AI-joymini/123-AI运营可用性审计-2026-12-06.md`，动机见 `proposal.md`。当前约束：

- `knowledge_documents` 已有 `process_status`、`process_error/process_failed_at/process_failed_stage/process_attempts`、`active_version`、`parse_checks`，本 change 不新增列。
- `audit_result` 是自由 JSON，目前由 `GET /:id/diff` 写入，没有版本戳；4 篇有值的文档都在创建后被编辑过。
- BullMQ 连接只配了 `connectTimeout`，未关闭离线队列；Redis 断开时 `queue.add` 会缓冲命令并一直等待。
- 管理端已有 `useAiOpsRole()` 与后端 `RolesGuard`，但知识库组件未使用角色。
- 客服工作台已有认领 toast 与滚动保持逻辑，发送/上传/关闭没有 `catch`。

## Goals / Non-Goals

**Goals:**
- 让列表与汇总只呈现一个可解释的质量口径；未采集、失败、未知、空四态分开。
- 依赖失败在有限时间内表现为可解释错误，并留下可重试的失败记录。
- 新建/重建/上传共享同一条处理流水线，重复点击不重复处理。
- 工作台每个写动作都有成功/失败反馈，SLA 与队列页同口径。
- VIEWER 不再看到必然 403 的写入口。

**Non-Goals:**
- 不改 Prisma schema、不改环境变量、不引入新的外部依赖。
- 不重写 BullMQ/Meilisearch 客户端，只调整连接与调用边界。
- 不做生产部署与生产开关变更。

## Decisions

### D1 状态模型：复用字符串状态 + 失败字段

入队失败写 `process_status='failed'`；向量化/激活失败保持最后成功阶段（`chunked`/`embedded`）并写失败阶段、原因、时间、次数。页面用「阶段 + 原因 + 重试」表达失败，不新增状态枚举。
替代方案：新增 Prisma enum → 需要迁移，且与已有字符串写入不兼容，放弃。

### D2 质量列单口径

列表只用解析评分：`parse_checks` 为空 → 「未采集」；有 checks → 分档 + 四项明细入口。`audit_result` 只在校对视图出现，并在写入时带上 `documentVersion` 与 `auditedAt`；列表判断 `audit_result.documentVersion !== version` 即视为「已过期」，不参与当前质量。
替代方案：新增 `audit_version` 列 → 迁移成本高且旧数据无法回填，放弃。

### D3 入队失败快速失败

BullMQ 连接增加 `enableOfflineQueue: false`、`maxRetriesPerRequest: 1`，连接超时保持 3–5s；`rag.service` 的 `queue.add` 外包一层 3s `Promise.race`，超时或抛错时写失败字段并抛 `ServiceUnavailableException`。
替代方案：只依赖 `connectTimeout` → 离线队列仍会缓冲，请求继续挂起，放弃。

### D4 重建契约

`POST /:id/reindex` 返回 `{ queued: boolean, chunksCreated: number, documentVersion: number, error?: string }`；入队前把状态回落到 `chunked`；使用确定性 `jobId = rag:doc:<id>:v<version>` 去重，重复点击返回同一任务结果。前端类型与提示同步改，杜绝 `undefined`。
替代方案：保持 `successCount/failCount` → 与真实语义不符，放弃。

### D5 创建自动流水线

抽取 `enqueueDocumentProcessing(documentId, version)`，由 create/upload/reindex 共用。create 成功后立即入队，状态从 `uploaded` 进入处理中；worker 负责 chunk→embed→activate。确定性 jobId 保证 create 与后续手动重建不会并行处理同一版本。

### D6 角色门控在前端

新增 `lib/ai-ops-permissions.ts` 的知识/评测写能力判断，组件只决定「渲染/禁用」；后端 `RolesGuard` 仍是最终边界。不做服务端下发权限矩阵（范围外）。

### D7 客服写操作反馈

`handleSend`/`handleFileUpload`/`handleClose` 增加 `catch`：失败 `addToast('error', ...)`，发送失败保留输入并把该条乐观消息标为「发送失败·重试」；关闭失败保持会话打开。会话列表读取 `useRequest` 的 `error`，渲染失败面板与重试，替代空态。

### D8 人工 SLA 复用现有字段

`ChatConversation.waitingSeconds` 提供已等待秒数，阈值复用 `/ai-ops/support` 的 `thresholdMinutes`（页面级缓存 60s）。等待中显示倒计时/已等待，超过阈值显示「超 SLA」。不新增后端接口。

### D9 安全模式单一来源

新增 `resolveInjectionMode()`，detector 与管理端 summary 共用；默认 `enforce`，summary 返回 `{ configuredMode, effectiveMode }`。两者不一致时页面展示生效值并提示配置异常。检测行为不变。

### D10 上限与空样本

Outbox 接口返回 `{ items, limit }`，页面标注「最多 N 条」；`formatRate` 在分母为 0 时返回「暂无样本」。队列断开时页面显示「未知/连接失败」，不渲染 0。

### D11 枚举中文化

新增 `lib/ai-labels.ts` 集中放 `processStatus`、`audit severity`、`span type/status`、`outbox status`、`prompt category/status`、`failureKind` 等 label map；保留原值到 `title` 供排查。所有 `Loading...` 改「加载中…」。

## Risks / Trade-offs

- [快速失败在 Redis 启动抖动时暴露更多错误] → 3s 超时 + 页面重试入口 + 后台任务仍可重放。
- [旧 `audit_result` 没有 `documentVersion`] → 视为「已过期/未记录」，不当作当前质量；不尝试回填。
- [create 自动入队与 upload 路径重复处理] → 确定性 jobId 去重，worker 启动时检查当前版本。
- [前端门控与后端角色漂移] → 角色矩阵集中在一个模块，加单测；后端 403 仍是最终边界。
- [SLA 阈值额外请求] → 60s 缓存，失败时降级为「等待中」不显示 breach。

## Migration Plan

1. 后端先合：队列连接参数、快速失败、重建契约、create 入队、outbox `{items,limit}`、security mode 解析。旧前端仍可工作（忽略新增字段）。
2. 前端随后合：类型、提示、门控、SLA、文案。前后端同分支发布。
3. 回滚：回滚代码即可；数据库无新列，失败字段为既有列，无需数据回滚。
4. 不触碰生产环境；上线另行审批。

## Open Questions

无。
