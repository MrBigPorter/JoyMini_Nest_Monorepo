# Design

## Context

见 `proposal.md` 的 Why。当前实现约束：

- `apps/api/src/admin/ai-eval/production-sampling.ts` 的 `trafficOf()` 只区分 `simulation_support_v1` 与「其余」，`e2e_acceptance_v1` 因此落成 `real`。
- `apps/api/src/admin/ai-analysis/ai-analysis.service.ts` 的 `collectEvents()` 按时间窗取 `AiAnswerFeedback` 与 `AiTrace`，不读会话流量；`collectMetrics()` 的分母直接是窗口内 trace / conversation 计数，`collectEvents()` 产出的 `ZERO_HIT` 一律进入 `KNOWLEDGE_GAP`。
- `AiTrace` / `AiAnswerFeedback` 只有 `conversationId` 字符串，没有到 `Conversation` 的 Prisma 关系；`Conversation.aiMetadata` 是 JSON。
- `apps/api/src/common/ai/handoff-rate.ts` 已有 NULL 安全的 JSON 过滤写法（`NOT_SIMULATION_TRAFFIC`），可直接复用其模式。
- `AiMetricWindow` 无 metadata 列；指标响应是 `{ windowStart, metrics[] }`，可在读取时附加字段而不改表。
- `AiTrace.intent` 存的是意图路由标签（`intent-domain-registry.ts`）：`order` / `wallet` / `coupon` / `user` / `product` / `lucky-draw` / `kyc` / `rag` / `general`，不是 `flow-types.ts` 的 `FlowType`。`rag` 必然走检索；其余业务标签只有「资讯型问题」才走知识预取；`general` 走纯 LLM，从不检索。历史行还可能存在 `lucky`、`supervised`，且没有迁移会改写它们。

## Goals / Non-Goals

**Goals:**

- 用一份共享分类函数统一「会话流量 → real / sim / acceptance」，采样与分析的字符串常量不再各写一份。
- 分析窗口在采集阶段就排除 acceptance，使事件、分类、告警、指标与聚类都不再看到验收流量。
- 零命中按意图分类统计，并把拆分结果作为可读指标行返回。
- 不新增表、不新增外部依赖；历史指标可通过既有幂等 `runWindow` 重算。

**Non-Goals:**

- 不清理历史已生成的 acceptance 问题簇（聚类数据不回填）。
- 不改 `ai_ops_metric_daily` 表结构；趋势通过既有的「分母 0 → null」契约呈现空值。
- 不修告警方向/文案（L0 bug，另行直接修）；本 change 只保证告警读到的指标已排除验收流量。
- 不改标注队列的样本派生逻辑（由进行中的 `annotation-production-queue` 负责），只统一其流量分类函数。

## Decisions

### 1. 共享流量分类放在 `common/ai/traffic-source.ts`

新增纯函数模块，导出：

- `E2E_ACCEPTANCE_TRAFFIC_SOURCE = 'e2e_acceptance_v1'`
- `SIMULATION_TRAFFIC_SOURCE`（从 `handoff-rate.ts` 复用或 re-export，避免重复字面量）
- `trafficKindOf(aiMetadata: unknown): 'real' | 'sim' | 'acceptance'`
- `ACCEPTANCE_TRAFFIC` / `NOT_ACCEPTANCE_TRAFFIC` 的 NULL 安全 Prisma 过滤片段（照抄 `NOT_SIMULATION_TRAFFIC` 的 `Prisma.AnyNull` 处理）

理由：字符串常量目前散落在采样与分析两处，继续各写一份必然漂移；NULL 安全过滤已有先例，复用比重新发明可靠。备选「在每处各加一个 if」被否，因为分类规则会继续扩展（未来可能有更多验收/演示来源）。

### 2. 分析侧两阶段分类，避免 N+1 与 JSON 过滤扩散

`collectEvents()` 先按现有逻辑取 feedback、trace、security 与窗口内既有问题事件，收集所有非空 `conversationId`；再与「窗口内 `createdAt` 的会话」取并集，用一次 `conversation.findMany({ where: { AND: [{ OR: [{ id: { in: ids } }, { createdAt: { gte: start, lt: end } }] }, ACCEPTANCE_TRAFFIC] }, select: { id: true, createdAt: true } })` 得到本窗口的 acceptance 会话集合。之后：

