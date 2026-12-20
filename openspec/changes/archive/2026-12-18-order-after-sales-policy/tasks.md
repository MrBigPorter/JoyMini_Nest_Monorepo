# Tasks

## 1. 订单与售后知识库改写

- [x] 1.1 重写 `order/order-management.en.md`：使用真实订单/退款状态，删除自助取消、7 天自动完成、确认收货、评价、物流字段与固定时效承诺，写明取消联系客服并补治理元数据 [Req: 订单状态与退款状态口径必须与系统定义一致]
- [x] 1.2 重写 `order/refund-policy.en.md`：写明退款申请条件、Refunding/Refunded/Refund failed 行为与审核结果，删除 30 天/品类排除/补偿券/固定时效/退货面单/支付方式表并补治理元数据 [Req: 退款申请与审核必须按可执行条件与结果描述]
- [x] 1.3 重写 `order/return-shipping-faq.en.md`：说明当前无自助退货物流/面单/取件/换货流程，改为联系客服指引并补治理元数据 [Req: 订单售后知识文档必须可治理且不写死未实现承诺]
- [x] 1.4 重写 `order/order-troubleshooting.en.md`：按真实可核实路径改写支付失败、无法取消、状态/物流不更新、金额/损坏/重复扣款排障，删除固定时效与渠道清单并补治理元数据 [Req: 订单售后知识文档必须可治理且不写死未实现承诺]

## 2. 订单提示词接地

- [x] 2.1 修正 `order-prompt.ts`：字段改为工具实际返回字段，状态枚举与共享定义一致，删除 trackingNumber/shippingAddress/delivered 与提交取消等承诺 [Req: 订单 AI 回答必须基于工具返回字段与真实状态]
- [x] 2.2 在 `order-prompt.ts` 增加售后边界与工具失败规则：不声称已取消/已退款/已确认收货，物流字段不可得时引导 App/客服，政策问题不编造 [Req: 订单 AI 回答必须基于工具返回字段与真实状态]

## 3. 测试与验证

- [x] 3.1 在 `knowledge-policy-consistency.spec.ts` 追加订单/售后块：元数据、真实状态对齐、退款语义与客服取消路径、禁用旧承诺与动态值 [Req: 订单售后知识文档必须可治理且不写死未实现承诺]
- [x] 3.2 新增或扩展订单提示词测试，锁定工具字段、真实状态、售后边界与无 Delivered/物流字段幻觉 [Req: 订单 AI 回答必须基于工具返回字段与真实状态]
- [x] 3.3 运行相关 jest 定向测试与 `yarn workspace @lucky/api tsc --noEmit --pretty` [Req: 退款申请与审核必须按可执行条件与结果描述]

## 4. 文档与归档

- [x] 4.1 更新 `docs/AI-joymini/137-电商规则真源与知识库分层总纲.md` 的 P4b 状态、矩阵与残余风险 [Req: 订单售后知识文档必须可治理且不写死未实现承诺]
- [x] 4.2 运行 `openspec validate order-after-sales-policy --strict` 并归档，同步主 specs [Req: 订单售后知识文档必须可治理且不写死未实现承诺]

## Verification

- 定向 jest：4 suites / 52 tests 通过（`knowledge-policy-consistency.spec.ts` 含 P4b 订单块 52 tests 总计；`order-prompt.spec.ts`、`promotion-prompt.spec.ts`、`kyc-prompt.spec.ts`）。
- 类型检查：`yarn workspace @lucky/api tsc --noEmit --pretty` 通过。
- `openspec validate order-after-sales-policy --strict` 通过。
