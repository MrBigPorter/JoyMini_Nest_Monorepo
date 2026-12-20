# answer-scope-fact-contract 验收记录（本地回滚演练）

> 日期：2026-12-19
> 环境：`lucky-backend-dev` 容器内隔离 API 实例（`PORT=3901`，加载当轮 `yarn workspace @lucky/api build` 产物 `dist/main.js`）+ `joy_mini`。
> 开关：`switches.answerFactContractEnabled`（默认 `false`）。演练用隔离进程环境变量 `AI_ANSWER_FACT_CONTRACT_ENABLED` 切换开/关，不写共享 DB `ai_config_items`，不改常驻实例、env 文件与 compose。演练结束已停止该进程并确认端口释放，临时脚本已清理。
> 令牌：在容器内用继承的真实 `ADMIN_JWT_SECRET` 于内存签发管理员 token；不读取 `.env*`、不打印/不落盘密钥或 token。
> 生产未部署。

## 1. 默认关闭（旧链路 / 旧指标不变）

| 检查项 | 结果 |
|---|---|
| `GET /api/v1/admin/ai-config?group=switches` | `key=switches.answerFactContractEnabled`，`value=false`，`source=default`，`version=0` |
| harness 默认参数（关闭） | `judgeSpecVersion=v7`，`metricSpecVersion=6` |
| 旧判官/提示词配对回归 | Jest 通过（见 §5；关闭默认仍走 `v7/correctness-v3`，`answer_accuracy-v4`） |
| 历史 v4 运行读取 | run `cmxt0x7i2007hrr3zt75a5sjt` 可查：`COMPLETED`、`EXTERNAL`、`judgeSpecVersion=v7`、`metricSpecVersion=6`、`metricFamily=answer_accuracy-v4`、`accuracy=0.9758`（历史值未重算） |
| 演练运行创建/收录（关闭） | 新建 run `cmxtah2ai000brrqjd4jfapnl`：`judgeSpecVersion=v7`、`metricSpecVersion=6`、`metricFamily=answer_accuracy-v4`、`status=COMPLETED` |

演练用例为合成数据（fingerprint `rehearsal-afc-rollback`，含 1 条 knowledge 用例及 `requiredFacts`），变量映射钉住 `judge-input-v7`（`cmxrr6ixg0004rr400fu7i1fa`）。

## 2. 开启（新运行走 v8 / correctness-v4 / v5）

| 检查项 | 结果 |
|---|---|
| 隔离实例重启后配置 | `value=true`，`source=env`，`version=0` |
| harness 默认参数（开启） | `judgeSpecVersion=v8`，`metricSpecVersion=7` |
| 判官提示词配对回归 | Jest 通过：`v8 ↔ correctness-v4`，指标族 `answer_accuracy-v5`（见 §5） |
| 演练运行创建/收录（开启） | 新建 run `cmxtaiaxs0003rrtf1acnjrb6`：`judgeSpecVersion=v8`、`metricSpecVersion=7`、`metricFamily=answer_accuracy-v5`、`status=COMPLETED`；`requiredFactsFingerprint` 落库 |
| 与关闭态 v4 基线跨族比较 | 创建时显式传 `baselineRunId=cmxtah2ai000brrqjd4jfapnl`，收录结果给出可读原因：`cross-family comparison: answer_accuracy-v5 vs answer_accuracy-v4`，未产生基线差值 |

变量映射钉住 `judge-input-v8`（`cmxt9546a0004rr3z02y42lj5`）。

## 3. 回滚关闭（可回退、历史运行可查）

| 检查项 | 结果 |
|---|---|
| 隔离实例去掉开关变量重启 | `value=false`，`source=default`，`version=0` |
| harness 默认参数 | 回到 `judgeSpecVersion=v7`，`metricSpecVersion=6` |
| 历史/演练 v4 运行可查 | `cmxtah2ai000brrqjd4jfapnl`：`judgeSpecVersion=v7`、`metricSpecVersion=6`、`answer_accuracy-v4`、`accuracy=1`，未被重算或删除 |
| 历史/演练 v5 运行可查 | `cmxtaiaxs0003rrtf1acnjrb6`：`judgeSpecVersion=v8`、`metricSpecVersion=7`、`answer_accuracy-v5`、`accuracy=1`，跨族原因保留 |
| 更早历史 v4 运行可查 | `cmxt0x7i2007hrr3zt75a5sjt` 仍为 `v7/spec6/v4`，数值不变 |

## 4. 回滚兼容修复（7.4 演练发现）

- harness `buildRunMetadata` 的 `metricSpecVersion` 改为随有效判官版本配对（默认 v8→7、旧判官 v7/v6/更早→6），显式 `E2E_METRIC_SPEC_VERSION` 仍优先。
- `report.mjs` 按运行元数据的指标规范版本/指标族渲染摘要与口径行，v4/spec6 运行保留旧族文案。
- 服务端 `buildExternalSummary`/基线比较/promote 支持历史 `answer_accuracy-v4` + spec 6 回退路径，同时继续拒绝族与规范版本不匹配及未注册指标族。

## 5. 自动化回归

| 命令 | 结果 |
|---|---|
| `node --test tools/eval/e2e/metrics-spec.test.mjs tools/eval/e2e/run.test.mjs tools/eval/e2e/report.test.mjs` | 91 通过 |
| `node --test tools/eval/e2e/*.test.mjs` | 278 通过 |
| `yarn jest src/admin/ai-eval/ai-eval-external.service.spec.ts src/admin/ai-eval/quality-contract.spec.ts` | 98 通过 |
| `yarn jest src/admin/ai-eval/ai-eval-dataset.service.spec.ts src/admin/ai-eval/eval-dataset-version.service.spec.ts src/admin/ai-eval/judge-spec.spec.ts` | 222 通过 |
| `yarn workspace @lucky/api tsc --noEmit --pretty` | 0 错误 |
| `yarn workspace @lucky/api build` | 成功，隔离实例运行该构建产物 |
