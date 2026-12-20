# Design

## Context

动机与对外行为见 `proposal.md` 与 `specs/admin-ai/problem-analysis/spec.md`。当前实现要点：

- 服务入口在 `apps/api/src/admin/ai-analysis/ai-analysis.service.ts`：`runWindow` 以 Redis 锁 `ai:analysis:<windowStart>` 串行化窗口，`executeWindow` 依次收集事件、落事件、聚类、落指标、评估告警。
- 数据表 `ai_analysis_runs` 唯一键 `(jobType, windowStart)`；`ai_problem_events` 唯一键 `(type, sourceId)`；`ai_metric_windows` 唯一键 `(windowStart, windowType, metric, dimension, dimensionValue)`；`ai_problem_clusters.signature` 全局唯一；`ai_problem_cluster_days` 以 `(clusterId, day)` 唯一；`ai_analysis_alerts` 唯一键 `(windowStart, metric, dimension, dimensionValue)`。
- 流量分类真源在 `apps/api/src/common/ai/traffic-source.ts`（`ACCEPTANCE_TRAFFIC`、`NOT_ACCEPTANCE_TRAFFIC`、`trafficKindOf`），本变更不改分类规则。
- 管理端页面在 `apps/admin-next/src/app/(dashboard)/ai-ops/analysis/page.tsx`，API 客户端在 `apps/admin-next/src/api/index.ts`。

## Goals / Non-Goals

**Goals:**

- 用新增的范围维度隔离三套结果，不改变现有 `business` 口径与分类规则。
- 相同源码路径同时支持三范围，避免复制一套分析管线。
- 失败不破坏既有成功结果，并发不串写。

**Non-Goals:**

- 不修改 `EVAL_UNSOLVED` 等无会话事件与评测/标注/回归口径。
- 不引入新的流量分类、实时分析或跨窗口基线重算（基线只在业务范围计算）。
- 不重构聚类算法本身。

## Decisions

### D1. 流量范围枚举与命名

- 枚举 `business | acceptance | all`，默认 `business`。API 查询参数与请求体字段统一为 `trafficScope`（与既有 `trafficSource` 对齐），非法值返回 400。
- 响应与运行记录携带 `trafficScope`；页面下拉展示「业务流量 / 验收流量 / 全部流量」。
- 备选：复用 `trafficSource` 的 `real/sim/acceptance/all`。不选：`business` 是 `real + sim` 的聚合口径，`sim` 不单独作为分析范围，枚举语义不同会误导调用方。

### D2. 数据模型：范围进入行唯一身份

- 给 `ai_analysis_runs`、`ai_problem_events`、`ai_metric_windows`、`ai_problem_clusters` 增加 `traffic_scope VarChar(16) NOT NULL DEFAULT 'business'`。
- 唯一约束调整为范围感知：
  - `ai_analysis_runs`: `(jobType, windowStart, trafficScope)`；
  - `ai_problem_events`: `(trafficScope, type, sourceId)`——同一来源事件在 `business` 与 `all` 中各有一行，必须把范围放进唯一键；
  - `ai_metric_windows`: `(windowStart, windowType, trafficScope, metric, dimension, dimensionValue)`；
  - `ai_problem_clusters`: `(trafficScope, signature)`，语义最近邻查询（原生 SQL）增加 `traffic_scope = $scope` 过滤；
  - `ai_problem_cluster_days` 不变：`clusterId` 已属于单一范围。
- `ai_analysis_alerts` 不新增范围列：告警仅业务口径产生，既有行天然属于 `business`；`acceptance` / `all` 运行不进入告警评估也不清理告警。
- 备选：`all` 不落库、读取时合并 `business + acceptance`。不选：聚类与统计无法简单相加（簇需跨范围合并、事件去重、指标分子分母需重算），且与「三范围隔离、可分别重跑」冲突；独立落库实现更直接，代价是 `all` 多存一份行。
- 备选：给事件表用关联表而不是拆行。不选：改动面大于收益，当前数据量下按范围拆行最简单。

### D3. 采集与聚合按范围过滤

