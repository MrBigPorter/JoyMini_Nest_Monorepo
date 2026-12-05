# Tasks

## 1. 共享流量分类

- [x] 1.1 新增 `apps/api/src/common/ai/traffic-source.ts`：导出 `E2E_ACCEPTANCE_TRAFFIC_SOURCE`、`trafficKindOf(aiMetadata)` 与 NULL 安全的 `ACCEPTANCE_TRAFFIC` / `NOT_ACCEPTANCE_TRAFFIC` 过滤片段，并复用既有 `SIMULATION_TRAFFIC_SOURCE`。验证：新增单测覆盖 `real`/`sim`/`acceptance`、`aiMetadata=null`、缺字段与未知来源均归 `real`；`yarn workspace @lucky/api tsc --noEmit` 通过。[Req: 问题事件与运营指标必须区分业务流量与验收流量]

## 2. 采样侧接入

- [x] 2.1 改 `apps/api/src/admin/ai-eval/production-sampling.ts` 的 `trafficOf()` 调用共享分类，使 `e2e_acceptance_v1` 返回 `acceptance`；抽样窗口、分层、轮转规则不变。验证：`production-sampling.spec.ts` 新增 acceptance 用例，既有 sim/real 用例保持通过。[Req: 问题事件与运营指标必须区分业务流量与验收流量]
- [x] 2.2 在 `annotation-queue.service.spec.ts` 补一条 acceptance 会话行 `source='acceptance'` 的断言，确认队列不再把验收标成 `real`。验证：`yarn jest src/admin/ai-eval/annotation-queue.service.spec.ts --runInBand` 通过。[Req: 问题事件与运营指标必须区分业务流量与验收流量]

## 3. 分析侧采集与分母

- [x] 3.1 改 `apps/api/src/admin/ai-analysis/ai-analysis.service.ts` 的 `collectEvents()`：先取窗口内 feedback/trace/security 与既有问题事件的 `conversationId`，与窗口内 `createdAt` 的会话取并集，一次查询得到 acceptance 会话集合；acceptance 会话的 feedback/trace MUST NOT 生成问题事件（`conversationId` 为空的 security/eval 事件无法归属，按 real 保留），并统计被排除的事件/trace/conversation 数。验证：单测覆盖「acceptance-only 窗口 → 0 事件 + excluded>0」与「混合窗口 → 仅业务事件」。[Req: 问题事件与运营指标必须区分业务流量与验收流量]
- [x] 3.2 改 `collectMetrics()`：`replies`、`ragEligible`、`conversations`、`tracesByIntent` 统一排除 acceptance；只有 acceptance 时所有分母为 0。`zero_hit_rate` 的 `ALL` 行分子/分母只统计知识型且实际尝试检索的 trace，并新增 `dimension='INTENT_CLASS'` 的 `knowledge`/`tool`/`unknown` 三行（分母 0 也写行）。验证：单测断言混合流量分母不含 acceptance、acceptance-only 分母为 0，且工具型零命中只出现在 `tool` 行。[Req: 问题事件与运营指标必须区分业务流量与验收流量]
- [x] 3.3 扩展 `listMetrics()` 响应为 `{ windowStart, metrics, excluded: { acceptance: { events, traces, conversations }, reason } | null }`，从同窗口 `AiAnalysisRun.metadata.excludedAcceptance` 读取；旧 run 无字段返回 `null`（未知，不是 0），纯增量字段。验证：service 单测断言 `excluded` 结构与既有 `metrics` 数组保持不变。[Req: 问题事件与运营指标必须区分业务流量与验收流量]
- [x] 3.4 新增窗口清理：在 `persistEvents()` 之前删除本窗口 acceptance 会话的既有事件，以及旧的非知识型 `ZERO_HIT`（含 `intent = null`；Prisma `notIn` 会漏 NULL，先查后按 id 删），并记录受影响 `clusterId`，聚类后重算这些簇的计数与当日计数。验证：单测断言删除集合正确、清理发生在持久化之前、受影响簇 `count` 重算。[Req: 问题事件与运营指标必须区分业务流量与验收流量]
- [x] 3.5 在 `executeWindow()` 完成时把 `excludedAcceptance`（events/traces/conversations）与 `excludedReason` 合并进 run metadata（保留 `createdBy`）。验证：单测断言成功 run 的 metadata 含排除计数，旧 run 不含。[Req: 问题事件与运营指标必须区分业务流量与验收流量]

