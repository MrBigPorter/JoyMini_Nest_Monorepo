# Design

## Context

`ai_confirm` 事件只发一次，令牌存在 Redis 60 秒；DB 的 `ai_action_requests` 行与聊天消息的 `meta.kind='confirm_card'` 是唯一的持久痕迹，但没有任何读接口把「未完成动作」重新暴露给客户端。确认入口与生命周期服务的现状见 proposal.md。

## Goals / Non-Goals

**Goals:**

- 用只读语义的拉取端点恢复卡片，令牌由服务端重签，客户端不需要持久化令牌。
- 恢复重签复用同一动作行，保持审计链路连续。
- 修复确认入口的终态覆盖，使多令牌并存不破坏审计。

**Non-Goals:**

- 不重放历史 socket 事件、不批量恢复、不在 app resume 时拉取。
- 不回溯渲染历史消息里的 `meta.kind='confirm_card'`。
- 不引入新表或 schema 迁移。

## Decisions

### 1. 拉取式端点，而不是事件重放或历史 meta 渲染

`GET /ai/customer/confirm/pending?conversationId=`，返回 `{ pending: null | {...} }`。

- 事件重放需要服务端保存事件流水并处理多实例投递，成本远高于一次 DB 查询。
- 历史 `meta` 里没有令牌，渲染出来的卡片无法执行；只能当占位提示。
- 端点与现有 confirm 路由同组，复用 `JwtAuthGuard` 与 `@CurrentUserId()`。

### 2. 同一行重签，先 CAS 续期再签令牌

`CONFIRM_CREATED` 恢复时：

1. `updateMany({ id, status: 'CONFIRM_CREATED', expiresAt: { gt: now } }, { expiresAt: now + 60s })`；
2. `count === 1` 才调用 `AiActionConfirmService.generate()`，用行上的 `params` / `summary` / `requestId` 签新令牌。

顺序不可反：先签令牌会让「令牌有效但行已过期」成为可能，确认入口的 CAS（`expiresAt > now`）会拒绝一个看起来还有效的卡片。续期保证「令牌有效 ⇒ DB 截止线未过」不变式。签名复用现有无状态 `generate()`，不新增方法。

### 3. `CONFIRMED` 只读，返回待输码态

`CONFIRMED` 行只在 OTP 动作上出现，验证码绑定 userId 的 pending key，不需要令牌。恢复时校验 `peekPendingExecution(userId)` 存在且 `requestId` 匹配，否则返回空（cron 会在一分钟内收口）。响应带 `otpExpiresAt = row.expiresAt`，客户端直接进入 `awaitingOtp`。

### 4. 单会话多行时 `CONFIRMED` 优先

`expireForConversation('superseded')` 只作废 `CONFIRM_CREATED`，因此同一会话可能同时有一条待输码提现和一张新卡片。OTP 窗口错过不可重来，新卡片还能让 AI 重新发起，所以恢复结果优先返回 `CONFIRMED`，同状态取最新。单条返回而不是列表：当前客户端只有一张卡片的 UI 位。

### 5. 展示字段从持久化 summary 重建

`entry.buildFields(row.summary)` 即可覆盖全部动作：summary 是建卡时由同一目录渲染的展示参数，`maskAccount` / `maskPhone` 对已掩码值幂等。`row.params` 含完整收款账号，**只用于重签令牌，绝不进入响应**。若 summary 缺少可选字段（如未解析出券名），卡片回退显示 id，属于可接受的降级。

### 6. 终态覆盖修复

- `markFailed` 的允许来源去掉 `EXECUTED`：任何迟到失败都不再改写已执行终态。
- `confirmAction` 的 CAS 失败不再盲写 `FAILED`：CAS 谓词已保证失败只可能是「状态已变」或「截止线已过」。前者是并发赢家，不能碰；后者用新增的 `markExpiredIfCreated`（来源限定 `CONFIRM_CREATED`）收口。
- `casFailed` 标记让外层 catch 跳过通用 `markFailed`，避免同一请求二次覆盖。
- 文字确认路径的 `createConfirm` 复用分支同样续期 `expiresAt`，维持同一不变式。

### 7. 客户端触发点与去重

- 聊天页初始化、socket `onConnected` 各触发一次恢复；`Future.microtask` 包住，异常只打日志（恢复是尽力而为）。
- 去重：同一 `requestId` 且当前卡态为 `pending / loading / awaitingOtp / otpSubmitting` 时保留现有卡；当前卡已 `expired / failed / cancelled` 或属于另一 requestId 时才应用恢复结果。避免恢复覆盖用户正在操作的活卡。
- `_onAiEvent` 对带 `conversationId` 的事件做会话过滤：`ai_confirm` / `ai_action_result` 发私有房间，同一用户双开聊天页时不能串卡。
- 恢复出的 `CONFIRMED` 卡没有令牌，取消改为携带 `requestId`（服务端 DTO 已支持）。

## Risks / Trade-offs

- **GET 带写副作用**：恢复会续期 DB 截止线。这是重签的必要条件，文档与 PR 中明示；不在恢复时新建行。
- **多令牌并存**：旧令牌可能再存活 60 秒。确认 CAS + 终态不覆盖保证只执行一次，专项测试覆盖。
- **恢复频率**：每次进会话/重连一次 DB 查询，必要时一次 Redis 写入；不加限流，规模可忽略。
- **降级展示**：summary 缺可选字段时卡片信息略少于原始卡片，不影响执行。
- **数据库/Redis 失败**：端点直接失败（500），不返回假卡片；客户端下次进入再试。

## Migration Plan

1. 先发布 API：新增端点与终态修复均为向后兼容的行为修正，旧客户端不受影响。
2. 再发布 Flutter：旧版本不调用新端点，新版本在无未完成动作时得到空结果。
3. 回滚：客户端回滚即失去恢复能力；服务端回滚后新客户端收到 404，恢复逻辑按无结果处理（需确认现有错误处理不会打断聊天页）。

## Open Questions

无。
