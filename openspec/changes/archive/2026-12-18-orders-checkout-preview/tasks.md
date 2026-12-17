# Tasks

## 1. 共享只读定价准备与预览接口

- [x] 1.1 在 `OrderService` 抽出共享只读校验/定价准备步骤，使 `checkOut` 与预览共用同一校验顺序和定价引擎 [Req: 只读结算预览与下单结果一致]
- [x] 1.2 新增 `previewCheckout` 服务方法，只读返回选中方案、金额明细与不可用原因，不执行任何写操作 [Req: 只读结算预览与下单结果一致]
- [x] 1.3 新增 `POST /orders/checkout/preview` 路由与 `CheckoutPreviewResponseDto`，复用 `CheckoutDto` 与 `JwtAuthGuard` [Req: 只读结算预览与下单结果一致]
- [x] 1.4 补充服务单测：预览无副作用、预览与结算同输入结果一致、商品/优惠无效返回明确业务错误 [Req: 只读结算预览与下单结果一致]

## 2. 只读 AI 预览工具与提示词接地

- [x] 2.1 在 `promotion-policy.ts` 导出策略摘要生成函数，在 `OrderService` 新增只读用户优惠上下文查询 [Req: 结算预览工具只读且身份来自请求上下文]
- [x] 2.2 在 `order-tools.ts` 新增只读 `previewCheckout` 工具（tags: order/coupon/wallet），有商品走预览、无商品走策略+用户状态，失败返回结构化失败 [Req: 结算预览工具只读且身份来自请求上下文]
- [x] 2.3 更新订单/优惠券/钱包 Agent 提示词：具体组合先查工具并引用结果，无券泛问不主动讲限制，失败降级为「以结算页为准」 [Req: 具体优惠组合回答必须以预览结果为准]
- [x] 2.4 补充工具与提示词单测：有券/无券/无商品/工具失败/缺用户上下文/伪造 userId 分支 [Req: 结算预览工具只读且身份来自请求上下文]

## 3. 集成验证

- [x] 3.1 新增定向 HTTP e2e：预览前后券状态、闪购库存、商品库存、余额、订单数不变，且预览与结算结果一致 [Req: 只读结算预览与下单结果一致]
- [x] 3.2 运行类型检查与相关 jest/e2e，验证全部通过并记录结果 [Req: 只读结算预览与下单结果一致]

## Verification

- Type check: `yarn workspace @lucky/api tsc --noEmit --pretty` — passed.
- Targeted unit tests:
  `yarn workspace @lucky/api jest src/client/orders src/client/ai-customer/graph/tools/order-tools.spec.ts src/client/ai-customer/graph/agents/prompts/promotion-prompt.spec.ts src/client/ai-customer/graph/agents/prompts/prompt-consistency.spec.ts src/client/ai-customer/graph/agents/prompts/action-prompts.spec.ts src/client/ai-customer/graph/agents/prompts/coupon-prompt.spec.ts --runInBand`
  — 8 suites / 116 tests passed.
- Targeted HTTP e2e (after restarting local `lucky-backend-dev`):
  `yarn workspace @lucky/api jest --config ./test/jest-e2e.json --runInBand --forceExit test/orders/checkout-promotion.http.e2e-spec.ts`
  — 1 suite / 11 tests passed (includes preview read-only + preview==checkout consistency + invalid coupon/unavailable treasure).
- OpenSpec validation: `openspec validate orders-checkout-preview --strict` — to run before archive.

## Workflow follow-up

- 实现并验证通过后，使用 `openspec-archive-change` 归档并同步主 specs；更新 `docs/AI-joymini/137-电商规则真源与知识库分层总纲.md` 状态与索引。