- 采集：acceptance 会话的 feedback/trace MUST NOT 生成问题事件；`conversationId` 为空的事件无法归属，按 `real` 保留（锁定口径）；
- 分母：`collectMetrics()` 的 `replies` / `ragEligible` / `conversations` / `tracesByIntent` 统一加 `conversationId: { notIn: acceptanceIds }`（会话计数用 `id: { notIn: acceptanceIds }`）；
- 重跑清理：本轮采集前删除该窗口既有的 acceptance 事件，以及旧的非知识型 `ZERO_HIT`（含 `intent = null`），避免它们继续参与聚类；
- 排除计数：被排除的事件/trace/conversation 数写入 `AiAnalysisRun.metadata.excludedAcceptance`，由 `GET /metrics` 读取透出。

理由：`AiTrace` 没有 relation，直接对每行做 JSON 关联会 N+1；两阶段查询把额外成本固定为一次 `findMany`。备选「给 schema 加 relation/列」被否，超出本 change 范围。

### 3. 验收流量在采集阶段整体排除，而不是事后过滤

acceptance 不再进入 `AiProblemEvent`，因此不会进入聚类、告警与事件列表。`GET /metrics` 额外返回：

```ts
{
  windowStart,
  metrics,
  excluded: {
    acceptance: { events: number, traces: number, conversations: number },
    reason: 'acceptance_traffic_excluded',
  },
}
```

`excluded` 是纯增量字段，其计数来自 `AiAnalysisRun.metadata.excludedAcceptance`（run 时持久化，进程重启不丢）；旧 run 没有该字段时返回 `null`，表示「未知」而不是 0。分析页在分母为 0 时显示该原因。

理由：如果只从分母剔除但保留事件，聚类与告警仍会被验收噪声污染，等于只修了一半。备选「事件落库并标 metadata.traffic」被否，因为 `AiProblemEvent` 无流量列，JSON 标记无法被聚类/告警稳定消费。

### 4. 零命中的意图分类用白名单，未知不猜

新增 `classifyIntent(intent: string | null | undefined): 'knowledge' | 'tool' | 'unknown'`（与流量分类同模块或 `ai-analysis` 内小工具）：

- 归一化大小写与空白后，`rag` 为知识型；
- `order` / `wallet` / `coupon` / `user` / `product` / `kyc` / `lucky-draw`（及历史别名 `lucky`）为工具/流程型；
- `general`、`null` / 空白、历史 `supervised`、`POLICY` / `GENERAL` 等 FlowType 或无法识别的值归 `unknown`。

`ZERO_HIT` 事件只在知识型意图下生成（`general` 从不检索，不能因为固定 `rag` span 的 `sourceCount=0` 被误报）；同时要求 `metadata.retrieval.attempted !== false`（缺失按已尝试兼容历史）。`zero_hit_rate` 的 `ALL` 行分子/分母只统计知识型且实际尝试检索的 trace；另新增 `dimension='INTENT_CLASS'` 的 `knowledge` / `tool` / `unknown` 行，使工具型零命中仍可见但不计入知识缺口、不落问题事件。事件继续保留原始 `intent`。

理由：白名单避免把未来新增意图默认算成知识缺口；单独行让运营看得见工具型零命中，而不是简单丢弃。

### 5. 采样侧只换分类函数，不改抽样规则

`production-sampling.ts` 的 `trafficOf()` 改为调用 `trafficKindOf()`，行 `source` 可取 `acceptance`。抽样窗口、分层、轮转、去重规则全部不变。

理由：标注队列的行为属于进行中的 `annotation-production-queue`，本 change 只统一分类口径，避免两份 change 同时改同一段抽样逻辑。

## Risks / Trade-offs

- [历史数据仍脏] → 用既有幂等 `runWindow` 重跑受影响日期即可替换指标与事件；历史聚类不回填，在 proposal 的 scope 中已声明。
- [trace.intent 可能是小写/别名] → `isKnowledgeIntent` 先归一化；无法识别一律 `unknown`，宁可少算知识缺口，不误报。
- [会话可能在窗口前创建、trace 在窗口内] → 两阶段查询按 trace 的 `conversationId` 反查会话，不依赖会话创建时间，分类仍正确。
- [acceptance 会话没有 `conversationId` 的 trace] → 无会话可判定的行按 `real` 处理，不排除；这是保守选择，避免误伤真实流量。
- [`GET /metrics` 响应新增字段] → 纯增量；现有页面忽略未知字段，不改前端也能工作。

## Migration Plan

1. 先合共享分类与采样侧（低风险，行为只多一个 `acceptance` 值）。
2. 再合分析侧过滤；部署后对最近受影响日期各跑一次 `runWindow` 重算指标与事件。
3. 回滚：恢复旧代码即可；已重算的指标会在下次 run 时按新代码再算，无需手工清理（`AiMetricWindow` 按唯一键 upsert，`AiProblemEvent` 按 `type_sourceId` upsert）。
