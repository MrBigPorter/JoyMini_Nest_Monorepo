# Tasks

## 1. 审计基础设施

- [x] 1.1 在 `packages/shared` 新增 `AUDIT_MODULE` / `AUDIT_ACTION` 常量与类型，覆盖 12 组模块并保留 4 个旧 module 原值 — 验证：`yarn workspace @lucky/shared check-types` 退出码 0，常量可被 api 与 admin-next 同时导入 [Req: 审计必须覆盖全部 AI 写操作]
- [x] 1.2 Prisma 增补 `AdminOperationLog.requestId`（可空）与 `(module, createdAt)`、`(action, createdAt)`、`(adminId, createdAt)` 索引并生成迁移 — 验证：`yarn workspace @lucky/api prisma migrate dev --name audit_request_id` 成功，`prisma migrate status` 显示已应用 [Req: 审计必须可查询并支持分面]
- [x] 1.3 扩展 `trace-context.ts` 的 `RequestContext`，加入 `actorId/actorName/role/ip/requestId/route` 与 `runWithAuditContext/getAuditContext`，保留旧签名 — 验证：`trace-context.spec.ts` 新增用例通过，旧用例不回归 [Req: 审计记录必须包含可追责字段]
- [x] 1.4 新增 `@Audit({module, action, targetParam, risk, reasonParam, fromParam, toParam})` 装饰器与元数据类型 — 验证：单测断言 `Reflect.getMetadata` 能取到完整元数据 [Req: 审计必须覆盖全部 AI 写操作]
- [x] 1.5 实现全局 `AuditContextInterceptor`：建立上下文、成功后写基线、`auditHandled` 抑制重复、失败不写 — 验证：单测覆盖「无元数据放行 / 成功写一条 / 显式后不重复 / 抛错不写」[Req: 审计必须覆盖全部 AI 写操作]
- [x] 1.6 `AdminJwtAuthGuard` 已挂载的 `request.user` 在拦截器中写入上下文；403/401 不产生审计 — 验证：单测模拟无 user 与错误路径，断言 0 写入 [Req: 被拒绝的请求不得留下审计]
- [x] 1.7 实现 `AuditLogService.recordTx(tx, params)`（同事务、失败抛出），`record` 保持 fail-open 与失败指标 — 验证：单测断言 `recordTx` 抛错时事务回滚；`record` 抛错被吞并计数 [Req: 审计写入必须遵循风险分级失败策略]
- [x] 1.8 把现有 4 个 module 的审计调用切到共享常量，保持字段与行为不变 — 验证：`yarn workspace @lucky/api test -- audit` 通过，既有审计测试不回归 [Req: 审计必须覆盖全部 AI 写操作]
- [x] 1.9 新增 `apps/api/src/common/audit/README.md` 说明 `@Audit` 与 `record/recordTx` 的选择标准与示例 — 验证：文档示例与一个已标注 handler 一致 [Req: 审计必须覆盖全部 AI 写操作]

## 2. 知识库与候选

- [x] 2.1 RAG 文档写接口标注 `@Audit`，delete/rollback/reindex 显式写 target 与 from/to — 验证：成功调用各写一次，`details` 含 target/from/to [Req: 审计必须覆盖全部 AI 写操作]
- [x] 2.2 KB 候选审核接口标注 `@Audit`；批量批准写一条聚合记录并 fail-closed — 验证：批准 50 条只产生 1 条审计，审计失败时批准整体回滚 [Req: 批量写操作必须写一条聚合审计]
- [x] 2.3 知识库/候选单测：表驱动断言成功一条、403 零条、批量聚合 — 验证：`yarn workspace @lucky/api test -- rag kb` 通过 [Req: 审计必须覆盖全部 AI 写操作]

## 3. 意图示例与 Prompt

- [x] 3.1 intent-examples 写接口标注 `@Audit`；replace/rollback 显式记录句子数变化 — 验证：replace 后审计记录含 from/to 数量 [Req: 审计必须覆盖全部 AI 写操作]
- [x] 3.2 Prompt create/update/delete/versions/sync 标注 `@Audit`；activate/rollback 保留显式并改 `recordTx` — 验证：审计库不可用时 activate 返回失败且版本未切换 [Req: 审计写入必须遵循风险分级失败策略]
- [x] 3.3 意图示例/Prompt 单测覆盖显式与基线不重复 — 验证：`yarn workspace @lucky/api test -- intent prompt` 通过 [Req: 审计必须覆盖全部 AI 写操作]

## 4. 客服、渠道与反馈

- [x] 4.1 客服会话 claim/close/reply/recall/transfer 标注 `@Audit`，close/recall 显式写 from/to — 验证：关闭与撤回各产生一条含 before/after 的记录。注：`reopen` 端点当前不存在，归 W3 `ai-ops-versioning-undo` 新增后再补审计，本 change 不扩范围 [Req: 审计必须覆盖全部 AI 写操作]
- [x] 4.2 客服渠道 CRUD/启停与反馈分诊标注 `@Audit`，分诊显式写 from/to — 验证：分诊审计含 before/after 状态 [Req: 审计记录必须包含可追责字段]
- [x] 4.3 客服与反馈单测：成功一条、失败零条、批量/逐条口径正确 — 验证：`yarn workspace @lucky/api test -- support feedback` 通过 [Req: 审计必须覆盖全部 AI 写操作]

