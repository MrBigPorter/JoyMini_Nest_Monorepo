# Proposal

## Why

外部评测跑完后登记基线会被「指标版本不一致」拒绝：服务端当前接受版本停在 `3`，而 harness 与口径文本已经升到 `4`。同一份 `judgeAgreement` 还同时承担两层含义——每例的「多数票 / 成功次数」（2:1 记 0.67）与运行汇总的「全票一致用例 / 可测用例」——契约正文却写成第三种「全票一致的尝试占比」。结果是数字不可比、登记不可用、结论不可信。

## What Changes

- 服务端接受并记录的当前指标版本与 harness、`METRICS.md` 对齐为同一版本号；不一致时由可执行检查发现，登记基线与跨运行比较拒绝并给出可读原因，运行结果仍可查看但标注「不可比」。
- 把 `judgeAgreement` 的两层口径写清，不再同名冒充：
  - 每例：多数阵营票数 / 成功判定次数（全票 1、2:1 为 0.67）。
  - 运行汇总：全票一致用例 / 可测用例（≥2 次成功）；基线稳定性门槛只看汇总。
- 修正契约正文与自身 2:1 场景的自相矛盾（当前正文「全票一致的尝试占比」）。
- 历史 run 不重算、不改写；版本只升不改。

**非目标：** 多判官、数据集主源、schema 变更、判官行为 / prompt / 判官输入改动、历史 run 重判、生产部署。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `ai-customer/quality-loop`：修改「指标定义必须显式且可版本化」，要求服务端当前指标版本与口径文本及 harness 写入版本同一，不一致时拒绝登记 / 比较但保留可查看；修改「答案判定必须重复采样并报告一致性」，分别定义每例与运行汇总的 `judgeAgreement`，并规定门槛只看汇总。

## Impact

- **api**：`apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts`（版本常量与登记校验）、`run-evidence.util.ts`（版本检查）、相关 Jest 用例。
- **tools/eval**：`tools/eval/e2e/metrics-spec.mjs`、`report.mjs`、`METRICS.md` 与现有 `node --test` 用例。
- **兼容性**：外部 run 的 `metricSpecVersion` 与当前不一致时不可登记基线、不可直接比较；旧结果保留只读展示。
- **不改动**：数据库 schema、判官模型与 prompt、SSE / 检索 / 意图等其他 AI 模块。
