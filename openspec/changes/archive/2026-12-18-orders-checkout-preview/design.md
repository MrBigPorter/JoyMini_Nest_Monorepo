# Design

## Context

`OrderService.checkOut` 在一个 Prisma 事务内完成「读取商品/配额/优惠候选 → 调 `calculateCheckoutPricing` → 写库」三步。P2 需要新增只读预览且保证与结算一致，同时给 AI Agent 提供可调用的只读工具。

约束：

- 不复制定价规则，预览与结算必须走同一份校验与引擎；
- 预览绝不能产生写操作；
- 不改变 `POST /orders/checkout` 既有入参与成功响应字段；
- 不新增数据库表或迁移；
- AI 工具不新增写动作，不触发确认卡；用户身份只能来自请求上下文。

## Goals / Non-Goals

**Goals:**

- 抽出可复用的只读校验/定价准备步骤，供 `checkOut` 与 `previewCheckout` 共用。
- 提供只读 `POST /orders/checkout/preview`，响应结构与结算的 `promotion` 明细一致。
- 提供只读 `previewCheckout` 工具（订单/优惠券/钱包 Agent 可用），支持具体商品预览与无商品时的策略+用户状态查询。
- 更新三个 Agent 提示约束，使具体优惠组合回答必须引用工具结果并在失败时降级。

**Non-Goals:**

- 不修改优惠策略与定价引擎本身。
- 不做订单创建、支付、退款、拼团逻辑改造。
- 不改知识库文档与评测数据集（后续 change）。
- 不做后台优惠规则配置。

## Decisions

### 1. 抽出共享只读准备步骤

在 `OrderService` 中新增私有方法 `loadCheckoutPricing(tx, userId, dto)`，迁移 `checkOut` 中「参数校验之外的读阶段」：

- 读取并校验 treasure（存在、ACTIVE、数量上限、库存、用户已购配额、单独购买价）；
- 读取汇率、用户优惠券、闪购商品/场次、钱包金币；
- 调用 `calculateCheckoutPricing`，失败时抛与现有结算一致的 `BadRequestException`；
- 返回 `{ isSoloBuy, rate, pricing }`。

`checkOut` 的事务内调用该方法后直接进入写阶段；`previewCheckout` 在只读查询中复用同一方法并映射结果。这样校验顺序、错误文案与引擎输入完全一致。

预览实现使用 `prisma.$transaction` 只读快照或在同一 client 上顺序查询；不执行任何 `create/update/delete/$executeRaw`。

### 2. 预览接口与 DTO

- 路由：`POST /api/v1/client/orders/checkout/preview`，`JwtAuthGuard`，`HttpCode(200)`，请求体复用 `CheckoutDto`。
- 响应 `CheckoutPreviewResponseDto` 与 `CheckoutPromotionDto` 字段一致：`selected`、`originalAmount`、`couponAmount`、`coinAmount`、`finalAmount`、`unappliedReasons`，金额用既有 `DecimalToString` 转换。
- 不返回订单号、支付结果或任何资源消耗标记；方法名与返回体只描述试算结果。

可选方案：预览直接返回完整 `CheckoutResponseDto`。舍弃原因：会暗示存在订单与支付副作用，且与只读契约冲突。

### 3. 只读 AI 工具 `previewCheckout`

在 `order-tools.ts` 新增工具，注册 tags `['order', 'coupon', 'wallet']`，使其在三个相关 Agent 可用；不声明 `capability`（注册表默认 `read`）。userId 继续用 `requireToolUserId` 从请求上下文读取，schema 不暴露 userId。

输入：

- `treasureId?`、`entries?`（默认 1）、`couponId?`、`flashSaleProductId?`、`paymentMethod?`（1=现金，2=金币，默认 1）、`isGroup?`（默认 true）。

行为：

- 有 `treasureId`：调用 `orderService.previewCheckout(userId, dto)`，返回 `toolSuccess({ mode: 'preview', ...result })`。
- 无 `treasureId`：调用 `orderService.getPromotionContext(userId)`，读取未使用优惠券数量与金币余额，并返回 `promotion-policy.ts` 导出的 `describePromotionPolicy()` 摘要（与引擎同一真源），返回 `toolSuccess({ mode: 'policy', policy, userState })`。
- 服务异常：`toolFailure('Failed to preview checkout: ...')`，不抛出。
- 缺用户上下文：`toolFailure(MISSING_USER_CONTEXT)`，不调用任何服务。

`OrderService` 接口 `IOrderService` 增加 `previewCheckout` 与 `getPromotionContext`；服务层 `getPromotionContext` 只做 `userCoupon.count(status=0 且未过期)` 与 `userWallet.findUnique(coinBalance)` 只读查询，无写操作。

### 4. 提示词约束

在 `order-prompt.ts`、`coupon-prompt.ts`、`wallet-prompt.ts` 的规则区新增（不写旧确认流程口径）：

- 具体商品/组合/金额问题先调用 `previewCheckout`，回答引用工具的选中方案、金额与原因；
- 无具体商品时调用不带 `treasureId` 的 `previewCheckout` 获取策略与用户状态；
- 工具失败/超时只说「以结算页为准」，不承诺；
- 用户无券无币的泛化问题不主动罗列限制。

提示词只增加行为约束，不复制策略数值；规则来源仍是工具返回与 `PROMOTION_POLICY`。

### 5. 测试分层

- `OrderService` 单测：预览前后写方法未被调用；预览与结算同输入结果一致；无效券/下架商品返回明确错误且无写操作。
- `order-tools` 单测：有券预览、无券/无商品策略模式、工具异常、缺失用户上下文、模型伪造 userId 被忽略。
- 预览 DTO 与控制器/路由类型检查。
- 定向 HTTP e2e：真实本地 API + PostgreSQL 断言预览前后券状态、闪购库存、商品库存、钱包余额、订单数不变，且预览结果与随后结算一致。
- 提示词单测断言新增约束存在且不含 legacy 冲突措辞。

## Risks / Trade-offs

- [预览与结算之间状态变化导致试算过期] → 预览只承诺调用瞬间结果；结算仍重新校验并以结算结果为准。
- [无商品模式被误当成金额承诺] → 工具返回 `mode: 'policy'` 且不含金额；提示词要求只解释规则与用户状态，具体金额需商品。
- [工具加到三个 Agent 可能扩大攻击面] → 仅只读、身份来自上下文、不暴露 userId 参数；注册表审计确认非写工具。
- [提示词被 DB 版本覆盖] → DB 合并只覆盖显式字段；新规则在 TS 默认的 `domainRules`/`hardRules` 中，部署后如存在旧 DB override 需按既有流程更新，不在本次改 DB。

## Migration Plan

- 无数据库迁移与配置变更；回滚仅需回退代码。
- 新接口与工具为增量能力，不改变既有结算请求与响应语义。

## Open Questions

（无）
