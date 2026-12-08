# Design

## Context

见 `proposal.md`。当前状态与约束：

- 记忆事件由 `AiMemoryService.applyFact` 在用户消息的异步合并链路内写入；纠正判定来自 `hasCorrectionCue`，只在当次合并中生效，事件表无 `reason` 列。
- `ai_memory_events` 已有 `(user_id, kind, key, created_at)` 与 `(created_at)` 索引，按时间范围聚合可走 `created_at` 索引。
- 管理端已有 `GET /v1/admin/ai-memory/users/:userId` 与 `GET /v1/admin/ai-memory/:id/events`，权限为 SUPER_ADMIN/ADMIN，删除类操作仅 SUPER_ADMIN。
- 全局 `ValidationPipe` 开启 `whitelist`、`forbidNonWhitelisted`，且关闭隐式类型转换，查询参数需显式转换。
- 前端记忆页与变更历史抽屉已存在，API 客户端集中在 `apps/admin-next/src/api/index.ts`。

## Goals / Non-Goals

**Goals:**

- 纠正信号以最小增量落库，并可按时间范围聚合，形成可观测的线上质量闭环。
- 聚合结果不扩大数据暴露面：只出现 key、动作、计数与日期。
- 管理端展示独立于按用户查询，统计失败不影响原有排查流程。

**Non-Goals:**

- 不做完整看板、趋势图、告警、导出、按用户/会话质量统计。
- 不回填历史事件，不推断旧事件的 reason。
- 不改变记忆抽取、合并、注入的既有行为。

## Decisions

1. **用既有事件表的 nullable 列承载 reason，而不是新建纠正表。**
   理由：纠正信号天然属于事件；新增列不改变写入路径与事务边界，回滚只需停止读写该列。备选「独立纠正表」会增加一次写入与一致性负担，收益仅是字段隔离。

2. **`corrections` 定义为 `reason='correction'` 且 `action IN (UPDATE, DELETE)`。**
   `NO-OP` 与 `ADD` 即使带纠正线索也不计入「纠正生效」；`reason` 当前只写入 `correction` 一个值，其他值视为未定义。

3. **聚合按需查询，不做预计算日表。**
   事件量级与 90 天上限使按需聚合足够；预计算需要额外任务与回填，且会与事件写入产生一致性窗口。汇总用 Prisma `groupBy`，按天分桶用参数化 `$queryRaw` + `date_trunc('day', created_at)`，日期按 UTC 返回，且只返回有事件的日期。

4. **接口放在 `GET /v1/admin/ai-memory/stats`，复用现有控制器与角色守卫。**
   查询参数：`days`（默认 7，1–90，与 `from/to` 二选一）、`groupBy=day`（可选）、`topKeys`（默认 10，上限 50）。`days` 越界、`from/to` 不完整或跨度超过 90 天返回 400。响应固定为 `range/total/byAction/corrections/topKeys/daily?`，不含任何记忆值或用户原文。

5. **查询参数用 DTO + 显式 `@Type(() => Number)` 转换。**
   全局管道关闭了隐式转换，显式转换可保证 `days`/`topKeys` 为数字；`forbidNonWhitelisted` 使未知参数自然 400。

6. **前端统计卡片使用独立请求，不复用用户记忆请求。**
   卡片只读、近 7 天固定范围，失败时展示紧凑错误态；按用户查询区域保持现状。抽屉仅在 `event.reason === 'correction'` 时显示「用户纠正」标签。

## Risks / Trade-offs

- [90 天内事件量可能较大] → 聚合限制时间跨度、走 `created_at` 索引；后续需要更大范围时再引入日表。
- [UTC 日界与运营本地日不一致] → 响应明确返回 UTC 日期；前端按现有时间展示约定处理，不隐式换算日期桶。
- [旧事件 reason 为空，纠正数偏低] → 明确不回填，界面不暗示历史完整；上线后新事件自然积累。
- [统计接口为新增读路径] → 仅 ADMIN/SUPER_ADMIN，fail-closed；不返回 value/原文，避免扩大敏感面。
- [迁移为增量 nullable 列] → 旧代码兼容；回滚可保留列（无写入即无影响），必要时再删除。

## Migration Plan

1. 新增 Prisma 迁移：`ALTER TABLE "ai_memory_events" ADD COLUMN "reason" VARCHAR(32);`，同步 `schema.prisma`。
2. 先部署 API（写入 reason + 统计接口），管理端卡片对旧数据自然显示空/偏低。
3. 管理端随后发布；统计接口不可用时卡片显示错误态，不影响用户查询。
4. 回滚：先撤管理端展示，再撤 API 读写；列可保留，不影响旧代码。

## Open Questions

无。
