# Proposal

## Why

用户点确认提现后，`ai_action_requests` 从 `CONFIRM_CREATED` 进入 `CONFIRMED` 等待短信验证码；如果用户不输码、验证码过期，或 Redis 待执行任务过期，没有任何路径把这条记录迁走。`expireDue()` 每分钟只扫 `CONFIRM_CREATED`，新消息的 `superseded` 清理又刻意排除 `CONFIRMED`，于是审计与运营诊断里会永久挂着一条「已确认待执行」的动作，实际早已不可能执行。8.4 回归的 Observation 5 已记录该缺陷。

同时，重发验证码只发送新码，不续期 Redis 待执行任务与 DB 截止时间，导致用户在窗口末尾重发后，新验证码仍会被提前判死。本次一次性收口状态机，不改 schema，历史卡住行由上线后首次扫描自动迁移。

## What Changes

- 过期扫描覆盖 `CONFIRMED`：每分钟将 `status='CONFIRMED'` 且 `expiresAt` 已过的记录迁移为 `EXPIRED`，并写入可区分的原因；不触碰 `TRANSFERRED` / `CANCELLED` / `EXECUTED`。
- 确认时为所有动作维护 `expiresAt`：非 OTP 动作写入执行租约，OTP 动作写入验证码窗口，让该字段始终表示「此后再也不会变更状态」的截止线。
- 重发验证码同步续期：OTP 有效期、Redis 待执行任务 TTL、DB `expiresAt` 三者保持同序；动作已终态时拒绝发码并清理待执行任务。
- 验码执行时状态 CAS 失败，仅当记录仍为 `CONFIRMED` 时迁移为 `EXPIRED`；业务执行失败仍记为 `FAILED`，语义不变。
- 读取侧与截止时间一致：动作上下文、聊天里的文字「确认」与 6 位数字输入，都按 `CONFIRMED` 是否过期给出提示或拒绝。
- 无 schema 迁移；部署后首次扫描会批量收口历史过期 `CONFIRMED` 行。

## Capabilities

### New Capabilities

- 无。

### Modified Capabilities

- `ai-customer/action-confirmation`: 新增「已确认动作必须在截止时间后落终态」「重发验证码必须同步续期」「读取侧必须与截止时间一致」三条 Requirement；既有 Requirement 的语义不变。

## Impact

- 代码：`apps/api/src/client/ai-customer/` 下的生命周期、确认服务、主服务、动作上下文及其单测。
- 数据：仅新增 `ai_action_requests` 状态写入，无表结构变更。
- 指标：`ai_action_total{result="expired"}` 计数增加，标签口径不变。
- 运营与评测：超时动作会在管理端显示为 `EXPIRED`，并可能触发 `action_unfinished` 诊断；评测 `action_completed` 对「确认后未完成 OTP」的判定会从 `CONFIRMED` 的 pass 变为 `EXPIRED` 的 fail。
- 生产：部署后的第一次每分钟扫描会批量迁移历史过期 `CONFIRMED` 行，只写状态与原因，不触发任何业务执行。
