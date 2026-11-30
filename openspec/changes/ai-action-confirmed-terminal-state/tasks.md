# Tasks

## 1. 扫描与截止线

- [x] 1.1 [Req: 已确认动作必须在截止时间后落终态] 在 `ai-action.constants.ts` 新增 `EXECUTION_LEASE_SEC = 60`，并把 `expireDue()` 拆成 `sweepExpired(status, error)` 两次扫描（`CONFIRM_CREATED` 与 `CONFIRMED`）；验证：`ai-action-lifecycle.service.spec.ts` 断言两次 `updateMany` 的状态、截止条件与不同 error，测试通过
- [x] 1.2 [Req: 已确认动作必须在截止时间后落终态] 在生命周期服务新增 `markExpiredIfConfirmed(id, error)`，来源限定 `['CONFIRMED']`；验证：单测断言 where 的 `status.in` 只有 `CONFIRMED`，且不触碰其他状态
- [x] 1.3 [Req: 已确认动作必须在截止时间后落终态] `confirmAction` 的 `CONFIRM_CREATED → CONFIRMED` CAS 为所有动作写 `expiresAt`：非 OTP 写执行租约，OTP 写 `OTP_TTL + 30`；验证：`ai-customer.confirm.spec.ts` 的非 OTP 用例断言 `expiresAt` 为 Date 且不早于 `now + 60s`
- [x] 1.4 [Req: 已确认动作必须在截止时间后落终态] `confirmWithdrawOtp` 的 CAS 失败改走 `markExpiredIfConfirmed`，业务执行失败仍走 `markFailed`；验证：单测覆盖 CAS=0 与执行抛错两条路径，分别断言调用的终态方法
- [x] 1.5 [Req: 已确认动作必须在截止时间后落终态] 补充扫描的边界测试：未到期不迁移、已 `EXECUTED/CANCELLED/TRANSFERRED` 不被覆盖；验证：生命周期单测全部通过

## 2. 重发验证码续期

- [x] 2.1 [Req: 重发验证码必须同步续期] 导出 `PENDING_TTL_SEC` 并新增 `refreshPendingExecution(userId, ttlSec)`，用 `EXPIRE` 实现；验证：`ai-action-confirm.service.spec.ts` 断言调用 `expire('ai:confirm:pending:<uid>', ttl)` 并透传 false
- [x] 2.2 [Req: 重发验证码必须同步续期] 重写 `resendWithdrawOtp` 为「预检 → 发码 → DB CAS 续期 → Redis EXPIRE」，动作已终态时清任务并 400；验证：单测覆盖成功顺序、CAS=0、预检失败、发码失败四条路径

## 3. 读取侧一致性

- [x] 3.1 [Req: 读取侧必须与截止时间一致] `action-context` 的 `expired` 覆盖 `CONFIRM_CREATED | CONFIRMED`；验证：`action-context.spec.ts` 断言过期 `CONFIRMED` 为 true、未过期同状态为 false
- [x] 3.2 [Req: 读取侧必须与截止时间一致] 文字「确认」与聊天 6 位数字入口对过期 `CONFIRMED` 直接回复过期，不进入验码；验证：`ai-customer.confirm.spec.ts` 断言回复含过期提示且 `confirmWithdrawOtp` 未被调用

## 4. 集成验证与收尾

- [x] 4.1 [Req: 已确认动作必须在截止时间后落终态] 运行 `yarn workspace @lucky/api test ai-action-lifecycle ai-action-confirm ai-customer.confirm action-context` 与 `yarn workspace @lucky/api tsc --noEmit --pretty`，两者均通过
- [x] 4.2 [Req: 已确认动作必须在截止时间后落终态] 本地栈可用时，插入一条过期 `CONFIRMED` 测试记录并等待一个 cron 周期，验证状态变为 `EXPIRED` 且无业务副作用；栈未启动则记录未执行，不伪造结果
  - 记录（2026-12-01）：本地 Monorepo 栈未启动（仅 `blog-db` 与 `lesson12-*` 在运行，`:3000/health` 不可达），本项未执行。扫描谓词与读取侧已由单测覆盖；上线后按计划做真实观测。
- [x] 4.3 [Req: 读取侧必须与截止时间一致] 更新 `handoff/action-card-regression.md` 的 Observation 5 与 OTP/pending 过期矩阵行，并更新 `docs/current-task.md` 待办 ②；验证：文档中的旧结论不再写着「停在 CONFIRMED」
- [x] 4.4 [Req: 重发验证码必须同步续期] PR 说明中记录评测口径漂移、首次扫描批量收口、部署瞬间在途行三个已知风险；验证：PR 描述包含这三项（PR #80）

## Workflow follow-up

- 评审与验证通过后归档本 change，并确认主 spec 已同步三条 Requirement。
