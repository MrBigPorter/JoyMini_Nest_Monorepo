# Proposal

## Why

管理端 AI 运营数字把验收流量当成了业务流量：`e2e_acceptance_v1` 在抽样口径里被标成 `real`，`admin/ai-analysis` 的问题事件扫描也不区分流量来源，问题率、零命中率、告警与标注队列因此被 e2e 会话污染。与此同时，所有 `ZERO_HIT` 都被直接归因为 `KNOWLEDGE_GAP`，查订单、退款这类工具/流程型意图的零命中被误报成知识缺口。运营据此做判断会得到错误结论，必须先让口径诚实。

## What Changes

- 新增流量分类口径 `real | sim | acceptance`：`e2e_acceptance_v1` 记为 `acceptance`，`simulation_support_v1` 记为 `sim`（按既有决定仍计入业务流量），其余记为 `real`。
- 问题事件与指标分母 MUST 排除验收流量；标注/采样行 SHALL 如实携带 `real | sim | acceptance` 分类；告警输入 SHALL 只使用已排除验收流量的业务指标。
- 只有验收流量的时间窗口 MUST 返回分母 0 并附排除原因，MUST NOT 返回 0% 或把验收算成业务。
- `zero_hit_rate` 按意图拆分：知识型意图零命中计入知识缺口；工具/流程型意图零命中 MUST NOT 计入；无法判定意图时标 `unknown`，MUST NOT 默认算知识缺口。
- 问题事件 MUST 保留原始意图，使零命中可解释、可回溯。

## Capabilities

### New Capabilities

- `admin-ai/problem-analysis`: 规定问题事件、指标窗口、告警与标注/采样样本的流量分类与零命中归因口径，使运营指标只反映真实业务流量且零命中可按意图解释。

### Modified Capabilities

（无）

## Impact

- 代码：`apps/api/src/admin/ai-analysis/`（事件采集、指标窗口、告警输入口径）、`apps/api/src/admin/ai-eval/production-sampling.ts`（流量分类）。
- API：`GET /v1/admin/ai-analysis/metrics` 增加 `excluded` 排除计数/原因；events 与 alerts 因验收流量在采集阶段即被排除而不新增字段；标注队列返回行增加 `source` 分类；不改路由与权限。
- 前端：`/ai-ops/analysis` 与标注页沿用既有「未知/无数据」契约展示排除原因，不新增页面或布局。
- 数据库：无 schema 变更；只读既有 `Conversation.aiMetadata`、`AiTrace`、`AiAnswerFeedback`、`AiProblemEvent`、`AiMetricWindow`。
- 依赖：不新增外部依赖；不改模拟器、e2e harness、告警状态机与问题聚类算法。
- 与进行中变更的关系：`annotation-production-queue` 的 delta 已规定标注样本记录流量来源（`real`/`sim`）；本 change 只补充 `acceptance` 分类与业务分母口径，落地时同步更新该 change 的 delta，不重复定义标注行为。
