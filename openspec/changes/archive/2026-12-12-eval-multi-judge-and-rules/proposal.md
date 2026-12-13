# Proposal

## Why

评测运行目前一次只调用一个判官模型，只产出固定的布尔结论，模型之间的分歧不可见，也无法用数值或分类口径评同一批用例。I1 已建好 evaluator / version / rule / assignment / score 的配置底座，但运行时没有接线：规则上的 filter、sampling、delay 字段只是存着，判官输出定义与分数类型也没被消费。本轮把多判官、分数类型、规则执行与模型间一致率接上，让「谁和谁不一致」成为可观察、可追溯的结果。

## What Changes

- 一条规则可挂多个判官版本（assignment），运行时对同一用例按每个 assignment 独立调用、独立落分；MUST NOT 合成为单一结论。
- 判官输出定义驱动分数类型与校验：NUMERIC（min/max）、BOOLEAN、CATEGORICAL（枚举）；不合法输出记为判官失败并留痕，不记 0 分。
- 规则运行时支持目标过滤（给出排除原因、不进分母）、确定性采样（对「运行+用例+规则」做 sha256 映射，跨实例稳定）与延迟派发（只推迟、不改样本）。
- 单个判官失败隔离：一路超时或报错不阻塞其他判官；运行摘要按判官/指派分计成功与失败；某路全部失败时标「不可用」，一致率标「不可计算」。
- 报告新增模型间一致率（派生只读指标），不改写每例 verdict、既有 accuracy 或发布证据。
- **BREAKING**：判官分数唯一键从「运行+用例+判官版本」扩展为「运行+用例+判官版本+规则指派」，需要数据库迁移与历史行回填。

## Capabilities

### New Capabilities

<!-- 无新增能力，复用既有评测质量闭环契约。 -->

### Modified Capabilities

- `admin-ai/quality-loop`: 新增多判官独立出分、分数类型与输出定义校验、规则过滤/确定性采样/延迟、判官失败隔离、模型间一致率五项行为；修改判官分数唯一键的既有契约。

## Impact

- **数据库**：`eval_scores` 唯一键与列约束调整，新增迁移；`eval_rules`、`eval_rule_evaluator_assignments` 既有字段开始被运行时读取。
- **后端**：`apps/api/src/admin/ai-eval`（判官分数、规则、evaluator 服务与控制器）、`apps/api/src/admin/rag`（判官执行链路与运行摘要）。
- **评测 harness**：`tools/eval/e2e`（指标定义、报告、判官与运行测试）。
- **不影响**：`apps/admin-next`（管理端编辑面留到 I4）、判官 prompt 文本、指标族与指标版本、生产部署。
