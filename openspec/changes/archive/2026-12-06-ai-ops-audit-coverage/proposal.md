# Proposal

## Why

管理端 AI 的写操作缺少可追责的审计：约 70 个 AI 写接口中只有 25 个写了审计（36%），其中只有 9 个（13%）能在 `/ai-ops/audit` 看到；45 个写接口零审计，知识库内容修改、候选审核、意图示例、客服认领/关闭、安全处置等都无法回答「谁在什么时候改了什么」。根因是审计写入路径分裂（结构化 `AuditLogService` 与松散的 `OperationLogService` 并存）、module/action 常量只覆盖 4 个模块、没有全局采集机制，以及审计页用固定白名单过滤。

## What Changes

- **统一写入路径**：`AuditLogService.record` 作为唯一治理审计入口；module/action 常量移到 `packages/shared` 由前后端共用；保留旧 module 值兼容历史数据。
- **统一采集**：基于 `AsyncLocalStorage` 的请求上下文（actor/role/ip/requestId/route）+ `@Audit({module, action, targetParam, risk})` 装饰器 + 全局拦截器。handler 成功后若服务层未显式写审计，写一条基线审计；显式写入后抑制重复。
- **高风险同事务**：新增 `recordTx`，审计与业务写入同事务；对知识回滚/永久删除、Prompt 激活/回滚、安全处置、候选批量批准等使用 fail-closed。已有 spec 明确 fail-open 的模块（Flow 切换/回滚、簇/告警、评测 promote/cancel）保持 fail-open。
- **覆盖 12 组 45 个零审计接口**：RAG 文档、KB 候选、意图例句、客服会话、客服渠道、反馈、安全、评测/标注、Prompt、Flow、队列、记忆。批量接口写一条聚合审计，中间处理步骤只记「触发 + 队列结果」，不逐 chunk 写。
- **查询与页面**：新增 `GET /admin/operation-logs/facets`（按时间窗的 module/action 聚合，60s 缓存）；`/ai-ops/audit` 删除 module 白名单，改为多选 + action 联动；`/operation-logs` 补 module/action 筛选；新增通用 `AuditTimeline`/`AuditDetailDrawer`。
- **验收方式**：表驱动测试枚举所有 AI 写控制器与 `@Audit` 元数据，断言成功调用写一条、403/400 不写；显式与基线重复为 0。

## Capabilities

### New Capabilities

- `admin-ai/audit-trail`: 规定管理端 AI 写操作的统一审计写入、字段、失败策略、覆盖范围、查询分面与页面可见性。

### Modified Capabilities

- `admin-ai/flow-governance`: 「审计必须可查询」从固定来源清单扩展为按 `admin-ai/audit-trail` 的统一契约覆盖所有 AI 治理模块，新增分面/筛选与未知 module 如实展示场景；既有 bind/switch/rollback 查询口径与 fail-open 语义保持不变。

## Impact

- **API**：`apps/api/src/common/audit/*`、`common/logger/trace-context.ts`、`app.module.ts`、12 组 admin controller/service、`admin/operation-log/*`。
- **Admin**：`app/(dashboard)/ai-ops/audit/page.tsx`、`components/operation-logs/OperationLogListClient.tsx`、新增 `AuditTimeline`、`api/index.ts`、`type/types.ts`。
- **DB**：`admin_operation_logs` 增加可选 `request_id` 与查询复合索引（Prisma migration）。
- **Shared**：`packages/shared` 新增审计常量与类型。
- **范围外**：不改业务语义、不改角色权限模型、不部署生产、不改 env/CI；版本/撤销与配置中心由后续 change 承接。