## 4. 零命中意图分类

- [x] 4.1 新增 `apps/api/src/admin/ai-analysis/intent-class.ts` 的 `classifyIntent()` 与 `isRetrievalAttempted()`：`rag` 为知识型；`order`/`wallet`/`coupon`/`user`/`product`/`kyc`/`lucky-draw`（及历史别名 `lucky`）为工具型；`general`、`null`/空白、历史 `supervised`/`POLICY`/`GENERAL` 等未知值为 `unknown`。`ZERO_HIT` 事件只在知识型意图且 `metadata.retrieval.attempted !== false` 时生成并保留原始 `intent`。验证：单测覆盖知识型产事件、工具/未知不产事件、检索显式跳过不产事件。[Req: 零命中必须按意图可解释]
- [x] 4.2 调整 `zero_hit_rate`：`ALL` 行分子/分母只统计知识型；新增 `dimension='INTENT_CLASS'` 的 `knowledge`/`tool`/`unknown` 行，使工具型零命中可见但不计入知识缺口。验证：单测断言工具型零命中不出现在 `ALL` 分子、但出现在 `tool` 行。[Req: 零命中必须按意图可解释]
- [x] 4.3 改 `apps/admin-next/src/app/(dashboard)/ai-ops/analysis/page.tsx`：指标分母为 0 时显示 `—` 而不是 `0.0%`；`excluded` 计数非零时显示排除说明。同步 `type/types.ts` 的 `AiMetricWindowRow.dimension` 与新增 `AiAnalysisMetricExclusion`，以及 `api/index.ts` 的 `getAnalysisMetrics` 泛型。验证：`yarn check-types` 通过；页面以 acceptance-only 窗口核对不显示 0%。[Req: 问题事件与运营指标必须区分业务流量与验收流量]

## 5. 集成验证

- [x] 5.1 本地库重算一个同时含 e2e 与 sim 会话的日期：调用 `POST /v1/admin/ai-analysis/runs` 后，`GET /metrics` 的分母不含 acceptance、`excluded.acceptance` > 0，`GET /events` 无 acceptance 来源事件；与重算前的数字对比并记录差异。验证：curl 输出与预期一致（不打印令牌）。[Req: 问题事件与运营指标必须区分业务流量与验收流量]
- [x] 5.2 回归既有分析测试与类型检查：`yarn workspace @lucky/api tsc --noEmit --pretty`；`cd apps/api && yarn jest src/admin/ai-analysis src/admin/ai-eval/production-sampling.spec.ts src/admin/ai-eval/annotation-queue.service.spec.ts --runInBand` 全部通过。[Req: 零命中必须按意图可解释]
- [x] 5.3 更新 `apps/api/test/ai-ops/batch5-analysis.e2e-spec.ts`：指标行数 7→10，`zero_hit_rate ALL` 分母按知识型 rag trace 改为 2，断言三条 `INTENT_CLASS` 行；新增 acceptance-only 与混合窗口两个 describe（直接 Prisma 造数，不改 QA seed）。验证：e2e 全绿。[Req: 问题事件与运营指标必须区分业务流量与验收流量]

## Workflow follow-up

- 部署后对最近受影响的 UTC 日各跑一次 `runWindow` 重算指标与事件；历史聚类不回填。
- 同步进行中的 `annotation-production-queue` delta，把流量来源从 `real`/`sim` 扩为 `real`/`sim`/`acceptance`。
- `ai-ops/ai-ops-snapshot.service.ts` 的 `session_volume` / feedback 仍含 acceptance，留作后续独立 change。
- 实现并验证通过后运行 `openspec archive ai-ops-traffic-truth`。
