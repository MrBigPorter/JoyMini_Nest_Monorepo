# Design

## Context

当前结算集中在 `apps/api/src/client/orders/order.service.ts` 的 `checkOut`，在一个 Prisma 事务内完成闪购库存扣减、优惠券校验与核销、金币扣减、现金扣款、商品库存扣减、订单创建与拼团。规则与写操作交织，导致：

- 闪购库存先扣减，再校验/比较优惠券，无法在“券更优”时避免错误扣减闪购库存；
- 优惠券先核销，无法在“互斥未选中”时保持未使用；
- 当前实现将闪购价与优惠券顺序叠加，与目标策略“闪购与券互斥、自动取优”不一致。

约束：不新增数据库迁移；不改变支付渠道、拼团、抽奖券发放、退款流程；`POST orders/checkout` 入参与既有成功响应字段保持兼容，仅追加可选字段。

## Goals / Non-Goals

**Goals:**

- 把优惠组合决策收敛为单一规则定义，并用纯计算函数表达，便于单测和后续只读预览复用。
- `checkOut` 先完成所有读取与计算，再按决策结果写库，同一事务内资源扣减与订单创建。
- 明确返回生效方案、金额明细与未生效原因。

**Non-Goals:**

- 不新增只读预览接口、AI 工具或 KB 文档（后续 change）。
- 不做数据库 schema 变更或后台规则配置 UI。
- 不改支付渠道、退款、拼团规则、抽奖券发放逻辑。
- 不改变优惠券的既有类型与计算规则（满减/折扣/封顶）。

## Decisions

### 1. 纯定价引擎 + 独立策略常量

新增两个文件：

- `apps/api/src/client/orders/promotion-policy.ts`：类型化策略常量与原因码，表达：
  - 单次最多 1 张券；
  - 闪购与券互斥；
  - 选择规则：比较最终应付金额，低者胜；同额优先闪购（保留券）；
  - 券后金币可抵扣剩余应付；
  - 计算顺序：基础价 → 闪购或券 → 金币。
- `apps/api/src/client/orders/checkout-pricing.ts`：纯函数 `calculateCheckoutPricing(input)`，输入为已解析的基础单价、数量、闪购候选（单价/是否可用）、优惠券候选（金额/门槛/有效期/状态）、金币余额、汇率、支付方式；输出 `selected`、`originalAmount`、`couponAmount`、`coinAmount`、`coinUsed`、`finalAmount`、`discountAmount`、`unappliedReasons`、`consumeFlashStock`、`consumeCoupon`。

使用 `Prisma.Decimal` 保持现有精度与舍入行为，不引入浮点计算；所有金额下限截断为 0。

备选方案：把规则直接写在 `order.service.ts` 的 if 分支里。舍弃原因：无法单测、无法被 P2 只读预览复用，且容易再次形成多处口径。

### 2. `checkOut` 读算与写分离

在事务内先只读加载：treasure、用户已购配额、闪购商品/场次、用户优惠券（状态、有效期、门槛、类型、面额）、钱包与汇率。调用纯引擎得到决策，再依次执行写操作：

1. 仅当 `consumeFlashStock` 时原子扣减闪购库存；
2. 仅当 `consumeCoupon` 时条件更新 `userCoupon`（`status: 0 → 1`）并记录 `discountAmount`；
3. 仅当 `paymentMethod === 2` 且 `coinUsed > 0` 时 `debitCoin`；
4. 仅当 `finalAmount > 0` 时 `debitCash`；
5. 扣减商品库存、创建订单、写钱包流水关联、拼团、订单更新。

所有写操作仍在一个 `$transaction` 内；任何一步抛错由 Prisma 回滚。若条件更新影响行数为 0（并发已被使用/扣减），抛业务异常触发回滚。

### 3. 取优比较口径

- 闪购方案应付 = `flashPrice × entries`；
- 券方案应付 = 按现有券规则对 `basePrice × entries` 计算 `couponAmount`（截断不超过原价）后的剩余；
- 比较两者应付金额，取低；同额取闪购（不消耗券）。
- 选定后再按 `paymentMethod` 决定金币抵扣（对选中方案的剩余应付）。金币抵扣不参与闪购/券二选一的比较，保持“金币是支付方式”的语义。

### 4. 不可用原因与响应扩展

- 优惠券或闪购本身无效（已用、过期、未达门槛、未开始/已结束、不匹配、库存不足）仍按既有方式抛出 `BadRequestException` / 业务异常，不进入写操作，保持前端与既有错误语义。
- 两者都有效但互斥未被选中时，不视为错误：结算继续，结果返回 `unappliedReasons`。
- `CheckoutResponseDto` 追加可选 `promotion` 字段（向后兼容），包含：`selected`（`flash_sale` / `coupon` / `none`）、`originalAmount`、`couponAmount`、`coinAmount`、`finalAmount`、`unappliedReasons`（`code` + `message`，如 `COUPON_NOT_SELECTED_FLASH_BETTER`、`FLASH_SALE_NOT_SELECTED_COUPON_BETTER`）。字段用已定义 Decimal 输出格式序列化（按现有 DTO 风格转为可序列化字符串/数字），不影响现有字段。

### 5. 测试分层

- 纯引擎单测：`checkout-pricing.spec.ts` 覆盖单券、闪购更优、券更优、同额、券+金币、减免截断、金额不为负、未选中原因。
- 服务集成单测（mock `$transaction` 或 Prisma client）：验证闪购/券只在实际生效时写库、互斥未选不写、任一写步骤失败抛错并回滚、并发条件更新返回 0 时失败。
- 保留既有 `treasure` 库存/限购/拼团/抽奖券逻辑不变。

## Risks / Trade-offs

- [并发下先读后写存在 TOCTOU] → 写阶段继续使用原子条件更新（`flash_stock >= entries`、`userCoupon.status = 0`），影响行数为 0 即抛错回滚；不依赖读阶段结果保证一致性。
- [取优比较可能改变现有用户成交价] → 属于已确认的 A 口径；上线前用单测覆盖四类组合，并在 `promotion` 明细中可追踪采用方案与原因。
- [响应加字段可能影响弱类型前端] → 仅追加可选字段，不改既有字段名与含义。
- [金币除法精度] → 沿用现有 `Decimal` 计算方式，不新增四舍五入规则，避免金额回归。
- [优惠券与闪购都无效时的报错顺序] → 先校验券再校验闪购，保持现有券错误优先行为；两者均不产生写操作。

## Migration Plan

- 无数据库迁移，无数据回填。
- 发布后无需迁移；如需回滚，回退代码即可，历史订单金额与资源状态不受影响。
- 后续 P2 的只读预览直接复用 `checkout-pricing.ts`，不复制规则。

## Open Questions

（无）
