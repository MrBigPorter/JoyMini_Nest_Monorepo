# Design

## Context

现状（`orchestrator.node.ts`）：

- 多意图接近（`domainLabels[0] - domainLabels[1] < margin`）时由 LLM 裁决 `single/all/ask`；`ask` 分支直接返回反问（约 L683–L710），此时尚未启动任何检索。
- 知识库预取在裁决之后才启动（约 L755–L788），判据是 `shouldConsultKnowledge(currentIntent, userInput)`，即「意图 ∈ consultable」且「问句命中 `INFORMATIONAL` 正则」两个条件同时成立。
- 合成阶段（约 L1082–L1145）在「预取有命中」或「所有 Agent 输出都是拒绝话术」时调用 `handleRagQuery`，有工具事实时追加、无工具事实时替换。
- `knowledge-fallback.ts` 是 `INFORMATIONAL`、`KNOWLEDGE_CONSULT_INTENTS`、`SCOPE_REFUSAL` 的唯一来源。
- 预取有 2500ms 有界等待，超时按 0 候选继续；基线 p50 时延 7.6s。

见 proposal.md「Why」；本文件只讨论如何改。

## Goals / Non-Goals

**Goals：**

- 把「是否需要知识证据」从意图路由里拆出来：consultable 意图一律预取。
- 多意图裁决为 `ask` 时，先给知识答案再澄清。
- 每条跳过路径有可归因的原因码。
- 合成阶段有明确的「工具事实优先、KB 追加」规则。

**Non-Goals：**

- 不改意图分类模型、不加词表、不引入 LLM 路由或 ReAct。
- 不改检索/重排/章节装配内核，不改索引与 schema。
- 不改前端确认卡、不新增配置开关。

## Decisions

### D1：预取判据改为「consultable 意图」，保留 `INFORMATIONAL` 只做拒答识别

`shouldConsultKnowledge(intent, userInput)` 改为只接受 `intent`；consultable 集合保持不变（order / wallet / coupon / user / product / lucky-draw / kyc / rag）。`pendingConfirm`、general 对话、检索服务不可用仍跳过，并写原因码。

- 理由：15 道路由失败里 10 道是「问句没命中词表」，扩词表只会把失败挪到下一个说法；意图集合是稳定的业务边界。
- 备选：保留正则并扩充词表——不可收敛，且与计划「不补词表」冲突。
- `isInformationalQuestion` 不再参与预取判据，只保留给「低分回落闲聊前先查库」和拒答判定使用；在代码注释里写明这一分工，避免又长出第二份判据。

### D2：预取起点提前到多意图裁决之前，全轮只预取一次

在 `domainLabels` 计算完成、进入多意图裁决前启动唯一的 `ragPrefetch` promise。条件：有检索服务、无 `pendingConfirm`、顶层有效域（`domainLabels[0]`，缺失时回退 `state.intent`）∈ consultable。裁决后的普通路径与 `ask` 分支共用这个 promise；`executionOrder` 含 `rag` 时，把 `prefetchedResults` 传给 `handleRagQuery`，避免二次检索。

- `ask` 分支：有界等待预取（沿用 `readPrefetchWaitMs()`），命中达阈值时调用 `handleRagQuery({ prefetchedResults })` 生成知识答案，再把 LLM 的澄清句追加为第二段；未命中或超时则保持现有反问返回，`retrievalMeta.attempted=true` 且候选数为 0 即为记录，不新增字段。
- 阈值：至少 1 条候选且相关度分不低于 `INTENT_EXECUTION_MIN_SCORE` 同源的检索阈值（实现时复用检索服务已有的命中门槛，不新造常量）。
- 理由：只移动起点、不新增检索路径，天然满足「同一轮最多一次」；`handleRagQuery` 已支持 `prefetchedResults`（`direct-handlers.ts`）。
- 备选：在 `ask` 分支里同步检索——实现简单，但会在反问路径串行增加 1–2s，且与主路径产生两份检索逻辑。

### D3：合成采用规则显式化为「工具事实优先，KB 追加」

- 预取有命中时：有工具事实 → `[...agentOutputs, { label: 'rag' }]`；全部输出为拒绝话术或 Agent 报错 → 替换为 KB 答案。
- `shouldUseKnowledgeFallback` 去掉 `isInformationalQuestion` 前置条件，改名为表达「输出全部为拒绝/无信息话术」；`SCOPE_REFUSAL` 正则保留。
- 理由：动作请求的正确性由工具事实保证，KB 只能补充流程/政策；拒绝话术没有可用事实，KB 是唯一依据。
- 备选：所有场景都替换为 KB——会丢掉余额/订单等个人数据事实，明确禁止。

### D4：观测按「是否尝试」二值记录

`retrievalMeta` 保持 `{ attempted, skipReason, timedOut? }`：`attempted=false` 时 `skipReason` 必须是非空原因码；`attempted=true` 且 0 候选表示「检索了但没命中」。默认值从 `not_informational` 改为按分支显式赋值，避免非信息题被误记。

- 理由：现有结构已足够区分两种状态，新增字段会扩散到 trace/报告/判官。
- 备选：新增 `candidateCount` 字段——报告侧可从 sources 推导，暂不新增。

## Risks / Trade-offs

- **每轮多一次检索 → 延迟与调用成本上升** → 仅 consultable 意图、并行预取、2500ms 有界等待；rag 路径复用预取；重跑时同时看 p50/p95。
- **ask 分支等待检索 → 反问变慢** → 有界等待，超时立即回退到现有澄清；ask 在流量中占比有限。
- **KB 追加到动作回答 → 与工具事实冲突** → 只追加不覆盖，工具事实排在前；补一条「余额 + 政策」的合成单测。
- **预取复用接线错误 → 二次检索** → 单测断言同一轮 `retrieve` 只调用一次（含 rag 路径与 ask 路径）。
- **`INFORMATIONAL` 语义残留** → 注释写明分工；后续若仍出现判据分叉，再单开 change 收敛。

## Migration Plan

无数据迁移、无配置变更。上线与回滚按项目流程单独审批；回滚即还原本 change 的代码提交。

## Open Questions

（无）
