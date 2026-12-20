# Design

## Context

订单/售后代码实际能力：

1. 客户端订单接口只有 `POST /orders/checkout`、`POST /orders/checkout/preview`、`POST /orders/list`、`POST /orders/detail`、`POST /orders/refund/apply`；没有取消、确认收货、评价、物流跟踪或退货物流接口。
2. 订单状态使用 `packages/shared/src/types/order.ts` 的 `ORDER_STATUS`（1 Pending、2 Processing、3 Paid、4 Cancelled、5 Refunded、6 Waiting for Group、7 Ready to Ship、8 Shipped、9 Completed）与 `REFUND_STATUS`（0 No refund、1 Refunding、2 Refunded、3 Refund failed）；不存在 Delivered 状态。
3. `OrderService.applyRefund` 仅校验归属、`payStatus = PAID`、`orderStatus = PAID`、`refundStatus = NO_REFUND`，将 `refundStatus` 置为 `REFUNDING` 并保存原因；不检查时间窗口、商品品类或物流。
4. 管理端 `approveRefundByAdmin` 对余额支付订单退回 `finalAmount` 现金与 `coinUsed` 金币并置订单/退款为已退款；`rejectRefundByAdmin` 将 `refundStatus` 置为 `REFUND_FAILED`、记录拒绝原因，订单保持 Paid。
5. 拼团失败/过期任务 `processGroupFailure` 会取消订单并退款（现金+金币、恢复秒杀库存）；管理端可手动更新订单状态（已退款订单禁止修改）。
6. `order-prompt.ts` 写出的 `total`、`status: delivered`、`items`、`shippingAddress`、`trackingNumber` 与工具返回字段不一致；工具实际返回 `orderNo`、`finalAmount`、`orderStatus`、`payStatus`、`refundStatus`、`treated treasure`、`group` 等语义化字段。
7. 没有任何自动完成定时任务；`Completed` 由管理端或抽奖/拼团等既有流程更新，不能对外承诺「签收 7 天自动完成」。

## Goals / Non-Goals

**Goals:**

- 四篇订单/售后 KB 文档按真实能力改写，删除未实现的自助取消、自动完成、确认收货、评价、退货物流、退货时限/品类排除/补偿券、固定审核/退款时效等承诺。
- 订单提示词字段、状态枚举与售后约束与系统定义对齐，防止 AI 编造物流/取消/退款结果。
- 一致性测试锁住元数据、状态名称、退款条件、禁用旧承诺与提示词字段。

**Non-Goals:**

- 不实现自助取消、自动完成、确认收货、评价、物流查询、退货物流、补偿券或退款窗口逻辑。
- 不修改订单 schema、客户端/管理端接口行为、退款审核逻辑（包括非余额支付路径的现状）或拼团/抽奖状态机。
- 不修改 shipping-policy / cod-payment 文档（登记为残余风险，另起 change 审计）；不修改判官、metric spec、评测数据集；不部署生产。

## Decisions

### 1. 业务裁定：只改文档与提示词，不新增售后流程

P4 对订单/售后域按「实现或改文档」二选一。自助取消、自动完成、退货物流与补偿券涉及订单状态机、履约/物流与财务补偿，需要单独评估并发、定时任务与外部依赖，不在规则治理阶段顺手实现。本次以现有可执行接口与状态定义为准改写文档；未实现项从现行承诺中删除并引导客服。

### 2. KB 改写分工

- `order/order-management.en.md`（`truthType: policy`）：列出系统真实订单状态与退款状态；取消通过联系客服发起，无自助取消接口；无 7 天自动完成、确认收货、评价、固定追踪时效；订单列表/详情以 App/工具返回字段为准（不写物流字段）；售后问题引导客服。
- `order/refund-policy.en.md`（`truthType: policy`）：退款申请条件（本人订单、已支付、订单状态 Paid、无进行中/已完成退款）；提交后状态 Refunding；审核通过状态 Refunded、余额支付路径退回现金与金币并记录在钱包交易；拒绝状态 Refund failed 并显示原因、订单保持 Paid；无退货窗口、品类排除、延迟补偿券、固定审核/退款时效、退货面单、支付方式退款表。
- `order/return-shipping-faq.en.md`（`truthType: faq`）：明确当前没有自助退货物流/退货面单/取件/换货流程；收到错发/损坏/不想要商品时联系客服，按订单状态与客服指引处理；不承诺运费承担、金额区间、时效或退换流程。
- `order/order-troubleshooting.en.md`（`truthType: faq`）：支付失败、无法取消、订单状态/物流不更新、金额疑问、商品损坏、重复扣款按真实可核实路径描述；删除 GCash/PayMaya、固定 5 分钟/24 小时/48 小时/5 天/3–5 工作日、Request Return 流程等未实现承诺。

所有文档 frontmatter 增加 `owner: ai-customer`、`effectiveDate: 2026-12-18`、`truthType`。

### 3. 订单提示词修正

`order-prompt.ts`：

- Order Data Fields 改为工具实际返回字段：`orderNo`、`orderStatus`、`payStatus`、`refundStatus`、`finalAmount`、`originalAmount`/`couponAmount`/`coinAmount`、`createdAt`/`paidAt`、`treasure`、`group`；删除 `total`、`items`、`shippingAddress`、`trackingNumber` 与 `delivered`。
- 状态说明列出共享枚举真实名称，并说明 `refundStatus` 独立于 `orderStatus`。
- 增加售后边界规则：不得声称已取消/已退款/已确认收货；物流与收货地址不在工具字段中，回答无法提供并引导查看 App/联系客服；政策问题以检索知识或工具为准，工具失败如实说明。
- 保留原有优惠预览接地规则与 scope restriction；`handles` 中 `tracking` 改为说明性表述（不承诺物流数据）。

### 4. 测试策略

- `knowledge-policy-consistency.spec.ts` 追加订单/售后块：四篇文档元数据；状态名称与 `ORDER_STATUS_LABEL`/`REFUND_STATUS_LABEL` 对齐；退款条件、Refunding/Refund failed 语义与客服取消路径存在；禁用旧承诺（7 days、Delivered、30 days、24-48 hours、5 business days、10% compensation coupon、return label/courier pickup、品类排除等）、固定渠道/金额与固定时效。
- 订单提示词测试（新增 `order-prompt.spec.ts` 或扩展已有提示词测试）：字段不包含 trackingNumber/shippingAddress/delivered/items/total；包含真实状态与售后边界规则；保留 previewCheckout 现有接地断言。
- 定向运行一致性、订单提示词与既有订单测试；类型检查。

## Risks / Trade-offs

- [删除退货流程说明可能让用户不知道如何退换] → 文档统一给出联系客服路径；后续若实现退货流程再更新 KB 与契约。
- [退款审核非余额支付路径当前代码未退款] → 本次不改执行逻辑，文档不承诺具体支付方式退款时效；登记为残余风险，后续单独修 bug/立项。
- [shipping-policy、cod-payment 与本域口径仍有冲突] → 不在本次写入范围，登记残余风险并在 P5/后续 change 处理。
- [拼团失败自动退款逻辑仅在拼团域适用] → 文档只将其作为订单状态/退款状态可能来源说明，不泛化为所有订单自动完成或退款。
