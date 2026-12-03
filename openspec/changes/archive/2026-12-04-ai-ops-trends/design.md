# Design

## Context

现状（详见 proposal.md 的 Why）：

- 管理端已有三类时间数据：`/ai-ops` 今日快照（请求时聚合）、`/ai-ops/usage` 的 `AiUsageDaily` 按天表、`/ai-analysis` 每日写入的 `AiMetricWindow` 质量指标窗口。没有统一的运营趋势表。
- 评测报告是文件系统 JSON，由 `tools/eval/conversation/daily.sh` 与 `apps/api/scripts/eval-conversation.ts` 产出；`/ai-ops/reports` 直接读取目录。当前读取逻辑只扫描顶层、按 mtime 排序、缺字段时把 `gatePassed` 当成 `false`。
- 运行时约束：NestJS + Prisma（PostgreSQL），已有 `RedisLockService.runWithLock` 与 `@Cron(..., { timeZone: 'UTC' })` 的先例（`ai-analysis.service.ts`）；管理端为 Next.js + ahooks + recharts。
- `AiTrace` 只保留 30 天，`AiUsageDaily` 已按 UTC 日落库；会话、动作、反馈表没有按日聚合。

## Goals / Non-Goals

**Goals:**

- 用一张按 UTC 日的长表承载运营趋势，新增指标不需要改 schema。
- 快照可重算、可补跑、多实例安全；趋势只读快照，不在请求时扫全表。
- 评测报告读取与趋势建立在同一套解析结果上，旧格式不会被误报为失败。
- 前端在缺失、样本不足、不可比时都显示真实状态，不补 0。

**Non-Goals:**

- 不做历史回溯：趋势从上线日开始积累；补跑 CLI 只回填现有表仍能支撑的日期。
- 不新增 KB 候选、RAG 评测、告警、CSAT、按用户下钻。
- 不修改 `admin-ai/insights` 与 `admin-ai/quality-loop` 的既有 Requirement。
- 不引入新的消息队列或外部存储；快照与读取都走现有 PostgreSQL + Redis。

## Decisions

### 1. 每日快照放在新的长表，而不是请求时聚合

新表 `AiOpsMetricDaily`（`ai_ops_metric_daily`）：

```prisma
model AiOpsMetricDaily {
  id             String   @id @default(cuid()) @db.VarChar(32)
  day            DateTime @db.Date
  metric         String   @db.VarChar(48)
  dimension      String   @default("ALL") @db.VarChar(16)
  dimensionValue String   @default("ALL") @db.VarChar(50)
  numerator      Int
  denominator    Int
  value          Float?
  sampleSize     Int
  meta           Json?
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  @@unique([day, metric, dimension, dimensionValue])
  @@index([day, metric])
  @@map("ai_ops_metric_daily")
}
```

备选方案：

- 请求时直接扫 `Conversation` / `AiActionRequest` 聚合：随数据量增长变慢，且无法保存「当时的积压量」类指标。
- PostgreSQL materialized view：刷新语义与多实例锁更难控制，且新增指标要改视图。
- 复用 `AiMetricWindow`：它是 5 个质量指标的固定列结构，扩展会破坏既有消费者。

长表用 `(day, metric, dimension, dimensionValue)` 唯一键做幂等，`numerator/denominator` 保留可复算证据，`value` 允许 `NULL` 表示分母为 0。

### 2. 时间边界与完整日

- 所有快照按 UTC 日切分：`day = [D 00:00Z, D+1 00:00Z)`。
- 快照任务只计算「已结束」的 UTC 日；当天永不入表。
- 趋势接口只返回表中存在的日，不生成日历骨架，因此缺失日天然无点。
- 页面固定标注 `UTC` 与「今日不计入趋势」。

### 3. 快照任务：幂等替换 + 锁 + 补跑

新增模块 `apps/api/src/admin/ai-ops/`：

- `ai-ops-snapshot.service.ts`
  - `snapshotDay(day: 'YYYY-MM-DD')`：按下面的口径查询并组装行；事务内 `deleteMany({ where: { day } })` + `createMany({ data })`，重复执行结果一致。
  - `snapshotRecentDays()`：每次重算最近 3 个完整日，吸收迟到的动作终态；单日 try/catch，失败只记录日志并继续。
