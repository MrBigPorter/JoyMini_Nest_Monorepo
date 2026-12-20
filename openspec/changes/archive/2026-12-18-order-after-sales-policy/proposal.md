## Why

订单与售后知识库承诺了多项代码未实现的能力：自助取消订单、7 天后自动完成、用户确认收货/评价、30 天退货、品类排除、延迟 10% 补偿券、24–48 小时审核与 5 工作日退款、退货面单与退货运费规则等。实际可执行能力只有：订单列表/详情查询、仅对「已支付且状态为 Paid」的订单提交退款申请、管理端审核退款（余额支付路径退回现金与金币；拒绝则标记退款失败）、拼团失败/过期自动取消并退款、管理端更新订单状态。知识库与订单提示词还把工具未返回的字段（如 trackingNumber、shippingAddress）和错误的状态名称（如 delivered）写进说明，存在系统性漂移。

## What Changes

- 重写 `order/order-management.en.md`、`order/refund-policy.en.md`、`order/return-shipping-faq.en.md`、`order/order-troubleshooting.en.md`：
  - 使用系统真实订单状态与退款状态名称，删除 Delivered、7 天自动完成、确认收货、评价、自助取消、固定追踪/退款时效等未实现承诺。
  - 说明取消需联系客服、完成状态由系统/运营更新；退款申请条件、退款中/已退款/退款失败的当前行为；无退货物流/退货面单/换货/补偿券现行流程。
  - 动态渠道与支付失败排障不再写死渠道名、固定分钟数或业务日时效。
- 修正 `order-prompt.ts`：订单字段改为工具实际返回值，状态枚举与系统定义一致，删除不存在的 trackingNumber/shippingAddress/delivered 以及取消承诺；补充售后问题不得编造政策、工具失败如实说明的规则。
- 新增 `orders/after-sales` 行为契约与一致性测试，锁住元数据、真实状态、退款条件、禁用旧承诺与提示词字段。

## Capabilities

### New Capabilities

- `orders/after-sales`: 订单状态展示、取消请求、完成状态、退款申请与审核、拼团失败自动退款以及对外政策口径的真实性约束。

### Modified Capabilities

- 无（`ai-customer/answer-grounding` 已在 P4a 归档，本次通过订单提示词与 KB 落实其已有原则，不新增 delta）。

## Impact

- KB：4 篇订单/售后文档。
- AI 提示词：`apps/api/src/client/ai-customer/graph/agents/prompts/order-prompt.ts`。
- 测试：`knowledge-policy-consistency.spec.ts`、订单提示词测试（新增或扩展）。
- 不修改订单 schema、接口、退款执行逻辑或管理端行为；不实现取消、自动完成、退货物流、补偿券；不改判官/metric spec/评测数据集，不部署生产。
