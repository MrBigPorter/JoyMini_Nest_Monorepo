# Design

## Context

当前 `ai-analysis` 的窗口执行顺序是：`collectEvents → cleanupWindowEvents → persistEvents → clusterWindow → refreshAffectedClusters → collectMetrics → persistMetrics → evaluateAlerts`。

- `cleanupWindowEvents` 只删两类事件（验收会话事件、非知识型 ZERO_HIT），`persistEvents` 按 `(type, sourceId)` upsert，不会删除本轮不再产生的事件。
- `evaluateAlerts` 只 upsert 本轮候选，不删除旧告警；判定条件 `value <= baseline*1.5 && value < 0.2` 等价于「值 ≥20% 就告警」，文案固定写「高于」。
- `cluster` 只更新计数，不回收 `count=0` 的簇；`listClusters` 与 `createRegressionFromCluster` 都不校验 `count>0`。
- 每个窗口只有一行 `AiAnalysisRun`（按 `jobType+windowStart` upsert），重跑会覆盖同一行；update 分支目前不写 metadata。
- `evalJudgeStatus` 对旧 EXTERNAL 运行只用 `judgeErrorKinds` 判断失败，旧运行实际只有 `judgeError`。
- 标注队列 `queue()` 在工作表分支不接收 `traffic`。
- 分析页直接渲染 `${dimension}:${dimensionValue}`。

约束：重跑已有 Redis 锁；不改 schema；前端仅消费后端字段；历史窗口不回填。

## Goals / Non-Goals

**Goals:**

- 重跑同一窗口后，事件、告警、簇、run metadata 都收敛到本轮结果。
- 告警只在「显著高于基线且达到绝对水位」时产生，文案与数值方向一致，重跑可撤销。
- 旧 EXTERNAL 运行判官失败时显示「判官状态未记录」。
- 工作表标注模式同样遵守 `traffic`。
- 分析页指标维度可读。
- 给出可执行、可对照数字的验证矩阵。

**Non-Goals:**

- `ai-ops-snapshot` 的 acceptance 隔离（另开 change）。
- `problem_rate` 分子/分母人群重构（本次只保证告警不误报）。
- 历史窗口回填、历史告警迁移。
- 修改 schema、env/config/workflow。

## Decisions

### D1：重跑采用「保留集对账」，而不是逐类清理

- **事件**：`collectEvents` 完成后，用本轮 drafts 构造保留键集合 `(type, sourceId)`；在一个事务内删除该窗口内不在集合中的事件，并 upsert 本轮 drafts。取代 `cleanupWindowEvents` 里「验收事件 + 非知识型 ZERO_HIT」的逐类删除；验收会话仍用于过滤 drafts 和计算排除计数。这样 `attempted=false` 的知识型 ZERO_HIT、旧类型事件都会被统一清除。
- **簇**：对账删除事件时收集 `clusterId`，`clusterWindow` 后继续调用 `refreshAffectedClusters`。`listClusters` 默认只返回 `count>0`（调试可用 `includeEmpty=true`）；`createRegressionFromCluster` 对 `count<=0` 返回 400；`purgeExpired` 删除 `count=0` 且超过 30 天未更新的簇。物理删除空簇只影响 `metadata.clusterId` 引用，不影响回归用例正文。
- **告警**：`evaluateAlerts` 先算出本轮「应保留」的 `(metric, dimension, dimensionValue)` 集合，循环结束后删除该 `windowStart` 下不在集合中的告警。删除与 upsert 都在锁内完成，重复重跑幂等。
- **元数据**：完成时写入 `createdBy: 本次操作人`（无操作人时 `system`）、`excludedAcceptance: { events, draftsFiltered, traces, conversations }`。`events` 是 `cleanup` 实际删除的验收事件数；`draftsFiltered` 是 `collectEvents` 过滤掉的草稿数。
- **备选**：整窗口 delete-all 再 reinsert（弃用：事件 ID 抖动、引用断裂、写入量翻倍）；保留逐类清理再补条件（弃用：谓词仍是手写近似，继续漂移）。

### D2：告警规则改为「相对上升 + 绝对水位」

- 跳过条件改为 `value <= baseline * 1.5 || value < 0.2`：只有「大于基线 1.5 倍且不低于 20%」才告警；`value <= 0.05` 与 `baseline` 样本不足 3 天的保护保留。
- 文案改为 `"${metric} ${pct(value)} 高于近 7 天基线 ${pct(baseline)}（+${pp} 个百分点，样本 N）"`，方向与判定一致。
- 不新增阈值环境变量，沿用现有常量；基线仍为近 7 天均值。
- **已知限制**：`problem_rate` 分子是事件数、分母是回复数，人群不一致，基线可能 >100%。本规则保证「值低于基线不告警」；口径重构另开 change。

### D3：旧 EXTERNAL 判官状态按 legacy 字段推断

- `evalJudgeStatus` 的 EXTERNAL 分支改为：`judgeErrorKinds` 非空 **或** `judgeError > 0` **或** `judgeErrors > 0` 即视为有判官失败；`judged=0` 且有失败 → `unrecorded`；`judged>0` → `ok`。
- 新运行仍优先读 `judgeUnavailable`；`judgeUnavailable=false` 直接 `ok`。
- 测试补两条历史形状 fixture：`judgeError=1` / `judgeError=2` 且 `judgeErrorKinds=[]`。

