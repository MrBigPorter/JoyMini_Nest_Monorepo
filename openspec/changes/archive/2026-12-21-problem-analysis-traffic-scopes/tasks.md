# Tasks

## 1. 数据模型与迁移

- [x] 1.1 在 `apps/api/prisma/schema.prisma` 给 `AiAnalysisRun`、`AiProblemEvent`、`AiMetricWindow`、`AiProblemCluster` 增加 `trafficScope`（默认 `business`），并把唯一键改为范围感知（run: `jobType+windowStart+trafficScope`；event: `trafficScope+type+sourceId`；metric: `windowStart+windowType+trafficScope+metric+dimension+dimensionValue`；cluster: `trafficScope+signature`），验证 `yarn workspace @lucky/api tsc --noEmit --pretty` 通过 [Req: 问题分析必须支持按流量范围统计]
- [x] 1.2 新增 Prisma 迁移：加列并默认 `business` 回填历史行、替换唯一索引、补 `(windowStart, trafficScope)` 等查询索引；验证在本地数据库执行迁移成功且历史行全部记为 `business` [Req: 各流量范围的分析结果与告警必须隔离]
- [x] 1.3 更新聚类最近邻查询的原生 SQL，增加 `traffic_scope` 过滤，并验证现有聚类单测通过 [Req: 各流量范围的分析结果与告警必须隔离]

## 2. 采集、聚合与范围口径

- [x] 2.1 在 `ai-analysis.service.ts` 引入 `TrafficScope` 类型与解析函数（`business | acceptance | all`，默认 `business`，非法值 400），验证单测覆盖默认值与非法值 [Req: 问题分析必须支持按流量范围统计]
- [x] 2.2 扩展 `collectEvents` 按范围归属事件：带 `conversationId` 按会话流量类型归属（business=real/sim，acceptance=acceptance，all=全收），无会话事件只归 business/all；验证单测覆盖混合流量日与无会话事件 [Req: 问题事件与运营指标必须区分业务流量与验收流量]
- [x] 2.3 改造 `collectMetrics` 按范围选择分母（business 排除 acceptance、acceptance 只取 acceptance、all 不筛选），并在响应/运行元数据返回范围与纳入/排除计数；验证单测覆盖三范围分子分母与计数 [Req: 问题事件与运营指标必须区分业务流量与验收流量]
- [x] 2.4 保持 `business` 默认响应字段（含 `excludedAcceptance`）与分母 0 语义不变，验证既有指标/排除计数单测全部通过 [Req: 问题事件与运营指标必须区分业务流量与验收流量]

## 3. 隔离、幂等与失败保护

- [x] 3.1 将运行锁键改为 `ai:analysis:<windowStart>:<trafficScope>`，验证不同范围可并行、同范围并发返回 409 的控制器/服务单测 [Req: 各流量范围的分析结果与告警必须隔离]
- [x] 3.2 重构 `executeWindow` 为先算后写：embedding 与聚类分组在事务外完成，事件/簇/指标（及 business 告警）在单事务内仅对当前窗口+范围对账 upsert 与删除；验证事务失败回滚后上次成功结果不变的测试 [Req: 各流量范围的分析结果与告警必须隔离]
- [x] 3.3 为三范围各写隔离测试：重跑 acceptance 不动 business；重复/并发同范围重跑幂等无重复行；失败范围记 `FAILED` 且其他范围结果不变，验证对应 service spec 全部通过 [Req: 各流量范围的分析结果与告警必须隔离]
- [x] 3.4 限定 `evaluateAlerts` 只在 `business` 范围执行并只清理业务告警，验证 acceptance/all 运行后 `ai_analysis_alerts` 行数与内容不变的测试 [Req: 各流量范围的分析结果与告警必须隔离]

## 4. API 与管理端

- [x] 4.1 更新 `ai-analysis.controller.ts` 的 `RunAnalysisDto` 与 metrics/events/clusters/runs 查询参数支持可选 `trafficScope`，并更新控制器单测验证默认与非法值 [Req: 问题分析必须支持按流量范围统计]
- [x] 4.2 更新 `listMetrics` / `listEvents` / `listClusters` / `latestWindow` / `listRuns` 按范围过滤与返回 `trafficScope`，验证对应服务单测 [Req: 问题分析必须支持按流量范围统计]
- [x] 4.3 更新 `apps/admin-next/src/api/index.ts` 与类型定义，为分析接口增加 `trafficScope` 参数与响应字段，验证 `yarn workspace @lucky/admin-next tsc --noEmit` 或等效类型检查通过 [Req: 问题分析必须支持按流量范围统计]
- [x] 4.4 更新问题分析页：新增流量范围下拉（默认「业务流量」）、查询与运行携带当前范围、运行记录表新增「流量范围」列、非 business 时隐藏告警区并提示告警仅基于业务流量；验证 `AiAnalysis.test.tsx` 覆盖默认值与切换刷新 [Req: 问题分析必须支持按流量范围统计]

## 5. 集成验证

- [x] 5.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty`、分析模块相关单测与 `admin-next` 相关单测，确认全部通过 [Req: 各流量范围的分析结果与告警必须隔离]
- [x] 5.2 在本地对同一有验收流量的 UTC 日分别运行 `business`、`acceptance`、`all`：确认验收范围出现非零指标/事件/簇、业务结果不变、三范围重跑互不覆盖、非业务范围无告警 [Req: 问题事件与运营指标必须区分业务流量与验收流量]

## Workflow follow-up

- 实现并验证通过后运行 `openspec archive problem-analysis-traffic-scopes` 同步主 specs。
