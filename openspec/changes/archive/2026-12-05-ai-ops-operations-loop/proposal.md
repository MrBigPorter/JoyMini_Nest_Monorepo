# Proposal

## Why

运营侧已经能看指标、看评测、看流程，但「改」的环节还不可信：日快照按 `NOT_SIMULATION_TRAFFIC` 排除了 sim，与 `problem-analysis` 主 spec「sim 计入业务」的口径冲突；簇、告警、评测晋升/取消只在日志里留痕，无法按操作追溯；提示词改了只能等重启，回滚没有入口；发布门禁的开关只存在于部署 workflow，应用侧没有可信记录与失败降级路径。要让运营的每一次改动都可追溯、可回滚、可观测，形成 observe → learn 的闭环。

## What Changes

- 日快照业务分母只排除 `acceptance` 流量；`real` 与 `sim`（含 `simulation_support_v1`）计入业务，与 `problem-analysis` 主 spec 对齐。可归属会话的指标（会话量、转人工、动作、反馈、延迟、意图）排除验收会话；无会话关联的指标（SLA 快照、按用户日用量）保持原口径并在趋势诊断中标注「不可隔离 acceptance」。排除计数与原因可读取，但不混入业务序列；只有验收流量的日子，可归属指标返回空值而不是 0%。
- 簇与告警操作写入可查询审计，范围限定为真实存在的写操作：簇状态/负责人/修复类型变更、从簇创建回归、告警确认。创建/合并/撤销簇与撤销告警当前没有接口，移出范围；将来新增时按同一契约补齐。
- 评测 promote 与 cancel 写入可查询审计，并保证状态成对、cancel 幂等、已是基线的 promote 幂等且不写第二条审计。
- Prompt 版本可激活、可回滚；回滚 = 重新激活版本号小于当前 active 的最大既有版本，无更早版本返回可读错误；激活/回滚写审计；生效版本变化能被发布证据校验感知。
- 新增 Prompt 生命周期能力：版本不可变、同一提示词至多一个 active、多实例 1 分钟内一致、每轮记录实际版本、读取失败回落代码默认值并告警。
- 发布门禁模式由应用侧显式发布开关（`SystemConfig`）控制，默认关闭（advisory）；证据响应返回当前开关值，部署 workflow 优先读取该值，读不到按「部署输入 → 仓库变量 → advisory」回落；开关变更审计；配置缺失/非法/读取失败回落 advisory 并告警，不误阻断。
- 审计查询覆盖上述全部治理操作；审计写失败不阻塞主流程，但必须 ERROR 告警并可聚合。

## Capabilities

### New Capabilities

- `admin-ai/prompt-lifecycle`: 提示词版本的激活、回滚、多实例一致性与生效版本可观测契约。

### Modified Capabilities

- `admin-ai/ops-trends`: `运营指标必须按完整 UTC 日留存并可重算` 增加快照分母只排除 acceptance（real+sim 计入）、隔离范围与排除计数的语义。
- `admin-ai/kb-regression`: `证据门禁必须区分告警与阻断` 增加应用侧发布开关、证据暴露开关值、部署回落顺序、开关审计的语义。
- `admin-ai/flow-governance`: `审计必须可查询` 扩展为覆盖真实簇/告警写操作、评测 promote/cancel、Prompt 激活/回滚，并增加审计写失败不阻塞的约定。
- `admin-ai/problem-analysis`: 新增 `簇与告警操作必须可审计`，范围限定为现有写接口。
- `admin-ai/quality-loop`: 新增 `评测晋升与取消必须可审计`，含 promote 幂等语义。

## Impact

- 代码：`apps/api`（ai-ops 快照与趋势、ai-analysis 簇/告警、ai-eval promote/cancel、ai-prompt、release evidence、公共审计写入）、`apps/admin-next`（审计查询视图、Prompt 回滚入口、发布开关展示）。
- Workflow：仅改 `.github/workflows/deploy-backend.yml` 一处——判定前读取证据中的应用侧发布开关，读不到按既有输入/仓库变量/advisory 回落（已获批准）。
- 数据：复用既有 `AdminOperationLog`、`AiOpsMetricDaily.meta` 与 `SystemConfig`，不新增表或列。
- 配置：不新增环境变量；发布开关走既有服务端配置载体。
- 依赖：无新增第三方依赖。
- 不涉及 Flutter 端；不做发布百分比灰度。
