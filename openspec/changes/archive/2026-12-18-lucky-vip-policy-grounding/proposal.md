## Why

抽奖与 VIP 知识库文档描述了大量代码未实现的产品承诺：

- `lucky-draw-rules.en.md` 写的是「购买抽奖票、KYC Level 1、18 岁、一人一号、GCash/PayMaya、24–72 小时售票、1 小时内开奖、短信通知、48 小时领奖、未领重抽、未中奖退款、税费、员工与机器人禁入、每人最多 100 张票」的售票抽奖；实际系统是下单后免费发放福利抽奖券（管理员配置活动与奖品：优惠券、金币、现金、谢谢参与），用户用券抽奖；另有拼团成功后按购买份数加权选 1 名中奖者的拼团开奖。两者都不是售票抽奖，也没有上述资格、退款、领奖或固定时间规则。
- `vip-benefits.en.md` 写出 Bronze/Silver/Gold/Platinum/Diamond 五档会员、等级门槛、6–12 个月有效期、折扣/免运费/生日券/优先客服/提前抢购/返现/免费退货运费/专属客户经理/专属活动等完整权益体系；实际代码只有 `User.vipLevel` 数值字段（默认 0）在个人资料与管理端展示，没有任何等级计算、升降级、有效期或权益实现。
- `lucky-prompt.ts` 示例仍写 `listTickets(userId=...)` / `draw(userId=...)`，但工具身份由系统上下文自动注入，不接受 `userId` 参数；提示词也没有约束不得编造抽奖票获取方式、奖品池、开奖时间或 VIP 权益。

## What Changes

- 重写 `lucky-draw/lucky-draw-rules.en.md`：
  - 区分「下单后福利抽奖券」与「拼团成功开奖」两种真实机制。
  - 写明抽奖券免费随符合条件的订单发放（单买订单 1 张；拼团成功后每个有订单的真人成员各 1 张；同一订单对同一活动最多 1 张；活动需启用且在时间窗口内并匹配商品或全平台）；不存在购买抽奖票或票款退款。
  - 写明抽奖行为：每张票只能使用一次、归属校验与并发原子扣减；奖品类型为优惠券/金币/现金/谢谢参与；奖品与概率/库存由活动配置决定，库存不足或发放失败可能回落到谢谢参与并在结果快照记录；不存在 KYC 等级/年龄/一人一号/支付渠道/税费/领奖时限/短信通知/未中奖退款/固定开奖时间等承诺。
  - 写明拼团开奖：拼团成功后从有订单的真人成员中按购买份数加权随机选 1 名中奖者，中奖订单变为 Ready to Ship，其余真人订单变为 Completed；每团只开奖一次；拼团失败或过期自动取消并退款（与订单售后文档一致）。
  - 删除售票抽奖、KYC Level、固定时间、固定渠道、固定金额、领奖/退款/税费/禁入等未实现承诺，补 `owner` / `effectiveDate` / `truthType` 元数据。
- 重写 `user/vip-benefits.en.md`：
  - 真实说明 `vipLevel` 只是个人资料中存储的等级字段（0 普通、1–3 为 VIP1–VIP3 展示标签，由系统/管理端数据决定），当前没有已实现的等级门槛、升降级、有效期、折扣、返现、免运费、生日券、优先客服、提前抢购、专属活动或专属客户经理等权益规则。
  - 删除五档会员表、权益矩阵、升级/续期/降级规则、Account → My VIP 进度说明与专属活动表，补治理元数据。
- 修正 `lucky-prompt.ts` 与 `user-prompt.ts`：
  - 移除 `userId` 传参示例，说明身份由系统注入；补充只能基于工具返回的票/结果与知识库回答，不得编造票数、奖品池、开奖时间、VIP 等级权益或门槛。
- 新增 `lucky-draw/rules` 与 `user/vip-benefits` 行为契约、一致性测试与提示词测试，锁住真实语义、治理元数据与禁用旧承诺。

## Capabilities

### New Capabilities

- `lucky-draw/rules`: 福利抽奖券发放与抽奖、拼团成功开奖、奖品下发与回落语义，以及知识库与 AI 不得承诺未实现售票抽奖规则。
- `user/vip-benefits`: 用户 VIP 等级字段的真实含义与对外口径，明确当前无已实现会员权益/等级规则，防止 AI 编造权益。

### Modified Capabilities

- 无。

## Impact

- KB：`lucky-draw/lucky-draw-rules.en.md`、`user/vip-benefits.en.md`。
- AI 提示词：`apps/api/src/client/ai-customer/graph/agents/prompts/lucky-prompt.ts`、`user-prompt.ts`。
- 测试：`knowledge-policy-consistency.spec.ts`、新增或扩展 `lucky-prompt.spec.ts` / `user-prompt.spec.ts`。
- 不修改抽奖服务、拼团开奖逻辑、管理端活动配置、用户表结构或 VIP 字段；不实现 VIP 权益或售票抽奖；不修改判官、metric spec、评测数据集；不部署生产。
