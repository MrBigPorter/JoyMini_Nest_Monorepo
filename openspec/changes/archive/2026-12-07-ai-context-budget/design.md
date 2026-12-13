# Design

## Context

当前上下文处理集中在 `graph/utils/context-manager.ts`：`estimateTokens` 做字符近似，`trimContextToBudget` 只裁剪历史消息（默认 `CONTEXT_TOKEN_BUDGET=6000`），system prompt、注入的摘要/动作上下文/用户记忆、本轮 RAG 文档和工具结果都不在同一个预算里。四条回答路径各自组装输入：

- 标准 ReAct Agent：`agent-factory.ts`，system prompt + 注入消息 + 历史 + 工具定义
- 通用闲聊：`direct-handlers.ts` 的 `handleGeneralChat`，把记忆、结构化摘要、最近消息拼成一个字符串变量
- RAG：`direct-handlers.ts` 的 `handleRagQuery`，检索结果拼成 documents 字符串，不带历史
- 答案合成：`result-utils.ts` 的 `synthesizeAnswers`，多个 Agent 输出拼接

现有指标设施是零依赖的 Prometheus counter/gauge（`common/metrics/metrics.ts`），进程内计数，多实例由 Prometheus 聚合。约束：不改数据库结构、不引入外部依赖、不改 env/CI、不做 admin 页面改造。

## Goals / Non-Goals

**Goals:**

- 每次调用模型前，对完整输入做一次分段 token 估算，并让输入总量落在预算内。
- 四条回答路径共用同一套估算、保护、裁剪和降级规则；差异只在分段预算档位。
- 保护项（system、待确认动作、最近消息组、工具调用/结果对）不因预算被拆开或丢弃。
- 超长 RAG chunk 与工具结果可截断，不整条丢弃。
- 每轮产生可聚合的分段计数与裁剪记录，且不落消息正文。

**Non-Goals:**

- 不实现滚动摘要写入、`AiMemorySummary` 接线或记忆 v2。
- 不引入真实 tokenizer 或新依赖，继续使用保守字符估算。
- 不把每轮预算记录持久化到数据库，只用日志 + Prometheus 指标。
- 不改变模型、上下文窗口或现有回答内容策略。

## Decisions

### D1：新增统一上下文预算组装器，而不是在四条路径各改一遍

新增 `graph/utils/context-budget.ts`，对外提供两类入口：

- `assembleAgentContext({ systemPrompt, tools, injected, history, profile })`：返回裁剪后的历史消息和分段报告，供 ReAct 路径使用。
- `fitTextSegments({ segments, profile })`：按分段预算裁剪文本段，供闲聊、RAG、合成分支使用。

两条入口共用同一个估算器、保护规则、裁剪顺序、截断函数和指标上报。四条路径只负责把各自的输入映射成段，不各自实现预算逻辑。

替代方案：让四条路径直接把最终字符串交给一个通用裁剪函数。问题是 ReAct 需要保留消息结构和工具对，直接裁字符串会破坏结构，因此拆成消息型与文本型两个入口。

### D2：分段预算模型

按以下分段估算；P1 只填充已有能力的段，滚动摘要与检索记忆先按现有注入内容计入 summary / memory 段。

| 分段 | 默认预算（tokens） | 可驱逐 | 说明 |
|---|---:|---|---|
| system + 工具定义 | 3,000 | 否 | ReAct 路径含工具 schema |
| 任务/流程状态 | 800 | 仅结构化压缩 | 已有 flow/prompt 变量 |
| 动作/待确认 | 600 | 否 | 确认卡固定 |
| 用户记忆 | 1,600 | 可截断 | 覆盖核心槽位与现有注入 |
| 结构化摘要 | 800 | 可截断 | `formatContextSummary` 输出 |
| 最近历史消息 | 7,000 | 是（从旧到新） | 至少保留最近 6 条 |
| 本轮 RAG/工具结果 | 2,500 | 可截断 | 单条另有上限 |
| 安全余量 | 1,500 | — | 估算误差 |
| **输入小计** | **17,800** | | |
| 输出预留 | 2,000 | — | |
| **总计** | **19,800** | | |

四条路径使用不同档位，但规则相同：

- ReAct：上表全量。
- 通用闲聊：历史 3,000、记忆 1,600、摘要 800、输出 1,000，其余按需。
- RAG：documents 2,500、记忆 1,600、输出 2,000，无历史段。
- 答案合成：Agent 输出合计 3,000、记忆 1,600、输出 2,000，无历史段。

预算值以常量形式放在 `constants.ts`，不新增 env。选择常量而非 env 的原因：本次不碰部署配置，且预算需要随代码评审一起变更。

### D3：估算器保持保守，但绝不抛错

- 基础估算继续用现有 `estimateTokens`（字符数 / 2.5 + 8），对中文偏保守。
- 新增 `safeEstimateTokens`：包裹估算过程；遇到循环引用、非字符串内容或非有限值时，退化为「可提取字符数 / 1.5 + 8」的保守估算；仍失败则按固定上限计入，并上报 `ai_context_estimate_fallback_total`。
- 工具定义按 `name + description + parameters schema` 序列化后估算，每个 Agent 调用只计一次。
- 输出预留先从总预算扣除，再得到输入预算；所有分段计数之和与输入预算比较。

