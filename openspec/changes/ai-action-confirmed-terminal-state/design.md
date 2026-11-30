# Design

## Context

见 [proposal.md](proposal.md) 与 [spec delta](specs/ai-customer/action-confirmation/spec.md) 了解动机与行为契约。当前实现约束：

- `ai_action_requests.status` 是自由字符串，所有迁移靠应用层 `updateMany` 做 CAS；没有 DB enum。
- 已有索引 `idx_ai_action_status_expiry(status, expiresAt)`，适合按状态 + 截止时间扫描。
- `expireDue()` 每分钟运行，是现成的兜底入口；多副本会各自触发，依赖行级 CAS 保证幂等。
- `CONFIRMED` 目前只有提现会停留；其余动作在同一个请求内完成 `CONFIRM_CREATED → CONFIRMED → EXECUTED`。
- 提现的三处时间：OTP 有效期 300s、Redis 待执行任务 330s、DB `expiresAt` 在确认时被续到 330s。
- 不新增表/列；历史过期 `CONFIRMED` 行必须在部署后自行收口。

## Goals / Non-Goals

**Goals:**

- 让 `expiresAt` 在 `CONFIRMED` 阶段成为唯一且始终刷新的截止线，扫描只看这一个字段。
- 既覆盖「提现放弃 OTP」，也覆盖「非 OTP 执行中进程崩溃」留下的孤儿行。
- 扫描、重发、验码三条路径对截止时间的理解完全一致。
- 历史行无需迁移脚本，首次扫描自动转终态。

**Non-Goals:**

- 不引入分布式锁或独立 sweep 任务：现有每分钟 cron + 行级 CAS 已足够。
- 不新增状态值、不改 `markFailed` 的允许来源、不改评测口径。
- 不清理 Redis 中已自然过期的 key（TTL 已负责）。
- 不处理 `expiresAt IS NULL` 的历史脏行（现有创建路径始终写入该字段）。

## Decisions

### 1. 两次按状态的 `updateMany`，不合并成 `status IN (...)`

`expireDue()` 拆成私有 `sweepExpired(status, error)`，顺序扫 `CONFIRM_CREATED` 与 `CONFIRMED`，各自写不同的 `error` 原因。

- 合并成一条 `IN` 查询只能写一个错误文本，审计无法区分「没点确认」与「点了确认但没完成」。
- 两次查询都能精确命中 `(status, expiresAt)` 索引前缀；单条 `IN` 反而是两个范围扫描。
- 不新建独立 task：现有 cron 已有日志、指标与错误隔离，新增模块只增加装配成本。
- 指标标签保持 `ai_action_total{action="*", result="expired"}`，状态拆分只写日志，避免改仪表盘口径。

### 2. `expiresAt` 是统一截止线；非 OTP 动作写执行租约

在 `CONFIRM_CREATED → CONFIRMED` 的 CAS 中，所有动作都刷新 `expiresAt`：

- `needsOtp`：`now + OTP_TTL + 30`，与现有行为一致。
- 非 OTP：`now + 60s` 执行租约，只用于兜底进程崩溃留下的孤儿行。

为什么不扫描 `confirmedAt` 或 `updatedAt`：

- `confirmedAt` 没有索引，且 OTP 与非 OTP 语义不同，需要两套窗口。
- `updatedAt` 会被任何无关更新重置，语义不稳定。
- 新增 `execute_before` 列最干净，但要上生产 schema 迁移；本次缺陷修复不值得。

安全性来自条件互补：执行 CAS 要求 `status='CONFIRMED' AND expiresAt > now`，扫描只取 `expiresAt < now`，两者不可能同时命中同一行。

### 3. 重发顺序：预检 → 发码 → DB CAS → Redis EXPIRE

`resendWithdrawOtp` 的处理顺序固定为：

1. 有 `requestId` 时先确认记录仍为 `CONFIRMED`；否则清待执行任务并拒绝，不发码。
2. 发送短信；失败直接抛出，不延长任何窗口。
3. 用 CAS 把 DB `expiresAt` 续到 `now + OTP_TTL + 30`；`count=0` 说明并发终态，清任务并返回 400。
4. 用 `EXPIRE` 延长 Redis 待执行任务 TTL；返回 false 只告警，不复活已删除的 key。

先发码再续期，是为了避免「短信没发出去，窗口却被延长」；极端情况下短信已发但 CAS 输给并发终态，则清任务并让用户重来，不会留下可用验证码配死记录。

Redis 侧用 `EXPIRE` 而不是 `SET` 重写：`SET` 会复活一个已被 `pop` 或取消删除的 key，等于把终态任务重新变成可执行。

### 4. CAS 失败落 `EXPIRED`，业务失败仍落 `FAILED`

`confirmWithdrawOtp` 中区分两类失败：

- 状态 CAS 失败（记录已过期、已被扫走、已转人工或已取消）：调用新增的 `markExpiredIfConfirmed`，来源限定 `['CONFIRMED']`，绝不覆盖 `TRANSFERRED/CANCELLED/EXECUTED`。
- 验码通过后业务执行抛错：仍走 `markFailed`，保持「执行失败」语义。

不直接把整个 catch 改成 `EXPIRED`，否则真实业务失败会被误标成超时。

### 5. 读取侧用同一个截止时间判断

`action-context` 的 `expired` 从「仅 `CONFIRM_CREATED`」扩到 `CONFIRM_CREATED | CONFIRMED`，直接复用 DB `expiresAt`。聊天里的文字「确认」与 6 位数字入口都先看这个标记：

- 过期 → 明确回复过期，不进入验码，也不回复「验证码已发送」。
- 未过期 → 保持现有行为。

这样扫描前的最大一分钟窗口内，用户看到的提示也与真实状态一致。

## Risks / Trade-offs

- **评测口径漂移**：评测把 `CONFIRMED` 记为 pass、`EXPIRED` 记为 fail；确认后未完成 OTP 的会话会在快照晚于截止时间时翻成 fail。对「放弃 OTP」这是期望信号；本次不改评测，PR 中说明。
- **管理端颜色变化**：超时行从蓝色「已确认待执行」变红色「已过期」，并触发 `action_unfinished` 诊断。属于预期可见性提升，无前端改动。
- **首次扫描批量收口**：部署后第一次 cron 会更新所有历史过期 `CONFIRMED` 行。只写状态与原因，不触发业务执行；日志记录数量，异常大时再考虑分批。
- **部署瞬间在途行**：旧副本刚确认的非 OTP 行，其 `expiresAt` 可能已过；新副本扫描理论上可能先将其标为过期，随后 `markExecuted` 因 CAS 失败而跳过。窗口极小，接受并在 PR 记录。
- **指标重复计数**：极端竞争下，sweep 与验码失败分支可能各记一次 `expired`。指标仅用于趋势，不做精确对账。
- **时钟**：写入与比较都使用应用时钟；副本间秒级偏差对 60s 以上窗口无影响。

## Migration Plan

1. 无 schema 迁移；随后端正常发布。
2. 发布后观察首次 `expired CONFIRMED × N` 日志与 `ai_action_total{result="expired"}` 增量，确认 N 与预期积压量级一致。
3. 回滚策略：代码回退即可；已迁移的 `EXPIRED` 行是合法终态，不回写 `CONFIRMED`，也不需要数据修复。未完成扫描的行会在回滚后重新滞留，属于已知旧行为。
4. 验收：真实提现确认后不输码，≤ 6 分钟内记录变 `EXPIRED`；重发后新码在延长的窗口内可用。
