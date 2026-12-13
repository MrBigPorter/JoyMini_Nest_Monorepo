# Design

## Context

当前编排在意图路由之前调用 `detectTransferRequest(userInput, state)`（`apps/api/src/client/ai-customer/graph/nodes/orchestrator.node.ts:364`）。命中 `explicit_request` 时直接生成一句转接话术并返回，`retrievalMeta.attempted=false`，本轮不检索（同文件 431 行）。`negative_sentiment` 已经有一条「先检索、命中就作答」的补丁分支（同文件 370–395 行），但未写入契约，也不覆盖咨询式输入。检测器本身是纯函数，用 `includes()` 子串匹配（`orchestrator-utils/transfer-detector.ts`），「怎么联系人工客服」因此命中 `人工客服`。

约束：转人工 MUST 继续由确定性规则或情绪触发（`ai-customer/intent-classification` 现有 Requirement）；本 change 不引入模型判定、不改在线/离线路由、不动确认卡机制。

## Goals / Non-Goals

**Goals:**

- 咨询式输入在检索前不再被短路：先检索，命中作答，未命中给固定渠道指引。
- 请求式转人工与负面情绪转人工保留现有行为。
- 把「负面情绪先检索」从代码补丁收敛为与咨询式共用的统一出口。

**Non-Goals:**

- 不把转人工改成模型工具调用或 LangGraph `interrupt()`。
- 不做客服联系方式的知识库补录；知识库没有时走固定指引。
- 不改转人工在线检查、离线留言、回调元数据与提示文案生成。

## Decisions

### D1：在检测器内部先分「咨询式」，再分「请求式」

`TransferDecision` 的 `reason` 增加 `support_consultation`；`shouldTransfer` 对咨询式返回 `false`，保持「转不转人工」的单一布尔语义不变。判定顺序：

1. 咨询式特征：渠道名词（客服电话/联系方式/怎么联系/客服在哪/客服入口）+ 疑问特征（怎么/如何/哪里/多少/是什么/有没有/问号）。命中 → `support_consultation`。
2. 请求式关键词（我要转人工/转人工/找客服等）。
3. 强负面词 / 弱负面词累计 / 同意图重复。

理由：咨询式优先，避免「我要人工客服的电话」里的「人工客服」被当成转人工请求。备选方案是新增一个独立 `isSupportConsultation()` 函数并在编排里两次调用，但会让调用方自己维护顺序；把分档收在检测器内，规则和测试只有一处。

### D2：编排层统一「先检索再决定」出口

编排层按 `reason` 分流：

- `support_consultation`：调用现有 `consultKnowledgeBeforeGeneralChat()`。命中 → 返回带来源的知识答案；未命中或检索异常 → 返回固定渠道指引（D3），不转人工。
- `negative_sentiment`：沿用并合并同一段逻辑——先检索，命中作答；未命中再进入原转人工分支。
- `explicit_request` / `repeated_attempts`：维持现有转人工分支，不改话术生成与失败兜底。

理由：两处都表达「先给知识一次机会」，共用一个 helper 后，之前只覆盖负面情绪的分支不会再漂移。备选：把所有分支都塞进检测器——检测器是纯函数、不访问检索服务，不能承担 I/O。

### D3：固定渠道指引是代码常量，不含电话号码

新增常量文案（站内「我的 → 客服中心」与留言入口），在咨询未命中或检索失败时返回。理由：知识库没有号码时不能让模型编造联系方式；固定文案可测试、可审计。备选：放进配置中心——留到 C3 的敏感域模板出口一并做，本 change 不引入配置面。

### D4：观测沿用现有字段

- 请求式转人工：`retrievalMeta: { attempted: false, skipReason: 'transfer_to_human' }`（不变）。
- 咨询式：检索执行过则 `attempted=true`；检索异常则 `attempted=false, skipReason='service_error'`；intent 事件增加 `fallback: 'support_channel_guide'` 便于区分「作答」与「给指引」。
- 不新增指标，指标口径不变。

### D5：测试切口

- `transfer-detector.spec.ts`：咨询式样例（怎么联系/电话/联系方式/客服在哪）返回 `support_consultation` 且不转；请求式样例仍 `explicit_request`；「我要人工客服的电话」归咨询式。
- `orchestrator.node.spec.ts`：咨询式命中检索 → 返回知识答案；未命中 → 渠道指引且不转人工；检索异常 → 渠道指引 + `service_error`；请求式与负面情绪行为回归。
- `ai-customer.transfer.spec.ts`：在线/离线路由不受影响。

## Risks / Trade-offs

- [咨询式与请求式边界误判] → 规则以「疑问特征 + 渠道名词」为准，请求式必须是无疑问特征的祈使表达；两类样例全部进单测，误判时以测试夹具固化。
- [咨询式检索增加一轮延迟] → 复用现有 `consultKnowledgeBeforeGeneralChat` 的超时与降级路径，不新增等待逻辑。
- [负面情绪与咨询式同时命中] → 先按咨询式检索；命中作答；未命中且存在负面情绪时再转人工，保持情绪兜底不被咨询路径吞掉。
- [固定指引与知识库内容冲突] → 只在未命中时使用；知识库命中永远优先。
- [接口变化影响既有调用方] → `TransferDecision.reason` 只是新增枚举值，`shouldTransfer` 语义不变；全仓仅编排层消费，编译期可发现遗漏。

## Migration Plan

无 schema 与配置迁移。上线即生效；回滚按 commit revert，历史会话与运行数据不受影响。
