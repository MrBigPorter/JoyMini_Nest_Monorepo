# admin-ai/insights Specification

## Purpose

规定 admin 端 AI 对话运营指标的聚合口径与展示契约。

## Requirements

### Requirement: 指标必须说明口径

系统 SHALL 返回 conversations/messages/transfers/feedback/usage，并附带口径说明。比率类指标在分子与分母均为 0 时 MUST 显示「暂无样本」，MUST NOT 显示 0% 或 0.0%。

#### Scenario: 查看指标

- **WHEN** 运营打开 `/ai-ops/insights`
- **THEN** 看到指标与 notes

#### Scenario: 比率为 0/0

- **WHEN** 某比率的分子与分母都为 0
- **THEN** 页面 MUST 显示「暂无样本」，MUST NOT 显示 0%

### Requirement: 转人工率必须可拆分

系统 SHALL 返回转人工总数与按 reason 分布。

#### Scenario: 转人工原因

- **WHEN** 有转人工会话
- **THEN** 页面展示原因分布

### Requirement: 统计区间必须支持同日同时段对比

指标接口 SHALL 同时接受仅日期（`YYYY-MM-DD`）与完整 ISO 时间两种区间输入。仅日期时 SHALL 保持当日整天口径；完整时间时 SHALL 按给定时刻精确截取，MUST NOT 扩展到整天。前端 SHALL 以两个等长区间展示「本期 / 对比期 / 差值 / 方向 / 分母」，差值 MUST 等于本期减对比期；任一指标分母小于 20 时 MUST 显示「样本不足」且不给方向结论。

#### Scenario: 日期输入保持原行为

- **WHEN** 请求区间为 `from=2026-12-11&to=2026-12-11`
- **THEN** 统计区间为当日 00:00:00.000 至 23:59:59.999，与变更前一致

#### Scenario: 完整时间精确截取

- **WHEN** 请求区间为 `from=2026-12-12T00:00:00Z&to=2026-12-12T10:00:00Z`
- **THEN** 返回的统计区间精确为这两个时刻，不扩展到当天结束

#### Scenario: 今天对比昨天同一时段

- **WHEN** 用户选择「今天 vs 昨天同一时段」
- **THEN** 两个区间长度相同，页面展示本期值、对比期值、差值、方向与分母，差值为本期减对比期

#### Scenario: 分母不足

- **WHEN** 某指标本期或对比期的分母小于 20
- **THEN** 该指标显示「样本不足」，不展示方向结论，也不显示 0% 或 0.0%
