# Tasks

## 1. 数据层与每日快照

- [x] 1.1 在 `apps/api/prisma/schema.prisma` 新增 `AiOpsMetricDaily` 长表与 `Conversation`、`AiActionRequest` 的时间/状态索引 [Req: 运营指标必须按完整 UTC 日留存并可重算]；验证：`prisma format && prisma validate` 通过；因本地库存在 checkpoint 漂移，改用仅新增的手写迁移 + `prisma migrate deploy`，表与索引已建
- [x] 1.2 抽取转人工率共享公式并从 `ai-insights.service.ts` 复用 [Req: 运营指标必须按完整 UTC 日留存并可重算]；验证：`common/ai/handoff-rate.spec.ts` 6 项通过，`ai-insights.service.spec.ts` 仍绿（共 13 项）
- [x] 1.3 先写失败的 `ai-ops-snapshot.service.spec.ts`（Prisma mock），覆盖每个指标的分子/分母、分母 0 → `value: null`、模拟流量排除与单列、只算终态动作 [Req: 运营指标必须按完整 UTC 日留存并可重算]；验证：先红（`Cannot find module`），实现后 `yarn workspace @lucky/api test ai-ops-snapshot` 9 项全绿
- [x] 1.4 实现 `ai-ops-snapshot.service.ts`：`snapshotDay` 按 UTC 日查询组装，事务内先删后写；`snapshotRecentDays` 重算最近 3 个完整日，单日失败只记录 [Req: 快照任务必须多实例安全且可重入]；验证：单测断言 delete→create→$transaction 顺序，单日异常不阻断后续日
- [x] 1.5 新增 `ai-ops-snapshot.task.ts`：`@Cron('30 2 * * *', { timeZone: 'UTC' })` + `RedisLockService.runWithLock`，锁忙或 Redis 不可用时跳过并记录 [Req: 快照任务必须多实例安全且可重入]；验证：单测模拟锁获取失败，断言任务不查询数据且不抛错（`ai-ops-snapshot.task.spec.ts` 3 项）
- [x] 1.6 新增 `apps/api/scripts/cli/ai-ops-snapshot.ts`（`--date=YYYY-MM-DD`，缺省重算最近 3 日）并在 `ai-ops.module.ts`、`admin.module.ts` 注册 [Req: 快照任务必须多实例安全且可重入]；验证：本地对 `2026-12-01` 执行两次，库中该日始终 15 行（幂等）

## 2. 运营趋势接口

- [x] 2.1 新增 `dto/ops-trends-query.dto.ts`、`ai-ops-trends.controller.ts`、`ai-ops-trends.service.ts`，暴露 `GET /admin/ai-ops/trends?days=`，`days` clamp 1..90 [Req: 趋势接口必须受角色保护且不暴露会话正文]；验证：controller 单测断言 days 透传与仅 SUPER_ADMIN/ADMIN 角色
- [x] 2.2 实现序列分组：只返回存在的快照日，`value` 可为 `null`，缺失日不补点，空表返回 `series: []` 与 `daysWithData: 0` [Req: 趋势必须只呈现完整日且缺失不得补零]；验证：service 单测覆盖空表、中间缺日、分母 0 三种情况（合计 8 项全绿）
- [x] 2.3 新增 `apps/api/test/ai-ops/ops-trends.e2e-spec.ts`：种子数据 → 快照 → 接口序列正确；`VIEWER` 返回 403 [Req: 趋势接口必须受角色保护且不暴露会话正文]；验证：`npx jest --config ./test/jest-e2e.json --runInBand test/ai-ops/ops-trends.e2e-spec.ts` 通过

## 3. 评测报告修复与评测趋势

