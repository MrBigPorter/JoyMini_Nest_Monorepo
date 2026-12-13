# Tasks

## 1. 服务端指标版本对齐

- [x] 1.1 将 `CURRENT_METRIC_SPEC_VERSION` 从 `'3'` 改为 `'4'`，并更新注释说明真源是 `tools/eval/e2e/metrics-spec.mjs`；运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 通过 [Req: 指标定义必须显式且可版本化]
- [x] 1.2 更新受影响的 Jest 夹具与断言到 `'4'`（`promotableRun`、错误信息、baseline 相关用例），新增「v4 外部 run 可登记基线」与「v3 run 被拒且原因可读、结果仍可查询」用例；运行 `yarn workspace @lucky/api jest src/admin/ai-eval` 全绿 [Req: 指标定义必须显式且可版本化]
- [x] 1.3 对本地库执行只读统计 `SELECT mode, metric_spec_version, scope, is_baseline, count(*) FROM ai_eval_runs GROUP BY 1,2,3,4`，把旧版本 run 数量写入变更记录，确认 8 条 v3 run 只读可见且不可登记 [Req: 指标定义必须显式且可版本化]

## 2. judgeAgreement 两层口径统一

- [x] 2.1 更新 `tools/eval/e2e/METRICS.md`：指标表与 §2.1 明确标注每例值与运行汇总值各自的分母，并在版本历史补一行 v4「仅对齐版本、未改口径」；检查文档中两处定义均可独立读懂 [Req: 答案判定必须重复采样并报告一致性]
- [x] 2.2 补充 harness 汇总层测试：全票一致 + 2:1 + 平票 → 汇总 `1/3`；2:1 用例不进全票；仅 1 次成功不进分母；运行 `cd tools/eval/e2e && node --test` 全绿 [Req: 答案判定必须重复采样并报告一致性]
- [x] 2.3 补充服务端每例测试：全票 → 1、2:1 → 0.67、平票 → `judge_error` 且保留逐次结果；确认运行汇总层不把 2:1 计为全票；运行 `yarn workspace @lucky/api jest src/admin/rag src/admin/ai-eval` 全绿 [Req: 答案判定必须重复采样并报告一致性]

## 3. 版本漂移检查

- [x] 3.1 新增 `tools/eval/e2e/version-alignment.test.mjs`：读取 `metrics-spec.mjs` 的 `METRIC_SPEC_VERSION` 与服务端源码中的 `CURRENT_METRIC_SPEC_VERSION`，不一致即失败并打印两端实际值；运行 `node --test version-alignment.test.mjs` 通过 [Req: 指标定义必须显式且可版本化]
- [x] 3.2 在 `METRICS.md` 写明该检查的命令与失败含义；按文档命令执行一次并确认失败时的提示可定位到两个文件 [Req: 指标定义必须显式且可版本化]

## 4. 集成验证

- [x] 4.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty`、`yarn workspace @lucky/api jest src/admin/ai-eval src/admin/rag`、`cd tools/eval/e2e && node --test`、`openspec validate "eval-metric-version-alignment" --strict`，四条命令全部通过并记录输出 [Req: 指标定义必须显式且可版本化]

## Workflow follow-up

- 验收通过后运行 `openspec archive eval-metric-version-alignment`，把 delta 同步进 `ai-customer/quality-loop`。
- 回填 `docs/AI-joymini/132-AI模块配置面全景对齐与迭代.md` 的 I0 状态与决策台账。
