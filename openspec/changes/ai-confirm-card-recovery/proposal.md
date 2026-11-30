# Proposal

## Why

确认卡片与一次性令牌只在 `ai_confirm` 事件中下发一次，且只发往用户私有房间。用户不在聊天页、socket 事件在途丢失或客户端 view model 尚未就绪时，令牌 60 秒后消失，聊天记录里只留下「请确认：…」的文字，用户**没有任何办法把卡片找回来**，只能重新发起操作。8.4 回归中真机上 3 张卡未出现，而服务端卡片行、令牌与持久化消息均已生成（`handoff/action-card-regression.md` Observation 2）。

同一处还有终态覆盖隐患：确认入口在 CAS 失败时无条件写 `FAILED`，而失败迁移允许从 `EXECUTED` 转入。一旦同一动作出现两份有效令牌（本变更的恢复重签会真实产生），迟到的确认请求就可能把已执行的行改写成失败，审计结果不可信。

## What Changes

- 新增拉取式恢复端点：客户端进入会话或 socket 重连时可拉取本会话未完成动作，服务端据此重签令牌或返回待输码态。
- `CONFIRM_CREATED` 恢复采用**同一 DB 行重签**：复用 requestId 与执行参数，只签发新 Redis 令牌，并同步续期 DB 截止线；不新建动作行。
- `CONFIRMED`（已确认、等待短信验证码）恢复返回待输码态，不签发新令牌；客户端直接展示验证码输入。
- 修复终态覆盖：重复/迟到确认请求不再把 `EXECUTED`、`EXPIRED`、`CANCELLED`、`TRANSFERRED` 等终态改写成失败。
- 客户端在进入聊天页与 socket 重连时触发恢复拉取，并对 AI 事件按会话过滤，避免双开会话时串卡。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `ai-customer/action-confirmation`: ADDED「确认卡片必须可从服务端恢复」；MODIFIED「确认操作必须防重复提交」——补充多令牌并存只执行一次、迟到请求不得覆盖终态、重签时 DB 截止线与令牌 TTL 同步续期。

## Impact

- 后端：`apps/api/src/client/ai-customer/`（controller、service、lifecycle），无 schema 迁移。
- 客户端：Flutter 聊天页事件处理、确认卡 view model、AI 动作网关与 API 层。
- 契约：`openspec/specs/ai-customer/action-confirmation/spec.md` 新增与修改 Requirement。
- 外部依赖：PostgreSQL（动作行读写）、Redis（令牌与待执行任务）；DB 或 Redis 不可用时恢复端点必须失败，不得下发不可执行的卡片。
