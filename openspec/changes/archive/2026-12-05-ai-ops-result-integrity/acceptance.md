# Acceptance Record — ai-ops-result-integrity

日期：2026-12-05　执行人：Claude Code（本地验收）
验证矩阵见 [design.md](./design.md#verification-matrix)。本文件只记录结果与证据，不改口径。

## 0. 环境与证据来源

- dev 库：只读 SQL 查询（MCP），不打印任何凭证。
- QA 栈：`lucky-db-qa-tmp`（127.0.0.1:55432，`qa/.env.qa` 写的是 5433，实际端口以容器为准）、`lucky-redis-qa`（6382）、QA API（4102）；用的是临时端口 shim（`/tmp`，未入库）。
- 页面重跑由用户在本机 admin 会话执行（2026-12-05）；展示类验收通过「渲染源码路径审计 + 真实库数据映射」完成，方法在对应 V 项注明。

## 1. 结果总表

| # | 场景 | 结果 | 证据 |
|---|---|---|---|
| V1 | 重跑后事件归零（11-29） | ✅ 通过（3 → 0；11-21 保持 52） | 见 §2 |
| V2 | 重跑后旧告警撤销（11-26 / 11-29） | ✅ 通过（各 2 → 0） | 见 §2 |
| V3 | 告警方向一致（无 `value <= baseline`） | ✅ 通过（8 行旧告警 → 1 行真实上升） | 见 §2 |
| V4 | 旧运行判官状态 | ✅ 通过 | 见 §3 |
| V5 | 工作表 traffic | ✅ 通过 | 见 §4 |
| V6 | 运行元数据 | ✅ 通过 | 见 §2 |
| V7 | 维度可读 | ✅ 通过 | 见 §5 |
| V8 | 空簇 | ✅ 通过 | 见 §6 |

## 2. V1 / V2 / V3 / V6 — 重跑前后对照（2026-12-05）

重跑前先备份 dev 库（`pg_dump -Fc`，21M，`pg_restore -l` 校验 110 个 TABLE DATA）。经 admin 页面以管理员身份重跑 11-21 / 11-26 / 11-29；为满足 V3 全表口径，追加重跑 11-24 / 11-25。

| 日期（本地） | 事件 前 → 后 | 告警 前 → 后 | 关键元数据 |
|---|---|---|---|
| 11-21 | 52 → **52** | 0 → 0 | `createdBy=cmwbqysa40000w7pvhf0d4ro3`；排除计数全 0 |
| 11-24 | 345 → **5** | 2（均方向错误）→ **1（真实上升）** | `excludedAcceptance.events=337`、`traces=643`、`conversations=591`、`draftsFiltered=27` |
| 11-25 | 445 → **47** | 2（均方向错误）→ 0 | `excludedAcceptance.events=398`、`traces=804`、`conversations=734`、`draftsFiltered=17` |
| 11-26 | 0 → 0 | 2（56.8% vs 82.4%；56.2% vs 71.5%）→ **0** | `events=0`、`traces=317`、`conversations=262`、`draftsFiltered=2` |
| 11-29 | 3（ZERO_HIT）→ **0** | 2（100% vs 67.0%；100% vs 59.1%）→ **0** | 排除计数全 0；删除的 3 条旧事件不挂在验收会话上，故 `events=0` 符合语义 |

- V1：11-29 窗口事件 0；11-21 保留集未被误删（52 条不变）。
- V2：11-26 / 11-29 告警为 0。
- V3：重跑全部相关窗口后，全表只剩 1 行真实上升：`service_error_rate 50.0% vs 基线 3.1%（+46.9 个百分点，样本 6）`——方向与数值一致，无 `value <= baseline` 行。
- V6：5 次运行的 `createdBy` 均为管理员 `cmwbqysa40000w7pvhf0d4ro3`（此前为 `system`）；`excludedAcceptance.events` 与对账删除的验收事件数一致（11-24 删 337、11-25 删 398，均为验收会话挂靠事件）。
- 附带证据：11-24 / 11-25 两窗口此前被验收流量污染（traces 643/804），重跑按保留集对账后事件量从 345/445 降到 5/47，直接证明「验收流量不产生业务事件」。

## 3. V4 — 旧 EXTERNAL 运行判官状态 ✅

运行 `cmwwktc2w0025nr3zytvok3i3`（dev 库 `ai_eval_runs`）：`mode=EXTERNAL`、`judgedCases=0`、`judgeError=1`、`judgeErrorKinds=[]`、`answerVerdicts={correct:0, incorrect:0, judge_error:1}`。

- `evalJudgeStatus(summary)` → `unrecorded`；`evalJudgeStatusText` → `判官状态未记录`（tsx 直跑真实 summary）。
- 页面同一函数：`apps/admin-next/src/app/(dashboard)/ai-ops/quality/page.tsx:3049-3051`。
- 不显示「判官正常」，不显示 `0/0`。

## 4. V5 — 工作表 traffic ✅

- 单测：`annotation-queue.service.spec.ts`「工作表 traffic 按行 source 过滤，未知按 real，meta 如实回显」——real / sim / acceptance / unknown / 缺省五类行，`real` = real+unknown+缺省，`all` = 全部，`meta.traffic` 回显。
- 接口（QA 4102，batch5 数据）：`source=worksheet` 时 `traffic=all` 36 行、`sim` 36 行、`real` 0 行、`acceptance` 0 行，响应 `meta.traffic` 与请求一致（该批次数据全是 sim，故 real 为 0 属预期）。

## 5. V7 — 维度可读 ✅

- 真实库 `ai_metric_windows` 的 distinct 维度组合共 13 个：`ALL:ALL`、`INTENT:{coupon,general,kyc,lucky-draw,order,product,rag,user,wallet}`、`INTENT_CLASS:{knowledge,tool,unknown}`；`ai_problem_events` 的 distinct intent 9 个。
- 用页面同一函数逐值求值：全部输出中文（`全部`、`意图:优惠券`…`意图类型:工具型`），无一项回退成原始 code，无 `INTENT_CLASS:tool` / `INTENT:user` 形态。
- 渲染路径审计：分析页只有两处维度渲染（指标表 `page.tsx:351-356`、告警表 `page.tsx:617-618`）和两处意图渲染（事件表 `:419`、问题簇表 `:484`），全部经过 `aiMetricDimensionLabel` / `aiIntentLabel`；全文不存在 `${dimension}:${dimensionValue}` 之类模板直出。
- `yarn workspace @lucky/admin-next check-types` 退出 0。

## 6. V8 — 空簇 ✅

单测 `ai-analysis.service.spec.ts`「空簇生命周期」4 条：

- 列表默认只返回 `count>0`；`includeEmpty` 不做过滤；
- 从 `count<=0` 簇创建回归返回 **400**；
- 保留期清理删除 30 天未更新的空簇。

dev 库现状佐证：244 个空簇在前端列表将不再出现（过滤逻辑即上述单测覆盖的路径）。

## 7. 全量检查（6.3）

| 检查 | 结果 |
|---|---|
| `yarn workspace @lucky/api tsc --noEmit` | 退出 0 |
| `yarn workspace @lucky/admin-next check-types` | 退出 0 |
| API 定向单测（ai-analysis 24 + annotation-queue 24） | 48 passed |
| admin-next vitest 全量 | 502 passed / 65 files |
| batch5 e2e（QA 栈） | 11 passed |
| `openspec validate "ai-ops-result-integrity" --strict` | valid |

## 8. 后续

- 6.1 / 6.2 已收口，tasks.md 全部勾选。
- 可选加强：浏览器逐条复核分析页（当前结论基于渲染源码路径 + 真实库数据映射）。
- 归档：`openspec archive "ai-ops-result-integrity"`（同步 delta 到主 spec `admin-ai/problem-analysis`、`admin-ai/quality-console`）。
