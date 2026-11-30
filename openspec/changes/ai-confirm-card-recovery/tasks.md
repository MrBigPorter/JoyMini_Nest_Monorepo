# Tasks

## 1. 服务端恢复端点

- [x] 1.1 [Req: 确认卡片必须可从服务端恢复] 新增 `PendingConfirmQueryDto`（`conversationId` 必填字符串）并在 `AiCustomerController` 注册 `GET confirm/pending`，走 `JwtAuthGuard` 与 `@CurrentUserId()`；验证：controller 单测或 e2e 断言未认证返回 401、缺参数返回 400
- [x] 1.2 [Req: 确认卡片必须可从服务端恢复] 实现 `getPendingConfirm(userId, conversationId)` 的 `CONFIRM_CREATED` 分支：先 CAS 续期 `expiresAt`，`count === 1` 才用行上的 `params` / `summary` / `requestId` 调用 `generate()` 重签；响应不含 `params`，`fields` 由 `buildFields(summary)` 重建；验证：`ai-customer.confirm.spec.ts` 断言调用顺序、新令牌、续期值、响应字段，且 CAS=0 时返回空
- [x] 1.3 [Req: 确认卡片必须可从服务端恢复] 实现 `CONFIRMED` 分支与选择顺序：`CONFIRMED` 优先于更新的 `CONFIRM_CREATED`；仅 `needsOtp` 动作可恢复，`peekPendingExecution` 必须存在且 `requestId` 匹配，否则返回空；响应带 `otpExpiresAt` 且无令牌；验证：单测覆盖匹配、缺失、requestId 不匹配、优先级四条路径
- [x] 1.4 [Req: 确认卡片必须可从服务端恢复] 补 HTTP 层 e2e：无未完成动作返回 `{pending:null}`、`CONFIRM_CREATED` 行返回 200 且响应不含 `params`、越权/跨会话不返回动作；验证：`apps/api/test/ai-customer/confirm.e2e-spec.ts` 通过

## 2. 终态覆盖修复

- [x] 2.1 [Req: 确认操作必须防重复提交] `markFailed` 的允许来源移除 `EXECUTED`，新增 `markExpiredIfCreated(id, error)`（来源仅 `CONFIRM_CREATED`）；验证：`ai-action-lifecycle.service.spec.ts` 断言两者 `where.status.in` 的精确列表
- [x] 2.2 [Req: 确认操作必须防重复提交] `confirmAction` CAS 失败改走 `markExpiredIfCreated`，并用 `casFailed` 标记让外层 catch 跳过通用 `markFailed`；验证：单测断言行已 `EXECUTED/CONFIRMED` 时不调用 `markFailed`，行仍 `CONFIRM_CREATED` 且过期时调用 `markExpiredIfCreated`
- [x] 2.3 [Req: 确认操作必须防重复提交] `createConfirm` 的「同 messageId 复用」分支同步续期并返回新的 `expiresAt`；验证：生命周期单测断言复用分支执行续期且返回新截止时间
- [x] 2.4 [Req: 确认操作必须防重复提交] 补多令牌并存用例：同一 requestId 先后用两份令牌确认，只执行一次且第二次不改写终态；验证：`ai-customer.confirm.spec.ts` 通过

## 3. 客户端恢复

- [x] 3.1 [Req: 确认卡片必须可从服务端恢复] Flutter 新增 `recoverPendingAiAction(conversationId)`（GET）、`AiPendingConfirm` 模型与 gateway 方法；验证：`ai_action_model_test.dart` 覆盖 `CONFIRM_CREATED`/`CONFIRMED`/空结果的解析
- [x] 3.2 [Req: 确认卡片必须可从服务端恢复] `ChatViewModel.applyRecoveredPending` 实现去重与卡态映射：同 requestId 活卡不覆盖；`CONFIRMED` 直接进入 `awaitingOtp` 并设置验证码倒计时；验证：`chat_view_model_confirm_test.dart` 覆盖去重、过期卡替换、待输码三组用例
- [x] 3.3 [Req: 确认卡片必须可从服务端恢复] `ChatEventHandler` 在初始化与 `onConnected` 触发恢复拉取（异常只记日志），并对带 `conversationId` 的 AI 事件做会话过滤；验证：`chat_event_handler_test.dart` 断言 init 与重连各触发一次恢复、异会话事件被丢弃
- [x] 3.4 [Req: 确认卡片必须可从服务端恢复] 取消待输码卡时携带 `requestId`（gateway/API 透传服务端已有字段）；验证：gateway 单测或 view model 取消用例断言提交了 requestId

## 4. 集成验证与收尾

- [x] 4.1 [Req: 确认操作必须防重复提交] 运行 `yarn workspace @lucky/api test ai-customer.confirm ai-action-lifecycle ai-action-confirm` 与 `yarn workspace @lucky/api tsc --noEmit --pretty`，两者通过
- [x] 4.2 [Req: 确认卡片必须可从服务端恢复] 运行 `dart analyze` 与相关 `flutter test` 文件，全部通过
- [x] 4.3 [Req: 确认卡片必须可从服务端恢复] 运行 `openspec validate ai-confirm-card-recovery --strict`，通过
- [x] 4.4 [Req: 确认卡片必须可从服务端恢复] 更新 `handoff/action-card-regression.md` Observation 2 为已修复，并更新 `docs/current-task.md` 待办 ④；验证：文档不再写着「无补偿拉取」
- [x] 4.5 [Req: 确认操作必须防重复提交] PR 说明记录「GET 带续期副作用」与「多令牌并存容忍」两项已知行为；验证：PR 描述包含两项

## Workflow follow-up

- 评审与验证通过后归档本 change，并确认主 spec 已同步新增与修改的 Requirement。