- [x] 3.1 先写失败的 `eval-reports.service.spec.ts`（`mkdtemp` 真实目录），覆盖日目录可读、feedback 文件忽略、`generatedAt` 排序、旧格式 `gatePassed = null`、坏 JSON 跳过、同 `runId` 去重 [Req: 评测趋势必须覆盖日目录且旧格式不得显示为失败]；验证：测试先红，实现后 `yarn workspace @lucky/api test eval-reports` 全绿
- [x] 3.2 修复 `eval-reports.service.ts`：一层递归扫描、按 `generatedAt` 排序（回退 mtime）、`gatePassed: boolean | null`、`schema: 'legacy' | 'v1'`、rate 由 pass/(pass+fail) 重算、60 秒缓存按目录 mtime 失效 [Req: 评测趋势必须覆盖日目录且旧格式不得显示为失败]；验证：同一目录二次请求命中缓存，新增文件后缓存失效
- [x] 3.3 新增 `GET /admin/ai-eval/reports/trend?days=30`：按生成时间升序输出运行点与 `comparable`/`incomparableReasons`，数据集或判官版本变化时断开 [Req: 跨运行不可比必须标记并断开]；验证：单测覆盖版本一致、版本变化、版本缺失三种相邻点
- [x] 3.4 报告目录不可读或为空时返回空列表与错误态，不伪造数据 [Req: 评测趋势必须覆盖日目录且旧格式不得显示为失败]；验证：单测用不存在目录，断言不抛未处理异常且列表为空

## 4. 前端双 tab 与趋势组件

- [x] 4.1 在 `apps/admin-next/src/type/types.ts` 与 `src/api/index.ts` 增加趋势响应类型、`aiOpsApi.getOpsTrends(days)`、`getEvalReportTrend(days)`，并把 `gatePassed` 改为 `boolean | null` [Req: 趋势接口必须受角色保护且不暴露会话正文]；验证：`yarn workspace @lucky/admin-next check-types` 通过
- [x] 4.2 将 `reports/page.tsx` 改为「评测 / 运营」tab 容器，保持路由与 `canReadEvalReports` 权限 [Req: 趋势必须只呈现完整日且缺失不得补零]；验证：扩展 `AiReports.test.tsx` 断言 tab 切换与无权限态
- [x] 4.3 新增 `components/ai-ops/trends/`：`DaysToggle`、`EvalTrendChart`、`OpsTrendSection`、`TrendEmptyState`，接入 7/14/30 范围与 `useRequest` [Req: 趋势必须只呈现完整日且缺失不得补零]；验证：`OpsTrendSection.test.tsx` 断言切范围触发重取、图表容器渲染
- [x] 4.4 实现诚实呈现：`null` 断线并提示、样本不足标注、无快照提示、固定 UTC 与「今日不计入趋势」 [Req: 跨运行不可比必须标记并断开]；验证：单测覆盖 `null` 点未被画成 0、不可比点断线
- [x] 4.5 在 `navigation.spec.ts` 补充 `/ai-ops/reports` 导航覆盖 [Req: 趋势接口必须受角色保护且不暴露会话正文]；验证：路由已加入 `src/__e2e__/navigation.spec.ts` 列表（Playwright 运行需 dev server）

## 5. 集成验证

- [x] 5.1 运行 `openspec validate ai-ops-trends --strict`、两端 `check-types`、后端相关单测与 e2e、前端测试 [Req: 快照任务必须多实例安全且可重入]；验证：openspec valid；API/admin-next tsc 0；后端 9 suite/58 测试全绿；ops-trends e2e 3/3；前端 64 文件/489 测试全绿
- [x] 5.2 手工验收：本地补跑昨日快照 → 运营 tab 显示 7/14/30 趋势与 UTC 标注；放入日目录与旧格式报告 → 评测 tab 均可见且旧报告显示「门禁数据缺失」；删除快照行 → 趋势不补 0 [Req: 趋势必须只呈现完整日且缺失不得补零]；验证：API 层四项观察全部符合（days=7 返回 11-30/12-02、12-01 不补点；UTC；旧报告 gatePassed=null/schema=legacy；v1 报告不可比原因齐全；rate 重算 0.5）；浏览器视觉验收因无 admin dev 与 Playwright 登录态，经用户 2026-12-04 确认以 API 级证据替代

## Workflow follow-up

- 实现与验证通过后运行 `openspec archive ai-ops-trends`，同步主 spec。
- 归档前复核 `admin-ai/quality-console` 角色视图漂移是否另行跟进。
