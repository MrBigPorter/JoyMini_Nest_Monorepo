# Design

## Context

抽奖与 VIP 代码实际能力：

1. **福利抽奖券（LuckyDraw）**
   - `LuckyDrawService.issueTicketForOrder` 在单独购买（`isGroup === false`）下单事务完成后 fire-and-forget 发放 1 张票；`issueTicketsForGroup` 在拼团成功结算任务中为每个有 `orderId` 的真人成员（`memberType = 0`）发放 1 张票。
   - 活动匹配 `findActiveActivity(treasureId)`：`status = 1`、`startAt` 为空或 `<= now`、`endAt` 为空或 `>= now`、`treasureId` 为空或等于订单商品。
   - `LuckyDrawTicket` 唯一约束 `[orderId, activityId]`，一订单对一活动最多 1 张票；字段含 `used`、`usedAt`、`expireAt`、`createdAt` 与活动标题/结束时间、关联订单、结果。
   - `draw(userId, ticketId)` 在事务内以条件 `UPDATE ... SET used=true WHERE id=? AND user_id=? AND used=false` 原子消费票；未命中时区分未找到与已使用冲突。读取活动有库存奖品（`stock = -1` 不限或 `> 0`），按 `sortOrder`、`probability`（0–100 的小数）与密码学随机数加权抽取；限库存奖品以条件 SQL 扣减，失败回落 `prizeType = 4`（谢谢参与）或保留原选中奖品。
   - 奖品下发：1 优惠券调用 `issueCouponInTx`（校验券状态与库存、生成 `UserCoupon`），2 金币调用 `wallet.creditCoin`，3 现金调用 `wallet.creditCash`，4 无操作；下发抛错时回落谢谢参与并写 `fallbackReason`。结果写入 `LuckyDrawResult`（含奖品快照）。
   - 客户端接口：`GET /lucky-draw/order/:orderId/ticket`、`GET /lucky-draw/my-tickets`、`POST /lucky-draw/tickets/:ticketId/draw`、`GET /lucky-draw/my-results`；AI 工具：`listTickets`、`listResults`、`draw`、`getTicketByOrder`。
   - 没有售票接口、票价、未中奖退款、KYC/年龄/一人一号/支付渠道/税费/员工或机器人限制、24–72 小时售票、1 小时开奖、SMS 通知、48 小时领奖、未领重抽、最多 100 张票等逻辑；`enable_lucky_draw` 仅配置白名单元数据未被业务读取；`expireAt` 字段存在但无赋值与校验逻辑，`draw` 也不校验活动结束时间。
2. **拼团开奖（Lottery）**
   - `GroupProcessor.handleOrderActivation` 在拼团成功结算任务 `activate_orders` 中调用 `LotteryService.drawWinner(groupId, tx)`。
   - `drawWinner` 取全体真人成员（`memberType = 0`）且有 `orderId` 的记录，按订单 `buyQuantity` 复制签数加权，使用 `crypto.randomInt` 选 1 名中奖者；写入 `LotteryResult`（`uk_lottery_group` 每团唯一），更新团 `drawnAt` 与 `luckyWinnersCount = 1`；中奖订单置 `WAIT_DELIVERY (Ready to Ship)`，其余真人订单置 `COMPLETED (Completed)`。
   - 拼团失败/过期由 `processGroupFailure` 取消订单并退款（P4b 已接地）。
3. **VIP**
   - 全库仅 `User.vipLevel` 存储并在 `auth.service` / 管理端用户列表返回；DTO 枚举展示 0 Normal、1 VIP1、2 VIP2、3 VIP3。无等级计算、升降级、有效期、折扣、返现、运费、客服、活动或进度接口。
4. **提示词现状**
   - `lucky-prompt.ts` 示例与领域说明仍写 `listTickets(userId=...)` / `draw(userId=...)`，与实际工具契约（userId 从 AsyncLocalStorage 注入、不暴露参数）不一致；缺少票来源、无售票/无退款、奖品池与开奖时间不得编造等约束。
   - `user-prompt.ts` 将 `vipLevel` 描述为 “VIP membership level”，没有禁止编造权益。

## Goals / Non-Goals

**Goals:**

- 重写 `lucky-draw/lucky-draw-rules.en.md` 与 `user/vip-benefits.en.md`，仅保留真实可执行或可展示语义，删除售票抽奖、固定时效/资格/退款/领奖与 VIP 权益表等未实现承诺，并补治理元数据。
- 修正 `lucky-prompt.ts` 与 `user-prompt.ts` 的身份注入示例与防编造约束。
- 新增 `lucky-draw/rules`、`user/vip-benefits` 行为契约与一致性/提示词测试。

**Non-Goals:**

- 不实现售票抽奖、票价、未中奖退款、领奖/通知、VIP 等级体系或权益。
- 不修改抽奖服务、拼团开奖、管理端活动配置、数据库 schema、用户 `vipLevel` 逻辑。
- 不改判官、metric spec、评测数据集；不部署生产。
- `order/cod-payment.en.md` 与 `user/account-troubleshooting.en.md` 的旧 KYC/未实现承诺不在本次范围，按 doc 137 残余风险另起后续小 change 处理。