- 复用 `traffic-source.ts`：先把窗口内及被引用会话解析为 `real/sim/acceptance` 集合（当前只查 acceptance，可扩展为一次查出带 `trafficSource` 的会话集合）。
- 事件分类规则：带 `conversationId` 的事件按该会话流量类型归属——`business` 收 `real/sim`，`acceptance` 收 `acceptance`，`all` 全收；不带 `conversationId` 的事件（如 `EVAL_UNSOLVED`、无会话的安全事件）只归 `business` 与 `all`，不归 `acceptance`。
- 指标查询分母：`business` 沿用排除 acceptance 的 `NOT_ACCEPTANCE_TRAFFIC`；`acceptance` 用 `ACCEPTANCE_TRAFFIC`；`all` 不加流量条件。
- 响应计数：`business` 继续返回 `excludedAcceptance`（事件/草稿/轨迹/会话）；`acceptance` 返回纳入验收计数与被排除业务计数；`all` 返回各类纳入计数与 0 排除。统一放在 `scopeCounts` 结构，保留旧字段兼容页面。
- 运行元数据记录 `trafficScope`、`included` 与 `excluded` 计数、`createdBy`。

### D4. 隔离、幂等与失败保护

- Redis 锁键改为 `ai:analysis:<windowStart>:<trafficScope>`，不同范围可并行，同范围并发仍返回 409。
- `executeWindow` 调整为「先算后写」：
  1. 采集草稿、指标与聚类分组（包括必要的 embedding 计算与最近邻只读查询；embedding 不可用时照旧回退到 signature 精确聚类）；
  2. 打开单个数据库事务，仅对当前 `(windowStart, trafficScope)` 做对账删除、事件 upsert、簇 upsert/计数刷新、指标替换；`business` 范围在同一事务内完成告警 upsert/撤销；
  3. 事务提交后把运行记录置为 `COMPLETED`，写元数据。
- 任何一步抛错：事务回滚，该范围上次成功的事件/指标/簇保持原样；运行记录置 `FAILED` 并写错误摘要，不影响其他范围。
- 幂等性由范围感知唯一键 + 事务内 upsert/对账保证；跨范围不共享待删除集合。
- 备选：沿用「边写边算」再失败补偿。不选：失败时无法保证「不覆盖上次成功结果」，补偿逻辑复杂且难测。

### D5. 查询接口与管理端

- `RunAnalysisDto` 增加可选 `trafficScope`；控制器 `metrics` / `events` / `clusters` / `runs` 接受可选 `trafficScope` 查询参数，统一经一个解析函数做默认值与枚举校验。
- 未传范围默认 `business`；`latestWindow` 按 `trafficScope` 过滤 `COMPLETED` 运行；簇列表只返回当前范围的簇（已挂在范围列上）。
- 现有簇详情、簇更新、从簇创建回归、告警确认接口按 id 工作，不需要范围参数；从任一范围的簇创建回归仍允许。
- 告警列表接口只返回业务告警；页面在非 `business` 范围隐藏告警区并提示「告警仅基于业务流量」。
- `apps/admin-next` 增加 `trafficScope` 状态（默认 `business`），所有查询依赖它，运行分析传递当前值；运行记录表新增「流量范围」列。
- 备选：分三个页面或三个接口。不选：查询逻辑相同，参数化即可，避免页面与路由重复。

### D6. 迁移与回滚

- Prisma 迁移：加列（默认 `business` 回填历史行）、删旧唯一索引与 `signature` 唯一索引、建范围感知新唯一键与必要索引（如 `(windowStart, trafficScope)`）。
- 回滚：down 迁移删除范围列并恢复旧唯一约束；若已存在非 `business` 行，回滚前需清理这些行，否则旧唯一键冲突。上线初期默认只跑 `business`，风险可控。
- 迁移不改变告警表结构。

## Risks / Trade-offs

- [存储翻倍] `all` 范围复制一份事件/指标/簇行 → 数据量在分析窗口规模内可控；后续如需可只保留 `business` + `acceptance`、`all` 读时聚合。
- [集群跨范围重复 embedding] 同一条问题文本在三个范围各有一个簇，embedding 调用增加 → 仅在真正运行某范围时产生；embedding 不可用时回退 signature，不阻塞。
- [无会话事件归属] `EVAL_UNSOLVED` 不归验收范围，验收口径可能不包含评测未解决事件 → 在元数据与文档中明确；后续若需要按评测 run 流量标记需另立变更。
- [单事务耗时] 先算后写把 embedding 放到事务外、写操作集中在一个事务 → 事务只含数据库写入；必要时沿用现有 60s 事务超时并分块 upsert。
- [旧客户端兼容] 未传 `trafficScope` 的调用默认 `business` → 与现网行为一致，无需同步发版。

## Migration Plan

1. 先发后端迁移与接口（默认 `business`），旧页面继续工作。
2. 再发管理端范围选择器。
3. 本地验证：对同一有验收流量的日期分别运行 `business` / `acceptance` / `all`，检查三套结果互不覆盖、重跑幂等、失败隔离与告警仅业务范围。
4. 回滚：先停用管理端范围选择（或回退前端），再回退迁移前清理非 `business` 行。
