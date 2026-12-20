# Tasks

## 1. 策略与纯定价引擎

- [x] 1.1 新增 `promotion-policy.ts` 定义单券、闪购/券互斥取优、同额优先闪购、券后可叠金币的策略常量与不可用原因码，验证 `tsc --noEmit` 通过 [Req: 优惠叠加与取优规则]
- [x] 1.2 新增 `checkout-pricing.ts` 纯函数计算优惠与金额，验证单测覆盖单券、闪购更优、券更优、同额、券+金币、减免截断与金额不为负 [Req: 优惠叠加与取优规则]
- [x] 1.3 在纯引擎结果中输出生效方案与未生效原因（含互斥未选中原因），验证单测断言原因码与金额明细正确 [Req: 优惠不可用原因可观察]

## 2. 结算链路接入

- [x] 2.1 重构 `order.service.ts` 的 `checkOut`：事务内先只读加载并调用定价引擎，再按生效方案写库；验证服务单测断言未选中的优惠券/闪购不产生写操作 [Req: 结算资源扣减原子性]
- [x] 2.2 保留优惠券与闪购库存的原子条件更新与事务回滚：验证并发/重复提交只成功一次、任一写步骤失败后券/库存/金币/订单均回滚 [Req: 结算资源扣减原子性]
- [x] 2.3 在进入写操作前校验优惠券与闪购的不可用条件并返回明确错误：验证单测覆盖已用/过期/未达门槛/闪购不可用场景且无资源扣减 [Req: 优惠不可用原因可观察]
- [x] 2.4 扩展 `CheckoutResponseDto` 与结算返回，追加可选 `promotion` 明细（生效方案、金额、未生效原因）且保持既有字段兼容；验证类型检查与响应结构单测通过 [Req: 优惠不可用原因可观察]

## 3. 集成验证

- [x] 3.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与结算相关 jest 测试，验证全部通过 [Req: 优惠叠加与取优规则]
- [x] 3.2 审查结算成功路径的既有字段（orderId/orderNo/groupId/lotteryTickets 等）保持不变，并记录验证结果 [Req: 结算资源扣减原子性]

## Verification

- 2026-12-18 `yarn workspace @lucky/api tsc --noEmit --pretty`：通过
- 2026-12-18 `yarn workspace @lucky/api jest src/client/orders --runInBand`：3 suites / 43 tests 通过
  - `checkout-pricing.spec.ts`：21 tests（单券、折扣封顶、闪购更优、券更优、同额、券+金币、截断/非负、不可用原因）
  - `order.service.spec.ts`：20 tests（仅扣生效资源、未选不写、写入前校验、原子条件更新、回滚、重复提交）
  - `dto/checkout-response.dto.spec.ts`：2 tests（既有字段兼容、`promotion` 序列化、字段可省略）
- 既有成功响应字段 `orderId` / `orderNo` / `treasureId` / `lotteryTickets` / `activityCoin` / `groupId` / `isGroupOwner` / `alreadyInGroup` 保持不变，仅追加可选 `promotion`
- 2026-12-18 `yarn workspace @lucky/api jest --config ./test/jest-e2e.json --runInBand --forceExit test/orders/checkout-promotion.http.e2e-spec.ts`：1 suite / 9 tests 通过（真实本地 API + PostgreSQL 副作用断言）
  - 覆盖：单券、闪购优于券且保留券、券优于闪购且不扣闪购库存、同额优先闪购、券+金币、券减免截断到 0、无效券/无效闪购拒绝且无资源扣减、并发重复提交只成功一次

## Workflow follow-up

- 实现并验证通过后，使用 `openspec-archive-change` 归档并同步主 specs。
