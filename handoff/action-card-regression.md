# 确认卡回归矩阵（8.4）— 正交覆盖执行记录

- 日期：2026-11-29（本地 2026-11-30 02:xx，DB 时区 18:xx）
- 环境：本地栈（`lucky-backend-dev` + `lucky-db` + `lucky-redis` + `lucky-nginx-dev`），真机 App 指向 `https://dev-api.joyminis.com`
- 账号：A = `cmrj13imm0001p83d0pfom4xm`（真机登录）；B = `cmrghb8jh004npc65qqys406f`（越权对照，容器内签发 JWT）
- 变更：`openspec/changes/ai-action-card-contract` 任务 8.4
- 规矩：文中不记录任何 confirm token / JWT / OTP 明文

## 与字面 7×4 的偏离（已获用户批准）

字面要求 31 格：7 动作 × {成功, 过期, 重放, 越权} + 提现 OTP 3 例。其中 24 格验证的是同一段共享代码：

- **过期** = 60s Redis TTL（`CONFIRM_TOKEN_TTL_SEC`）+ `expireDue` 每分钟扫描（[ai-action-lifecycle.service.ts:190](../../apps/api/src/client/ai-customer/ai-action-lifecycle.service.ts#L190)）
- **重放** = `consume()` 的 Lua `GET+DEL`（[ai-action-confirm.service.ts:36](../../apps/api/src/client/ai-customer/ai-action-confirm.service.ts#L36)）
- **越权** = 同一 Lua 内的 `userId` 比对；错 owner 不删 key
- 卡片 UI 的按钮禁用 / 输入保留由 5.3 / 5.4 widget 测试覆盖，8.3 已跑 `dart analyze` + widget 测试

因此按「代表性动作覆盖共享列」执行，未逐动作重复。**被跳过的格子**：

| 跳过的格子 | 由谁承载 |
|---|---|
| claim_coupon / draw / create_address / update_address 的「过期」 | redeem_code #8 + delete_address、withdraw 的未确认过期行（见下） |
| claim_coupon / draw / create_address / update_address 的「重放」 | redeem_code #2、withdraw #7（OTP 重放） |
| claim_coupon / draw / create_address / update_address 的「越权」 | redeem_code #2、withdraw #7 |
| withdraw 的「过期」（#10） | 未确认的 withdraw 卡 `cmx27995z...` 实际被 cron 扫成 `EXPIRED`（见 #10） |

## 矩阵结果

| # | 动作 | 场景 | 操作 | HTTP | DB 状态 | 副作用 | 结论 | 证据 |
|---|---|---|---|---|---|---|---|---|
| 1 | claim_coupon | 成功 | 真机点确认 | 200 | EXECUTED（18:33:01） | `user_coupons` +1 | PASS | `cmx26fv05002dph45bvaqsy1q` |
| 2 | redeem_code | 越权 | B 的 JWT 打 A 的 token | 400 `Confirm token invalid or expired` | 未变 | Redis key 存活，A 仍可消费 | PASS | 令牌未被烧 |
| 2 | redeem_code | 成功 | A 真机点确认（`WELCOME2026`, issueType=3） | 200 | EXECUTED（18:47:11） | `user_coupons` 0→1 | PASS | `cmx26y162004hph45qkv5hqg2` |
| 2 | redeem_code | 重放 | 同一 token 再打一次 | 400 | EXECUTED 不变 | Redis key 已删；券数仍 1 | PASS | 无第二次执行 |
| 2b | redeem_code | 失败路径 | `AIQFI10`（issueType=2，非兑换码） | 400 `Invalid or expired redeem code` | FAILED（18:46:27） | 无 | 记录 | `cmx26wyc00042ph45bnxy80lv` |
| 3 | draw | 成功 | 真机点确认 | 200 | EXECUTED（18:48:04） | ticket `aiq_fixture_ticket_01` used=true；`lucky_draw_results` +1 | PASS | `cmx26yymp005aph45yc9s799n` |
| 4 | create_address | 成功 | 真机点确认（Metro Manila / Makati / Bel-Air） | 200 | EXECUTED（18:50:03） | `user_addresses` 0→1（geo id 1/1/1，is_default=1） | PASS | `cmx271isj0066ph45ksh4uqhk` |
| 5 | update_address | 成功 + 局部更新 | 真机点确认（只传 contactName/phone） | 200 | EXECUTED（18:50:58） | 联系人/电话更新；省市区/详址/标签保留；**`is_default` 1→0** | **FAIL（见缺陷 D1）** | `cmx272ug3007aph45qsh7oq94` |
| 6 | delete_address | 过期（无人确认） | 生成后未点，60s+ | — | EXPIRED `confirm token expired` | 无 | PASS（expiry 共享代码） | `cmx273qna007zph45n4fztk6u`、`cmx275aag008mph45gjqqz6vo` |
| 6 | delete_address | 成功 | 真机点确认 | 200 | EXECUTED（18:54:53） | `user_addresses` 1→0 | PASS | `cmx2780bl009aph45ujll1joy` |
| 7 | withdraw | 越权 | B 的 JWT 打 A 的提现 token | 400 `Confirm token invalid or expired` | 未变 | 令牌存活 | PASS | 令牌未被烧 |
| 7 | withdraw | 成功（OTP 正确） | 真机确认 → OTP 校验 | 200 | EXECUTED（18:59:08） | `withdraw_orders` 2→3（WTD202611291859…）；fee ₱5.8 / 实到 ₱94.2；余额 800→700，冻结 200→300 | PASS | `cmx27c8t600azph450n2hewwv` |
| 7 | withdraw | OTP 错误 | `000000` | **401** `Invalid code`（code 40100） | CONFIRMED 保持 | pending 保留；订单/余额不变 | PASS（实际码与计划文案不同） | 见「口径偏差」 |
| 7 | withdraw | OTP 重放 | 成功后再次提交 | 400 `No pending withdraw action found` | EXECUTED 不变 | pending key 已删；无第二张单 | PASS | — |
| 8 | redeem_code | 过期 | 生成卡后 61s 用 token 打 confirm | 400 `Confirm token invalid or expired` | EXPIRED（cron 18:43:00 扫掉） | 无券 | PASS | `cmx26qrym003eph45bsduafto` |
| 9 | withdraw W2 | OTP 过期 | A confirm 后不输码；+305s 提交正确码 | 400 `OTP Expired`（code 11002） | CONFIRMED（未到 DB 截止线，正确） | pending 存活；无提现单；余额不变 | PASS | `cmx27e00p00c2ph45mbjhn3z1` |
| 9 | withdraw W2 | pending 过期 | +335s 再提交 | 400 `No pending withdraw action found` | CONFIRMED（修复前观测；修复后一个 cron 周期内转 EXPIRED） | pending 已删；无第二张单；余额不变 | PASS（修复后终态见观察 5） | 同上 |
| 9 | withdraw | 未携带 OTP（聊天入口） | `/confirm/otp` 空 body | 400 `code must be a string`（code 10002） | 未变 | 无 | PASS | — |
| 9 | withdraw | 未携带 OTP（直连 App 入口） | `/wallet/withdraw/apply` 不带 `otpCode` | 被 `WITHDRAW_OTP_ENFORCE=true` 拒绝 | — | 无 | PASS（由单测覆盖） | `client-wallet.service.spec.ts:53-57` |
| 10 | withdraw | 过期 | 生成后未确认 | — | EXPIRED `confirm token expired` | 无提现单 | PASS（expiry 共享代码） | `cmx27995z00a3ph45ltbmv4v6` |

## 缺陷与观察

### D1（真实缺陷）update_address 局部更新会把默认地址标记清零

- 现象：卡片只带 `contactName` / `phone`，确认后 `user_addresses.is_default` 从 1 变成 0。
- 原因：AI 层已按「未提供 = undefined，不更新」构造 DTO（[ai-customer.service.ts:2679](../../apps/api/src/client/ai-customer/ai-customer.service.ts#L2679)），但 [address.service.ts:156](../../apps/api/src/client/address/address.service.ts#L156) 用 `const isDefault = dto.isDefault ? 1 : 0` 兜底后无条件写入 `isDefault`，把 `undefined` 变成 0。
- 影响：用户只想改电话，默认地址被静默取消；后续下单默认地址可能选错。
- 处理：本次仅记录，未改代码；需另开 change 修复（建议 `isDefault: dto.isDefault === undefined ? undefined : dto.isDefault`）。

### 观察 1：确认卡生成需要全新会话

同一 LangGraph 线程里累积的助手消息「Please confirm the details.」会让模型模仿该文案而不调用写工具，`pendingConfirm` 为空、卡片不生成。本次每张卡都新建 SUPPORT 会话（`qacard_*`）驱动，失败率显著下降。这是模型行为层面的提示词/上下文问题，不是确认卡代码路径问题。

> 根因证据：在同一被污染会话上用 `test-chat` 复跑，模型同样输出固定文案且无工具调用；新建会话立即成功。

### 观察 2：真机偶发收不到 `ai_confirm` 事件（客户端推送不可重放）

3 张卡在真机上未出现（delete×2、withdraw×1；服务器侧卡片行、令牌、持久化消息均已生成），第四张（delete）在同一条件下正常收到并点击成功。排查：`dispatchToUser` 发往 `user_<userId>` 私有房间，客户端 `_onAiEvent` 对 `ai_confirm` 无会话过滤；未发现服务端代码路径差异。判断为客户端 socket 事件丢失（事件只发一次、无补偿拉取），属已存在的客户端鲁棒性问题，建议后续在客户端断线重连/进入聊天页时补拉待确认动作。本次未改客户端代码。

- 修复（2026-12-01，change `ai-confirm-card-recovery`）：
  - 新增拉取式恢复端点 `GET /ai/customer/confirm/pending?conversationId=`，按「本会话 + 本用户 + 未过截止线」返回未完成动作；
  - `CONFIRM_CREATED` 在同一 DB 行上先续期 `expiresAt`、再重签令牌（不新建动作行，响应不含执行参数）；`CONFIRMED` 返回待输码态与验证码截止时间，不签发新令牌；`CONFIRMED` 优先于更新的 `CONFIRM_CREATED`；
  - 客户端 `ChatEventHandler` 在进入会话与 socket 重连时各补拉一次（失败只记日志），`ChatViewModel.applyRecoveredPending` 以「活卡不覆盖」去重，`CONFIRMED` 直接进入输码态；取消恢复出的待输码卡时携带 `requestId`；
  - 同时修复终态覆盖隐患：`markFailed` 不再允许从 `EXECUTED` 迁移，确认 CAS 失败只回收仍为 `CONFIRM_CREATED` 的过期行；恢复重签后同一动作存在多份令牌时也只执行一次。
- 结果：丢事件 / 重进会话后卡片可恢复并能正常确认；历史消息里的 `meta.kind='confirm_card'` 卡片仍不回溯重建，用户重新发起即可。

### 观察 3：本地 dev 的固定 OTP 不是字面 `999999`

`OTPService` 取码顺序是 `OTP_FIXED_CODE ?? OTP_DEV_CODE ?? '999999'`（[otp.service.ts:60](../../apps/api/src/client/otp/otp.service.ts#L60)）。本机容器设置了 `OTP_DEV_CODE`，因此实际固定码不是 `999999`；用错码提交会得到 401 `Invalid code`，且计入 5 次尝试上限。测试时按运行时环境变量取码，未在文档中记录码值。

### 观察 4：确认接口返回终态错误后，客户端仍保留可点击的「确认」按钮

- 现象：W2 的卡片已在服务端被消费（token 已被 curl 确认），真机上仍显示该卡；再次点「确认」→ 400 `Confirm token invalid or expired`，错误文案展示后按钮依旧可点，可反复触发同一错误。
- 原因：`confirmAction()` 的 catch 把错误写成 `ConfirmCardStatus.failed`（[chat_view_model.dart:481](../../../JoyMini_Flutter_App/lib/ui/chat/providers/chat_view_model.dart#L481)），而按钮禁用条件只覆盖 `expired / loading / success / cancelled`（[ai_confirm_card.dart:365](../../../JoyMini_Flutter_App/lib/ui/chat/components/bubbles/ai_confirm_card.dart#L365)）。对「令牌已失效/已过期」这类终态错误，本应转入 `expired`。
- 影响：用户会误以为可以重试，反复点击只会收到同样 400；不影响服务端一致性与副作用。
- 处理：本次仅记录，未改客户端代码。

### 观察 5：提现 OTP 未完成时 DB 终态停在 CONFIRMED（已修复）

- 原问题：`/confirm` 成功后行进入 `CONFIRMED`；OTP 过期、pending 过期后行仍为 `CONFIRMED`，不会自动转终态——`expireDue` 只扫 `CONFIRM_CREATED`（[ai-action-lifecycle.service.ts:190](../../apps/api/src/client/ai-customer/ai-action-lifecycle.service.ts#L190)）。审计视角会看到一条永久 CONFIRMED 的提现请求；实际执行有 pending key（330s）+ OTP 双重闸门兜底，不会误执行。
- 修复（2026-12-01，change `ai-action-confirmed-terminal-state`）：
  - `expireDue` 拆成两次扫描，同时收口 `CONFIRM_CREATED` 与 `CONFIRMED`（错误摘要分别为 `confirm token expired` / `confirmed but not completed before expiry`）；
  - 确认时所有动作都写 `expiresAt`：OTP 动作 = OTP_TTL + 30s，非 OTP 动作 = 60s 执行租约，避免 cron 误杀在途执行；
  - 重发验证码按「预检 → 发码 → DB 续期 → Redis EXPIRE」同步三处窗口；
  - 读取侧 `expired` 覆盖 `CONFIRMED`，文字「确认」与聊天 6 位数字对过期行直接回复过期，不再进入验码。
- 结果：过期的 `CONFIRMED` 会在一个 cron 周期内转为 `EXPIRED`；历史积压行由上线后首次扫描自动收口。下方矩阵第 9 组保留修复前的原始观测，备注已补充修复后语义。

### 口径偏差

- 计划里「OTP 错误 → 400 `Invalid OTP code`」实际为 **401 `Invalid code`**（`OtpService.verify` 的既有错误），pending 保留、无副作用，契约行为符合预期，仅状态码/文案与计划不同。
- 计划里「OTP 过期 → 400 `Invalid OTP code`」实际为 **400 `OTP Expired`（code 11002）**，同样无副作用。
- 计划里「过期 → 400 `Confirm token invalid or expired`」与实测一致。
- 「未携带 OTP」的直连 App 入口（`/wallet/withdraw/apply`）在本地 dev 未开 `WITHDRAW_OTP_ENFORCE`（灰度默认关闭，按设计放行旧客户端并计 `withdraw_otp_missing_total`），未为本项改环境变量；拒绝分支由单测覆盖（`client-wallet.service.spec.ts:53-57`）。聊天入口的缺失凭证已实测 400。

## 环境状态备注（测试后）

- A 的 `user_addresses` 已被 #6 清空；`withdraw_orders` 新增 1 张（#7），余额 700 / 冻结 300。
- 测试夹具会话（`qacard_*`）在矩阵结束后统一清理。
