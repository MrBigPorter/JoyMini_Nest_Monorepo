# Tasks

## 1. 抽奖知识库与提示词接地

- [x] 1.1 重写 `lucky-draw/lucky-draw-rules.en.md`：区分福利抽奖券与拼团开奖，写明免费发券条件、原子用票、奖品类型与回落、拼团加权开奖与订单状态，删除售票/退款/资格/固定时效/领奖/税费/禁入等未实现承诺并补治理元数据 [Req: 福利抽奖券必须按订单与活动条件免费发放]
- [x] 1.2 在抽奖文档写明每票一次、归属与并发安全、库存/发放失败回落谢谢参与、未配奖品失败且不扣票，且不写死概率金额库存 [Req: 抽奖必须原子消费单张票并按配置奖品下发]
- [x] 1.3 修正 `lucky-prompt.ts`：移除 `userId` 参数示例，说明身份由系统注入，增加票来源/无售票无退款/不编造奖品池与开奖时间/拼团开奖/仅明确要求才 draw 规则 [Req: 抽奖知识文档与 AI 回答必须可治理且只依据真实工具数据]

## 2. VIP 知识库与提示词接地

- [x] 2.1 重写 `user/vip-benefits.en.md`：说明 `vipLevel` 仅存储/展示，当前无已实现等级门槛/升降级/权益，删除五档等级表与权益矩阵并补治理元数据 [Req: VIP 等级字段必须按真实存储与展示语义描述]
- [x] 2.2 修正 `user-prompt.ts`：`vipLevel` 字段改为存储等级语义，增加不得编造 VIP 权益/门槛/有效期/折扣规则 [Req: VIP 知识文档与 AI 回答不得承诺未实现权益]

## 3. 测试与验证

- [x] 3.1 在 `knowledge-policy-consistency.spec.ts` 追加抽奖/VIP 块：治理元数据、真实语义、禁用旧售票/领奖/退款/资格文案与旧 VIP 五档/权益/百分比/金额文案 [Req: 抽奖知识文档与 AI 回答必须可治理且只依据真实工具数据]
- [x] 3.2 新增抽奖与用户提示词测试，锁住身份注入、防编造、仅明确请求 draw 与 VIP 无权益承诺 [Req: VIP 知识文档与 AI 回答不得承诺未实现权益]
- [x] 3.3 运行相关 jest 定向测试与 `yarn workspace @lucky/api tsc --noEmit --pretty` [Req: 抽奖必须原子消费单张票并按配置奖品下发]

## 4. 文档与归档

- [x] 4.1 更新 `docs/AI-joymini/137-电商规则真源与知识库分层总纲.md` 的 P4c 状态、矩阵与残余风险 [Req: 抽奖知识文档与 AI 回答必须可治理且只依据真实工具数据]
- [x] 4.2 运行 `openspec validate lucky-vip-policy-grounding --strict` 并归档，同步主 specs [Req: VIP 知识文档与 AI 回答不得承诺未实现权益]

## Verification

- 定向 jest：5 suites / 81 tests 全部通过（`knowledge-policy-consistency.spec.ts`、`lucky-prompt.spec.ts`、`user-prompt.spec.ts`、`prompt-consistency.spec.ts`、`lucky-tools.spec.ts`）。
- 类型检查：`yarn workspace @lucky/api tsc --noEmit --pretty` 通过（exit 0）。
- `openspec validate lucky-vip-policy-grounding --strict`：通过。
