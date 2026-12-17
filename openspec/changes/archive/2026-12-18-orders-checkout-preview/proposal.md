# Proposal

## Why

P1 已把优惠叠加规则收敛到共享定价引擎，但用户在 AI 客服里询问「券和金币能不能一起用 / 能省多少」时，模型只能凭知识库或猜测回答，无法读取用户当前券、金币、闪购库存与实时试算结果。缺少只读预览入口，回答就可能与结算页实际金额不一致。

## What Changes

- 新增只读结算预览接口 `POST /api/v1/client/orders/checkout/preview`：与 `checkout` 共用同一份校验与定价引擎，返回原价、优惠明细、不可用原因与应付金额；不消耗优惠券、不扣闪购库存或商品库存、不扣金币、不创建订单。
- 新增只读 AI 工具 `previewCheckout`：从请求上下文读取当前用户身份，按用户输入商品与优惠条件调用预览；未指定商品时返回策略真源摘要与用户优惠状态供通用问答使用；不触发确认卡、不注册写动作。
- 更新订单 / 优惠券 / 钱包 Agent 提示约束：具体优惠组合与金额问题先调用预览工具并引用其结果；无券无币的泛化提问不主动罗列限制；工具失败或超时只回答「以结算页为准」。

## Capabilities

### New Capabilities

- `orders/checkout-preview`: 只读结算预览与只读 AI 预览工具的行为契约。

### Modified Capabilities

- `ai-customer/answer-grounding`: 新增具体优惠组合问答必须以预览工具结果为准的接地要求与降级场景。
- `ai-customer/agent-runtime`: 新增只读业务工具失败与缺失用户上下文时的结构化失败及降级要求。

## Impact

- 影响客户端结算只读接口、订单相关 AI 工具与订单/优惠券/钱包 Agent 提示词。
- 复测定价引擎、`checkout` 既有行为不变；无数据库迁移；不改支付、退款、拼团与优惠券核销流程。
- 知识库文档收敛与评测对齐由后续 `kb-policy-consistency` change 处理。
- 总纲索引更新：`docs/AI-joymini/137-电商规则真源与知识库分层总纲.md`。