替代方案：引入 tiktoken。当前模型是云端 DeepSeek，tokenizer 与本地库不完全一致，且会新增依赖；先用保守估算 + 1,500 安全余量，等 P0 真实用量出来再评估。

### D4：保护项与裁剪顺序

保护项：

- system prompt（含回复语言指令）
- 待确认动作上下文（确认卡）
- 最近 `MIN_CONTEXT_MESSAGES=6` 条消息所在的组
- 任何工具调用消息与其后续 ToolMessage 组成的完整组

裁剪顺序：

1. 先按单条上限截断超长工具结果（保留同一 `tool_call_id` 与组结构，只缩短 content）。
2. 再截断用户记忆与结构化摘要到各自分段上限。
3. 最后从最旧的非保护消息组开始丢弃历史，直到总输入 ≤ 输入预算。
4. 若保护项本身已超预算：不裁剪保护项，记录 `ai_context_budget_exceeded_total` 与告警日志，继续本轮。

替代方案：先裁历史再截断工具结果。问题是最近工具结果可能单条就占满预算，先裁历史会导致本轮工具结果仍不可用，因此先处理单条超长结果。

### D5：RAG 与工具结果的截断语义

- 单条 RAG chunk 上限 = RAG 段预算 / topK（默认 2,500 / 3 ≈ 830 tokens）。
- 截断优先在句号、换行、分号等边界切；找不到边界时按字符硬切。
- 截断后追加固定标记，例如 `…[truncated]`，并保留标题、domain、priority 等来源字段。
- 工具结果截断后仍是原来的 ToolMessage，只改 content；不删除消息、不改变 tool_call_id。
- 检索为空或失败时不构造占位文档，保持现有 fallback 行为。

替代方案：整条丢弃超长 chunk。问题是丢失最新证据比截断更伤回答质量，因此选择截断并显式标注。

### D6：四条路径的接入方式

| 路径 | 接入点 | 主要改动 |
|---|---|---|
| ReAct | `runStandardAgent` | 先估算 system + 工具 + 注入消息，再把剩余预算交给历史裁剪；报告随结果返回 |
| 通用闲聊 | `handleGeneralChat` | 记忆、摘要、历史分别作为文本段估算和截断，再拼接 |
| RAG | `handleRagQuery` | 单条 chunk 截断 + documents 总量控制；fallback 路径同样走文本段 |
| 答案合成 | `synthesizeAnswers` | 单个 Agent 输出上限 + 合计上限，超限截断并标注 |

`trimContextToBudget` 保留为历史裁剪的底层函数，但改为接收「扣除非历史段后的剩余预算」；不再直接使用全局 6,000 常量。

### D7：可观测性

新增指标（`common/metrics/metrics.ts` 预注册）：

- `ai_context_tokens_total{segment,path}`：各分段估算 token 累计。
- `ai_context_trim_total{reason,path}`：发生裁剪的次数。
- `ai_context_trimmed_groups_total`：被裁掉的消息组数。
- `ai_context_trimmed_tokens_total`：释放的 token 数。
- `ai_context_estimate_fallback_total{path}`：估算降级次数。
- `ai_context_budget_exceeded_total{path}`：保护项超预算次数。

每轮另打一条结构化日志（info 级），字段只含 `event=context.budget`、路径、各分段计数、裁剪组数、释放 token 数、是否降级；不记录消息正文、用户输入或任何业务字段。日志用于单轮排查，指标用于按时间聚合。

替代方案：把每轮记录写数据库。会引入 schema 与清理策略，超出本次范围；现有 trace/用量表也不适合承载上下文分段。

### D8：清理失效配置

`MAX_CONTEXT_MESSAGES` 已无代码引用，仅出现在注释里。本次删除常量并修正注释，避免维护者误以为仍在按条数裁剪。清理不单独立 Requirement，验收为全仓引用检索为空且类型检查通过。

## Risks / Trade-offs

- [字符估算与真实 tokenizer 有偏差] → 保留 1,500 安全余量；P0 用线上用量校准，必要时后续引入真实 tokenizer。
- [工具定义估算偏大或偏小] → 按序列化 schema 统一计算，先观察 `ai_context_tokens_total{segment="tools"}` 分布再调档。
- [截断工具结果丢失关键细节] → 保留来源与截断标记；模型可重新调用工具获取完整结果。
- [每轮 info 日志量增加] → 只记计数与枚举，不记正文；日志字段固定，便于采样与聚合。
- [保护项本身超预算] → 不裁剪保护项，记录超限指标与告警，保证回答可用性优先。
- [多实例指标各自计数] → 沿用现有 Prometheus 聚合方式，不新增共享状态。

## Migration Plan

1. 先落地估算器、裁剪器与指标（P0），保持行为等价，补单测。
2. 再接入四条路径（P1），按路径逐个切换并跑对应测试。
3. 本地验证：相关单测、`tsc --noEmit`、指标输出冒烟。
4. 回滚：纯代码变更，回退提交即可；无数据库迁移、无数据清理、无 env 变更。

## Open Questions

- 是否在 P0 数据出来后引入真实 tokenizer（按模型匹配）替代字符估算。该问题不影响本次规格与任务拆分，可后续单独评估。
