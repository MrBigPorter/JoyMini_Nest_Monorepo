# Proposal

## Why

基线运行 `cmxknagyh004drr3zrfziu716` 中「大促活动怎么参加」被路由到 `lucky-draw`，模型回答带完成语后被发布前事实闸门整条替换成「请按上方的确认卡片完成确认（提现还需要短信验证码）」。该会话没有任何确认卡记录，用户看到的是一张不存在的卡，判官因 `not_applicable: tool_data_not_in_sources` 判失败。

问题不在写工具门禁：基线 `ai_action_requests` 对该会话为零行，写操作从未被触发。真实根因是两处：促销问句与抽奖问句的意图归属含混，以及完成语替换文案不区分真实动作状态、虚构了确认卡与提现场景。

## What Changes

- **完成语替换与真实动作状态对齐**：发布前事实闸门按本轮动作记录分三态处理——有已执行动作保留原文；有待确认动作时指向确认卡且只描述该卡真实动作；无任何动作记录时替换为中性「未执行」文案，不再提及确认卡、验证码或提现场景。动作记录查询失败保持既有 fail-open。
- **促销问句与抽奖问句区分路由**：促销、优惠、活动规则类问句归属优惠券/活动意图；抽奖、转盘、奖品、中奖类问句归属抽奖意图；两者不因共享「活动 / 怎么参加」措辞互相吞并。
- 路由相关的意图例句与描述变更走既有版本化写入与回滚链路，不新增配置面。
- 不新增写工具显式意图门禁；本轮证据不支持该层是 `…bl44` 的根因，按真实 badcase 另案评估。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `ai-customer/action-confirmation`: 新增 Requirement —— 完成语替换必须与真实动作状态一致。既有卡片、令牌、OTP 与生命周期 Requirement 不变。
- `ai-customer/intent-classification`: 新增 Requirement —— 促销活动问句必须与抽奖问句区分路由。既有阈值、融合、版本化写入 Requirement 不变。

## Impact

- **代码**：`apps/api/src/client/ai-customer/claim-guard.ts`、`apps/api/src/client/ai-customer/ai-customer.service.ts`（`guardCompletionClaims` 的三态判定与文案选择）、相关单测；意图例句种子与路由消歧逻辑。
- **配置数据**：`intent_domains` 描述/关键词与 `intent_examples` 例句的版本化更新；不新增环境变量或部署配置。
- **运行行为**：无动作时的完成语不再引用不存在的卡片或提现；促销问句进入优惠券/活动意图，抽奖问句保持抽奖意图；无动作、无匹配场景下的既有行为不变。
- **范围外**：写工具显式意图门禁、判官口径与指标、C1/C2/C3 已归档行为、确认卡实现、生产部署。
