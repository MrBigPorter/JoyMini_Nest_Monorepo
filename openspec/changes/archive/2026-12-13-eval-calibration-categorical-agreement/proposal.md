# Proposal

## Why

样本校准目前只把判官结论与人工标注归为「通过 / 不通过」二元：判官只有 `pass` 算通过，人工只有 `solved` 算通过。这样 `partial` 与 `unsolved` 的差异被吞掉，判官的分类偏差（例如把部分正确的回答判成 `unsolved`，或把编造内容判成 `partial`）在一致率里看不出来。Langfuse Score Analytics 对分类型 Score 采用混淆矩阵、一致率、Cohen's κ、加权 F1 的口径；本变更在保留二元通过率的前提下补上分类一致性，让判官口径可观察、可复算。

## What Changes

- 样本级校准响应新增分类对比：判官 `solved / partial / unsolved` × 人工 `solved / partial / unsolved` 的 3×3 混淆计数、分类一致率、Cohen's κ、加权 F1 与分类样本量。
- 人工 `unsafe` / `abstain` 不计入分类比较，响应返回排除条数与原因。
- 既有二元字段 `agreementRate`、`humanPassRate`、`judgePassRate` 的语义与数值 MUST NOT 改变。
- 分类指标沿用既有约束：n≥20 才出结论且 n<20 只显示「样本不足」；`judge_error` 不计入样本量；不混合指标族；数据库不可用返回 503；结果只用于评估判官，不进入任何指标或发布证据。
- 外部运行 `answer_accuracy` 不返回分类矩阵，明确标记不适用。
- 按运行、按会话集查询的行为保持不变。
- 管理端样本校准卡同时展示二元通过率与分类一致性两块。

## Capabilities

### New Capabilities

无。本变更不引入新 capability。

### Modified Capabilities

- `admin-ai/quality-loop`: Requirement「判官校准必须可计算且可见」扩展为按校准样本返回分类混淆计数、分类一致率、Cohen's κ 与加权 F1，同时保持二元通过率与旧查询口径不变。

## Impact

- `apps/api`：样本级校准查询的响应字段与类型（只读聚合，不新增持久化状态）。
- `apps/admin-next`：评测面板样本校准卡、类型定义与测试。
- `docs/AI-joymini/135`：补记分类一致性口径与 Langfuse 对应关系。
- 不改数据库 schema，不改判官 prompt、评分规则与运行执行，不新增外部依赖。
- 前置顺序：先收口并归档 `eval-sample-calibration`；本变更的 delta 以它之后的 Requirement 文本为基线。
