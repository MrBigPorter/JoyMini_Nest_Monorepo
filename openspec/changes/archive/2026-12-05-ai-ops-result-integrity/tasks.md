# Tasks

> 应用顺序：先完成 `annotation-production-queue`（4.x 的任务与该 change 同文件），再应用本 change。测试随每组落地，最后只做集成验收。

## 1. 窗口重跑对账

- [x] 1.1 把 `cleanupWindowEvents` 的逐类删除改为「保留集对账」：用本轮 drafts 的 `(type, sourceId)` 计算保留集，在同一事务内删除窗口内不在集合中的事件并 upsert drafts；`cleanup` 返回实际删除的验收事件数。验证：扩展 `ai-analysis.service.spec.ts`「重跑清理」用例，断言 `attempted=false` 的知识型 ZERO_HIT 也被删除、保留事件不被误删，`yarn jest src/admin/ai-analysis/ai-analysis.service.spec.ts --runInBand` 通过。[Req: 窗口重跑必须清除不再成立的结果]
- [x] 1.2 重跑元数据：完成时写入本次操作人（`createdBy`）与 `excludedAcceptance { events, draftsFiltered, traces, conversations }`，其中 `events` 为实际删除的验收事件数。验证：单测断言管理员重跑后 `createdBy` 为该管理员、`events` 与 cleanup 返回值一致、`draftsFiltered` 单独存在；`listMetrics` 的 `excluded` 仍可读。[Req: 窗口重跑必须清除不再成立的结果]
- [x] 1.3 簇对账：对账删除事件后重算受影响簇计数；`listClusters` 默认过滤 `count=0`（保留 `includeEmpty` 调试参数）；`createRegressionFromCluster` 对 `count<=0` 返回 400；`purgeExpired` 清理 `count=0` 且 30 天未更新的簇。验证：单测覆盖列表过滤、建回归 400、purge 删除空簇；原有簇计数测试不回归。[Req: 窗口重跑必须清除不再成立的结果]
- [x] 1.4 更新 batch5 e2e：acceptance-only 窗口重跑后事件与告警均为 0；重复重跑同一窗口事件数不累加、不残留。验证：`yarn jest --config ./test/jest-e2e.json --runInBand --forceExit test/ai-ops/batch5-analysis.e2e-spec.ts` 通过。[Req: 窗口重跑必须清除不再成立的结果]

## 2. 告警方向与撤销

- [x] 2.1 修正 `evaluateAlerts` 跳过条件为 `value <= baseline*1.5 || value < 0.2`，文案补充与基线的差值（百分点）。验证：新增行为测试——值低于基线不告警、`>1.5×基线且≥20%` 告警且文案含两数与方向、低于 20% 不告警、分母 <5 不告警；`yarn jest src/admin/ai-analysis/ai-analysis.service.spec.ts --runInBand` 通过。[Req: 告警只在指标确实高于基线时产生]
- [x] 2.2 告警对账：`evaluateAlerts` 结束时删除该 `windowStart` 下本轮未保留的告警；删除与 upsert 在重跑锁内完成。验证：单测断言「先有告警→重跑归零→告警被删除」与「重复重跑幂等」；告警表无 `value <= baseline` 行。[Req: 告警只在指标确实高于基线时产生]
- [x] 2.3 e2e 断言重跑后窗口告警为空、告警列表不再返回旧窗口异常。验证：与 1.4 同一命令通过。[Req: 窗口重跑必须清除不再成立的结果]

## 3. 旧运行判官状态

- [x] 3.1 修正 `evalJudgeStatus` 的 EXTERNAL 兼容分支：`judgeErrorKinds` 非空或 `judgeError > 0` 或 `judgeErrors > 0` 即视为有失败；`judged=0` 且有失败 → `unrecorded`，`judged>0` → `ok`。验证：在 `ai-ops-eval.test.ts` 增加历史形状 fixture（`judgeError=1/2`、`judgeErrorKinds=[]`）与「部分判分成功仍为 ok」；`yarn workspace @lucky/admin-next test` 通过。[Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 3.2 页面确认：运行 `cmwwktc2w0025nr3zytvok3i3` 显示「判官状态未记录」，不显示「判官正常」或 `0/0`；`yarn workspace @lucky/admin-next check-types` 通过。[Req: 管理端页面必须如实呈现失败、禁用与未知]

## 4. 工作表标注流量过滤

- [x] 4.1 `queueFromWorksheet` 在 `traffic !== 'all'` 时按行 `source` 归一后过滤（未知按 `real`）；`meta.traffic` 如实回显。验证：`annotation-queue.service.spec.ts` 增加工作表 real/sim/acceptance/all 四个用例；`yarn jest src/admin/ai-eval/annotation-queue.service.spec.ts --runInBand` 通过。[Req: 生产标注样本必须从生产会话派生且可复现]
- [x] 4.2 本地接口验证：`GET /annotations/queue?source=worksheet&traffic=real` 所有行 `source=real`，`traffic=all` 行数不变。验证：curl 对照两个响应行数与 source 分布（不打印令牌）。[Req: 生产标注样本必须从生产会话派生且可复现]

## 5. 指标维度可读

- [x] 5.1 在前端增加维度/意图标签映射（`ALL/INTENT/INTENT_CLASS`、`knowledge/tool/unknown`、常见 intent code），未知值回退原值；分析页与告警展示改用映射。验证：为映射函数加 vitest 单测（含未知值回退）；`yarn workspace @lucky/admin-next test` 通过。[Req: 零命中必须按意图可解释]
- [x] 5.2 页面验收：分析页不出现 `INTENT_CLASS:tool`、`INTENT:user` 原始 code；`yarn workspace @lucky/admin-next check-types` 通过。[Req: 零命中必须按意图可解释]

## 6. 集成验收（本地数据）

- [x] 6.1 备份目标库后，用管理员令牌重跑 2026-11-21、11-26、11-29 三个窗口；记录 V1/V2/V3/V6 前后数字：重跑后 11-29 事件 0、11-26/11-29 告警 0、告警表无 `value <= baseline` 行、run metadata 的 `createdBy` 与排除计数正确。验证：SQL 与接口输出对照 design.md 的验证矩阵。[Req: 窗口重跑必须清除不再成立的结果]
- [x] 6.2 验证 V4/V5/V7/V8：旧运行判官状态、工作表 traffic、页面标签、空簇列表与建回归 400。验证：接口/页面/DB 三处对照，结果写入本 change 的验收记录。[Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 6.3 跑完整检查：`yarn workspace @lucky/api tsc --noEmit --pretty`、api 定向 jest、batch5 e2e、admin-next test/check-types、`openspec validate "ai-ops-result-integrity" --strict`。验证：命令退出码 0，输出无失败。[Req: 窗口重跑必须清除不再成立的结果]

## Workflow follow-up

- 按主题拆分提交（重跑对账 / 告警 / 判官 / 标注 / 前端），每提交附对应测试结果。
- 先合并 `annotation-production-queue`，再合并本 change，避免同一文件交叉修改。
- 部署时先 `prisma migrate deploy` 再启动应用；生产重跑最近 7 天窗口前先备份。
- 全部验收通过后运行 `openspec archive "ai-ops-result-integrity"`。