### D4：工作表模式按行 `source` 过滤 traffic

- `queueFromWorksheet` 在 `traffic !== 'all'` 时按行 `source` 过滤；`source` 先归一到 `real|sim|acceptance`（未知按 `real`，与 `trafficOf` 一致），再做精确匹配。
- `meta.source` 仍为 `worksheet`，`meta.traffic` 如实回显。
- **备选**：工作表模式显式 400（弃用：controller 已承诺 `traffic` 可选，过滤更实用）。
- 该修复属于进行中的 `annotation-production-queue` 的实现缺陷，任务在本 change 中跟踪，需求名引用该 change 的「生产标注样本必须从生产会话派生且可复现」；应用顺序为先 annotation 后本 change。

### D5：指标维度展示

- 在前端建映射：`ALL→全部`、`INTENT→意图`、`INTENT_CLASS→意图类型`；`knowledge→知识型`、`tool→工具型`、`unknown→未识别`；常见 intent code 映射为中文（order 订单、wallet 钱包、coupon 优惠券、user 用户、product 商品、kyc 实名、lucky-draw 抽奖、rag 知识问答、general 通用）。
- 未知 code 回退显示原值，不隐藏；后端字段不变。

## Risks / Trade-offs

- [事件保留集误删其他任务写入的窗口事件] → 只有 `EVENT_BUILD` 写该窗口事件，且全程在窗口锁内；保留集按 `(type, sourceId)` 精确匹配，不按时间误伤。
- [大窗口单事务超时] → 事务内按 100 条分块 upsert；事件量超预期时降级为「先删后写 + 失败重跑修复」，并在任务中记录阈值。
- [删除空簇影响回归用例] → 用例只存 `metadata.clusterId`，不依赖簇行；保留 30 天再清理，且列表过滤即可满足运营。
- [基线 >100% 仍可能显示] → 本 change 只保证不误报；口径重构单独立项。
- [两个 change 同时改 annotation queue] → 先应用 `annotation-production-queue`，再应用本 change；合并前跑同一组 annotation 测试。
- [重跑大规模清历史事件] → 先在本地/预发演练并备份；生产只重跑最近 7 天窗口，逐日观察。

## Migration Plan

1. 无 schema 变更，无需迁移。
2. 发布代码后，重跑受影响的最近 7 天窗口（本地先跑 11-21/11-26/11-29 验证）。
3. 重跑前对目标库做备份；删除不可逆，但与本 change 的目标一致。
4. 回滚：回滚代码即可；已清理的旧事件/告警不会自动恢复，如需恢复走备份。
5. 部署顺序仍要求 `prisma migrate deploy` 先于应用启动（该约束属于部署流程，不在本 change 内修改）。

## Verification Matrix

| # | 场景 | 操作 | 通过标准 |
|---|---|---|---|
| V1 | 重跑后事件归零 | 重跑 2026-11-29 窗口 | `GET /events?window=11-29` 返回 0 条；DB 该窗口 `ZERO_HIT` 为 0 |
| V2 | 重跑后旧告警撤销 | 重跑 2026-11-26 / 11-29 | 这两窗口 `ai_analysis_alerts` 为 0；列表不再展示 |
| V3 | 告警方向一致 | 全量查 `ai_analysis_alerts` | 不存在 `value <= baseline` 的行；文案方向与数值一致 |
| V4 | 旧运行判官状态 | 打开运行 `cmwwktc2w0025nr3zytvok3i3`（judgeError=1, kinds=[]） | 显示「判官状态未记录」，不显示「判官正常」、不显示 0/0 |
| V5 | 工作表 traffic | `GET annotations/queue?source=worksheet&traffic=real` | 所有返回行 `source=real`；`traffic=all` 行数不变 |
| V6 | 运行元数据 | 管理员触发重跑后查 run metadata | `createdBy` 为本管理员；`excludedAcceptance.events` 等于 cleanup 删除数；`draftsFiltered` 单独存在 |
| V7 | 维度可读 | 打开分析页指标区 | 不出现 `INTENT_CLASS:tool` 等原始 code；中文标签齐全 |
| V8 | 空簇 | 列表与建回归 | `count=0` 簇不出现在列表；从该簇建回归返回 400 |

### 执行命令

```bash
yarn workspace @lucky/api tsc --noEmit --pretty
cd apps/api && yarn jest \
  src/admin/ai-analysis/ai-analysis.service.spec.ts \
  src/admin/ai-eval/annotation-queue.service.spec.ts \
  --runInBand
cd apps/api && yarn jest --config ./test/jest-e2e.json --runInBand --forceExit \
  test/ai-ops/batch5-analysis.e2e-spec.ts
yarn workspace @lucky/admin-next test
yarn workspace @lucky/admin-next check-types
openspec validate "ai-ops-result-integrity" --strict
```

本地验收：用当前 dev 库重跑 11-21 / 11-26 / 11-29 三个窗口，记录 V1–V8 的前后数字；不打印令牌与凭证。