- `ai-ops-snapshot.task.ts`：`@Cron('30 2 * * *', { timeZone: 'UTC' })`，用 `RedisLockService.runWithLock('ai-ops:snapshot', ttl, ...)`；锁忙或 Redis 不可用时跳过并记录，不无锁执行。
- `apps/api/scripts/cli/ai-ops-snapshot.ts`：`--date=YYYY-MM-DD` 手工补跑；不传日期时重算最近 3 日。
- `ai-ops.module.ts` 在 `admin.module.ts` 注册；CLI 通过现有 Nest 应用上下文引导。

选择「重算最近 3 日」而不是「只算昨天」：动作终态、反馈状态可能在跨日后才稳定，重算窗口吸收迟到写入，同时成本可控。

### 4. 指标口径

| metric | 分子 | 分母 | 说明 |
|---|---|---|---|
| `session_volume` | 当日创建的 SUPPORT/AI 会话数 | 1 | 排除 `aiMetadata.trafficSource = 'simulation_support_v1'`；Prisma JSON 过滤不足时用参数化 `$queryRaw` |
| `session_volume_sim` | 当日创建的模拟流量会话数 | 1 | 与被排除量保持一致，单独展示 |
| `handoff_rate` | `transferredAt` 落在当日的会话数 | 当日创建或当日转人工的 SUPPORT/AI 会话数 | 与 `ai-insights.service.ts` 共用同一公式，抽成 util，避免 >1；离线转人工只写 JSON，本期不计并在页面注明 |
| `action_success_rate` | `EXECUTED` 且 `executedAt` 在当日的请求数 | 当日进入终态的请求数（EXECUTED 用 `executedAt`，其余终态用 `updatedAt`） | `CONFIRM_CREATED / CONFIRMED` 不是终态，不入分母 |
| `feedback_model_error` / `feedback_service_error` / `feedback_unexpected_transfer` | 按 `failureKind` 计数（`createdAt` 在当日） | 1 | 计数类指标，`sampleSize` 同分子 |
| `feedback_pending` | 截至快照执行时仍为 `PENDING` 且创建早于当日结束的反馈数 | 1 | 是积压量，不是当日新增；页面注明「截至快照执行时」 |
| `sla_waiting_peak` | — | — | `max(waiting)`；`value` 同分子 |
| `sla_breached_ratio` | 当日 `breached > 0` 的分钟数 | 当日有快照的分钟数 | 来自 `SupportSlaSnapshot` |
| `sla_longest_wait` | — | — | `max(longestWait)`，单位秒 |
| `token_total` / `request_count` | `AiUsageDaily` 当日求和 | 1 | 沿用现有页面的主链路、成功流口径 |
| `latency_p50` / `latency_p95` | — | — | `percentile_cont` on `AiTrace.latencyMs`，只算 `source = 'production'` |
| `intent_<intent>` | 该意图的 trace 数 | 当日有意图的 trace 总数 | `dimension = 'intent'`，只算生产流量 |

补充索引（`apps/api/prisma/schema.prisma`）：

- `Conversation`：`@@index([createdAt])`、`@@index([transferredAt])`
- `AiActionRequest`：`@@index([status, updatedAt])`

### 5. 趋势读取接口

`GET /admin/ai-ops/trends?days=7|14|30`（`AdminJwtAuthGuard` + `RolesGuard` + `@Roles(SUPER_ADMIN, ADMIN)`）：

- `days` clamp 到 1..90；默认 30。
- 只查 `day >= todayUTC - days`，按 `day` 升序返回 `AiOpsMetricDaily` 行。
- 响应按 metric 分组为 `series`，每点含 `date`、`value`（可为 `null`）、`numerator`、`denominator`、`sampleSize`。
- 空表返回 `series: []`、`daysWithData: 0`，不造点。
- 服务端只做分组和序列化，不做二次计算；`value` 直接来自快照。

文件：`ai-ops-trends.controller.ts`、`ai-ops-trends.service.ts`、`dto/ops-trends-query.dto.ts`。

### 6. 评测报告读取修复

`apps/api/src/admin/ai-eval/eval-reports.service.ts`：

- 扫描 `EVAL_REPORT_DIR` 下一层：顶层 `*.json` 与 `daily-*/` 内的 `*.json`；跳过 `.feedback.` 文件。
- 解析后按 `generatedAt` 降序；缺失时退回 mtime；同一 `runId` 去重保留最新。
- 统一摘要：`gatePassed: boolean | null`、`mode: string | null`、新增 `schema: 'legacy' | 'v1'`。
- `aggregates` 的 `rate` 一律由 `pass / (pass + fail)` 重算，不信任文件内的 rate。
- 60 秒内存缓存，目录 mtime 变化时失效；避免每次请求全量解析。