## 5. 安全、评测、Flow、队列与记忆

- [x] 5.1 安全分诊使用 `recordTx` fail-closed，并标注 `@Audit` — 验证：审计不可用时分诊失败且状态不变 [Req: 审计写入必须遵循风险分级失败策略]
- [x] 5.2 评测 dataset CRUD、run/cancel/promote 与 annotation 保存标注 `@Audit`；promote/cancel 保持既有 fail-open（已 await，无 `void`）— 验证：审计失败时 promote 仍完成且计入失败指标 [Req: 审计写入必须遵循风险分级失败策略]
- [x] 5.3 Flow register/bind/switch/rollback 标注 `@Audit`，保持 fail-open 并将原 `void operationLog.log` 切到 `AuditLogService.record` — 验证：审计失败时切换仍成功，既有 flow 审计测试通过 [Req: 审计写入必须遵循风险分级失败策略]
- [x] 5.4 队列 clean/replay/pause/resume 标注 `@Audit`，`void` 改 await；clean/replay 写聚合数量。注：无独立 retry 端点，重放即重试，动作统一记 `replay` — 验证：clean 产生一条含数量与目标的审计 [Req: 批量写操作必须写一条聚合审计]
- [x] 5.5 记忆 delete/restore/purge 标注 `@Audit`，purge（按用户删除全部）记录数量 — 验证：三类操作各产生一条可查询记录 [Req: 审计必须覆盖全部 AI 写操作]
- [x] 5.6 上述模块单测覆盖 fail-open / fail-closed 分界 — 验证：`yarn workspace @lucky/api test -- security eval flow queue memory` 通过 [Req: 审计写入必须遵循风险分级失败策略]

## 6. 分面查询

- [x] 6.1 `OperationLogService` 增加 module/action/actor（adminId）/target/requestId/时间过滤并保持既有分页 — 验证：组合过滤返回正确总数，旧参数行为不变 [Req: 审计必须可查询并支持分面]
- [x] 6.2 新增 `GET /admin/operation-logs/facets`，返回 modules/actions 计数，时间窗默认 7 天、缓存 60s、Redis 失败降级直查 — 验证：接口返回分面；停 Redis 后仍 200 [Req: 审计必须可查询并支持分面]
- [x] 6.3 分面与过滤分页单测：不重不漏、未知 module 可查 — 验证：`yarn workspace @lucky/api test -- operation-log` 通过 [Req: 审计必须可查询并支持分面]

## 7. 管理端审计页

- [x] 7.1 admin-next 增加审计 API 客户端（list/facets）、类型与 label map（未知值回退原始值）— 验证：`yarn workspace @lucky/admin-next check-types` 退出码 0 [Req: 审计必须在管理端可见]
- [x] 7.2 `/ai-ops/audit` 删除 `GOVERNANCE_MODULES` 白名单，改为 facets 驱动的 module 多选与 action 联动 — 验证：页面可选 ≥12 个 module，未知 module 不隐藏 [Req: 审计必须在管理端可见]
- [x] 7.3 新增通用 `AuditTimeline` 与 `AuditDetailDrawer`，展示 actor/action/target/from-to/reason/requestId/时间 — 验证：组件测试覆盖空态、未知 module 与详情展开 [Req: 审计必须在管理端可见]
- [x] 7.4 `/operation-logs` 补 module/action 筛选 — 验证：筛选后 URL 与列表结果一致 [Req: 审计必须可查询并支持分面]
- [x] 7.5 页面单测与类型检查 — 验证：`yarn workspace @lucky/admin-next test -- audit` 与 `check-types` 通过 [Req: 审计必须在管理端可见]

## 8. 全量验收

- [x] 8.1 表驱动测试枚举所有 AI 写控制器与 `@Audit` 元数据，断言每个写接口成功后恰好一条审计 — 验证：覆盖清单输出 0 个零审计写接口 [Req: 审计必须覆盖全部 AI 写操作]
- [x] 8.2 表驱动断言 403/400 请求不产生审计 — 验证：所有写接口的拒绝路径审计数为 0 [Req: 被拒绝的请求不得留下审计]
- [x] 8.3 断言显式与基线不重复、批量接口只有一条聚合记录 — 验证：重复计数为 0 [Req: 批量写操作必须写一条聚合审计]
- [x] 8.4 本地 e2e：在知识库、候选、Prompt、客服、安全各做一次写操作，`/ai-ops/audit` 可见并能按 module 过滤 — 验证：页面记录数与数据库一致（5 个 module 均可见；页面 208 条 = DB 208 条；按知识库过滤得 1 条）[Req: 审计必须在管理端可见]
- [x] 8.5 全量回归：`yarn workspace @lucky/api check-types`、`yarn workspace @lucky/admin-next check-types`、相关单测 — 验证：命令退出码 0（api 91 套件 1264 测试、admin-next 4 套件 22 测试通过）[Req: 审计必须覆盖全部 AI 写操作]

## Workflow follow-up

- 评审通过后用 `openspec archive ai-ops-audit-coverage` 归档，delta 同步主 spec。
- 生产部署与开关变更不在本 change 内，另起一次明确批准的操作。