## Decisions

### 1. 业务裁定：只改文档与提示词，不实现抽奖/VIP 新规则

抽奖售票、未中奖退款、领奖流程与 VIP 等级权益均涉及产品定义、定时任务、支付/退款与财务补偿，不在规则治理阶段顺手实现。本次以现有代码与字段为准改写文档；未实现项从现行承诺中删除，并明确当前没有可确认的 VIP 权益。

### 2. KB 改写分工

- `lucky-draw/lucky-draw-rules.en.md`（`truthType: policy`）：
  - 明确两种机制：**Post-order lucky draw ticket**（购买后免费获得抽奖票，用票抽奖）与 **Group purchase winner**（拼团成功后按购买份数加权选 1 名中奖者）。
  - 票获取：单独购买订单 1 张；拼团成功后每个有订单的真人成员各 1 张；同一订单同一活动最多 1 张；活动需启用、在时间窗口内、匹配商品或全平台；不售门票，不收票款。
  - 抽奖：每票一次、归属校验、并发安全；奖品类型 1 优惠券 / 2 金币 / 3 现金（钱包余额）/ 4 谢谢参与；奖品与概率库存由活动配置决定；库存不足或发放失败可能回落谢谢参与并在结果快照记录；未配置奖品时抽奖失败。
  - 结果：自动发放到券包/金币/钱包；结果记录可在我的抽奖记录查看。
  - 删除售票、KYC Level、18+、一人一号、支付渠道、24–72h、1h、SMS、48h、未领重抽、未中奖退款、税费、员工/机器人禁入、100 张票等承诺。
  - 拼团开奖：拼团成功结算时选 1 名中奖者，权重=购买份数，中奖订单 Ready to Ship，其余真人订单 Completed；每团仅一次；失败/过期自动取消退款并链接订单售后文档。
  - 不写死活动时间、奖品金额、概率、库存；引导 App/工具查看当前票与结果。
- `user/vip-benefits.en.md`（`truthType: policy`）：
  - `vipLevel` 为账号资料中的数值等级（默认 0，展示 0 Normal、1–3 VIP1–VIP3）；当前没有公开/已实现的等级门槛、升降级、有效期、折扣、返现、免运费、生日券、优先客服、提前抢购、专属活动或客户经理。
  - 任何权益/活动以 App 官方公告或客服为准；不写旧五档表与权益矩阵。

### 3. 提示词修正

- `lucky-prompt.ts`：
  - 修正 `Step 3`：用户身份由系统注入，工具不接收 `userId`；示例移除 `userId` 参数。
  - 补充规则：票来自符合条件订单的免费发放，不售门票、不退款；只能基于工具返回数据展示票、活动标题、过期时间、结果；不编造奖品池、概率、库存或开奖时间；拼团开奖由拼团成功结算触发，不是定时售票抽奖；`draw` 仅在用户明确要求时调用。
- `user-prompt.ts`：
  - `vipLevel` 字段说明改为存储的等级字段，当前无已定义权益；`hardRules` 增加不得编造 VIP 权益/门槛/有效期/折扣。

### 4. 测试策略

- `knowledge-policy-consistency.spec.ts` 追加抽奖/VIP 块：两篇文档治理元数据；抽奖文档含真实机制、奖品类型、票发放与拼团开奖语义、禁用旧售票承诺与固定数值/渠道/时效；VIP 文档含无已实现权益语义、禁用五档等级/权益矩阵/百分比/金额/渠道/服务承诺。
- 新增 `lucky-prompt.spec.ts` 与 `user-prompt.spec.ts`（或合并）断言：无 `userId=` 示例、无售票/退款承诺、身份系统注入、防编造规则、`draw` 仅在明确请求时调用、VIP 不编造权益。
- 运行针对性 jest 与 `yarn workspace @lucky/api tsc --noEmit --pretty`。

## Risks / Trade-offs

- [删除售票抽奖说明可能让用户不知道如何参与] → 文档说明真实参与方式：下单后看票列表，有票即可在 App/对话中抽奖；引导查看 App。
- [产品可能后续上线 VIP 权益或售票抽奖] → 当前以代码为准；上线时同步更新 KB、契约、测试与评测。
- [`expireAt` 字段存在但当前无写入/校验] → 文档不承诺自动过期规则；只说明票字段可能包含过期时间，以 App 显示为准。
- [`order/cod-payment`、`user/account-troubleshooting` 等仍含旧 KYC Level 表述] → 不在本次范围，登记残余风险并在后续小 change（P4c 审计清理）处理。
- [拼团开奖字段 `lotteryMode/lotteryTime` 在商品 DTO 暴露但逻辑按拼团成功结算开奖] → 文档按实际结算行为描述，不承诺定时开奖。