新增 `GET /admin/ai-eval/reports/trend?days=30`：

- 复用同一解析结果，按 `generatedAt` 升序输出点：`runId`、`generatedAt`、`datasetVersion`、`mode`、`schema`、`gatePassed`、`conversationCount`、`aggregates`。
- 相邻点比较：`datasetVersion` 缺失或不一致、`schema = 'legacy'`、`manifest.judgeVersion` 变化 → `comparable: false` 并返回 `incomparableReasons`。
- 轻量比较函数放在 `ai-eval/` 内，不复用 `run-comparability.ts`（它面向 DB run 字段）。

### 7. 前端

`apps/admin-next/src/app/(dashboard)/ai-ops/reports/page.tsx` 改为 tab 容器（评测 / 运营），路由与 `canReadEvalReports` 权限不变，`routes.test.ts` 的工程组数量断言不受影响。

新增 `apps/admin-next/src/components/ai-ops/trends/`：

- `DaysToggle.tsx`：7/14/30，视觉复用 `AnalyticsTrendSection` 的本地实现。
- `EvalTrendChart.tsx`：run 级折线 + 指标选择 + 门禁状态；`connectNulls={false}` 断开不可比点。
- `OpsTrendSection.tsx`：KPI 行 + 六组图表（会话量与 token、转人工率与动作成功率、反馈异常堆叠、SLA、延迟 p50/p95、意图分布 Top N）。
- `TrendEmptyState.tsx`：快照未生成、点数不足（<2）、指标不可比三种状态。

数据获取沿用 ahooks `useRequest` + `refreshDeps: [days]`；类型与 API 方法加到 `src/type/types.ts`、`src/api/index.ts`。

诚实呈现：

- `value === null` → 断线 + tooltip「分母为 0 / 数据缺失」，禁止画成 0。
- 比例类样本 < 20、延迟类样本 < 30 → 标注「样本不足」。
- 区间内无快照日 → 顶部提示「最近 X 天无快照」，不补点。
- 固定展示 `UTC` 与「今日不计入趋势」。

### 8. 测试策略

- 后端单元：`ai-ops-snapshot.service.spec.ts` 用 Prisma mock 覆盖每个指标的分子/分母、分母 0 → `null`、模拟流量排除、只算终态、事务内先删后写。
- 报告解析：`eval-reports.service.spec.ts` 用 `mkdtemp` 造真实目录，覆盖日目录、feedback 文件、`generatedAt` 排序、旧格式 `gatePassed = null`、坏 JSON、同 `runId` 去重。
- e2e：`apps/api/test/ai-ops/ops-trends.e2e-spec.ts` 种子数据 → `snapshotDay` → 趋势接口序列正确、VIEWER 403、`days` clamp。
- 前端：扩展 `AiReports.test.tsx`（tab 切换、空态、权限），新增 `OpsTrendSection.test.tsx`（切范围重取、null 不画成 0）。
- Playwright：`navigation.spec.ts` 补 `/ai-ops/reports` 导航覆盖。

## Risks / Trade-offs

- **历史从上线开始** → 页面明确「数据从上线开始积累」；补跑 CLI 可回填，但延迟/意图受 `AiTrace` 30 天保留限制。
- **口径漂移** → 转人工率公式抽成共享 util，`ai-insights` 与新快照同时用，测试两侧都覆盖。
- **离线转人工不计入** → 转人工率偏低，页面注明本期口径。
- **模拟流量** → 默认排除并单列，避免评测流量抬高峰值。
- **反馈积压指标随快照执行时间变化** → 同一天重复重算会得到不同的 `feedback_pending`，以最后一次为准；页面标注「截至快照执行时」。
- **报告目录过大** → 60 秒缓存 + 目录 mtime 失效；只递归一层，避免任意深度扫描。
- **快照窗口只有 3 天** → 超过 3 天才稳定的事件不会被吸收；这是可接受的成本取舍，手工 CLI 可补。

## Migration Plan

1. 先发 schema 迁移（新表 + 索引），确认 `prisma migrate` 成功。
2. 部署 API（新模块不自动回填）；手工执行一次 `--date=<昨天>` 验证，再让 cron 从次日开始积累。
3. 部署前端；运营 tab 在无快照时显示空态，不影响评测 tab。
4. 回滚：先停用 cron 与前端 tab，再回滚 API；表可保留（无写入即无影响），必要时单独 drop。

## Open Questions

无。历史回溯范围、离线转人工口径与 CSAT 均已作为 Non-Goals 明确排除。
