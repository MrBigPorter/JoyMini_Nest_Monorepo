# Proposal

## Why

`/ai-ops/reports` 目前只有「最新一份报告 + 历史表」，运营看不到任何趋势；运营侧其余页面只有今日快照或按天明细，无法回答「最近一周/一月是在变好还是变坏」。同时文件型评测报告存在三个真实缺陷：只扫描顶层目录导致 `daily-<date>/` 中的报告不可见、按文件 mtime 排序在重新 checkout 后失真、旧报告缺少 `gatePassed` 时被强制显示为门禁失败。

## What Changes

- 新增按 UTC 日持久化的运营指标快照：同一天可重复重算且替换而非累加，分母为 0 时保留空值而不是 0。
- 新增运营趋势读取：只返回已结束的完整 UTC 日，缺失日不补点、不插值。
- 修正评测报告枚举与排序：覆盖日目录、按报告生成时间排序、旧格式标记为「门禁数据缺失」而不是失败。
- 新增评测运行趋势与跨运行可比性标记：数据集或判官版本变化时断开线段并给出原因。
- 将 `/ai-ops/reports` 重构为「评测 / 运营」双 tab，路由与角色权限保持不变。
- 新增多实例安全的每日快照任务与手工补跑入口；单日失败不阻断其他日。

## Capabilities

### New Capabilities

- `admin-ai/ops-trends`: 运营指标按 UTC 日快照留存与趋势读取；评测报告趋势、旧格式兼容与跨运行可比性；趋势接口的角色保护。

### Modified Capabilities

（无。`admin-ai/insights` 与 `admin-ai/quality-loop` 的既有 Requirement 语义不变。）

## Impact

- 代码：`apps/api` 的 admin AI 运营与评测模块；`apps/admin-next` 的报告页与新增趋势组件。
- API：新增 `GET /admin/ai-eval/reports/trend`、`GET /admin/ai-ops/trends`。
- 数据库：新增按日指标快照表，并为会话、动作请求补充时间/状态索引。
- 运维：新增 02:30 UTC 快照任务与手工补跑 CLI；趋势历史从上线日开始积累，不回溯。
