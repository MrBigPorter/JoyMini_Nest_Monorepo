# Design

## Context

- 现状（2026-12-07）：`AiMemorySummary` 只有读/删/测试种子，无写入者；唯一键 `(userId, threadId)`，已有 `coveredToSeqId`、`tokenCount`、`expiresAt`。
- 每轮在 `AiCustomerService.chatStream` 里读一次 `userMemory`，通过 graph state 传入；`actionContext` 同样走 state。`snapshotBeforeStream` 已经调用一次 `compiledGraph.getState` 拿到 checkpoint 消息列表。
- 回答路径已统一到 `assembleAgentContext`（react）与 `fitTextSegments`（general_chat/rag/synthesizer），两者都支持 `summary` 分段预算与独立 SystemMessage 注入；`formatContextSummary` 是现有确定性回退。
- 配置中心 `ai-config` 已支持注册表键（`switches.*`、`intent.*` 等）与 CAS 修改，不需要改 env 文件。
- 清理路径已存在：`clearConversationSummaries`（清历史）、`deleteUserMemories`（注销，`auth.service` 事务内）、每日 04:00 purge。

## Goals / Non-Goals

**Goals:**

- 摘要真实生成、幂等推进、可回退、可观测、管理端可解释。
- 生成与注入在部署开关关闭时完全回退到 P1 行为（只丢摘要，不影响回答）。
- 复用现有 budget/assembler/metrics/audit/LLM factory，不引入新依赖。

**Non-Goals:**

- 记忆 v2（LLM 抽取/合并/召回）、handoff 读取摘要、checkpoint 物理删除、管理员编辑摘要正文。
- 摘要内容的质量评测（P3 再建召回/冲突评测集）。
- 跨会话共享摘要；摘要仍按 `threadId` 隔离，`userId` 只做归属与权限。

## Decisions

### D1. 摘要是 DB 真源，每轮由 chatStream 读一次并随 state 注入

- `AiSummaryService.loadForThread(userId, threadId)` 读取 `status=ACTIVE`、未过期、非空摘要；chatStream 在 `runEventStream` 前调用，把结果作为 `summary` 放进 graph state（与 `userMemory` 并列）。
- `agent-factory` 把 summary 作为 `injection.kind='summary'` 交给 `assembleAgentContext`；直答路径用 `fitTextSegments` 的 summary 分段。注入顺序固定在「检索记忆之后、最近原文之前」。
- 理由：不回写 `state.messages`（spec 要求），纯函数节点不需要 Prisma；多实例下每轮都从 DB 读，天然一致。
- 备选：graph 节点内直接读 DB —— 污染纯函数并引入按路径重复查询；只在 state 缓存 —— 多实例/重启后旧摘要不失效。

### D2. 权威游标 `coveredMessageCount`，`coveredToSeqId` 仅镜像

- 新增列 `coveredMessageCount Int @default(0)`；生成时取 checkpoint `messages.length` 作为覆盖上限（含 tool 消息，位置稳定）。
- `coveredToSeqId` 在生成成功时取 `Conversation.lastMsgSeqId`，只供管理端核对，不参与裁剪或 CAS。
- 理由：checkpoint 消息没有 seqId；按条数推进最稳，回调/回滚后仍可比较。
- 备份方案（不采用）：用 `ChatMessage.seqId`，但 DB 消息与 checkpoint 可能漂移。

### D3. 并发：advisory lock + 条件更新双保险

- 事务内 `pg_try_advisory_xact_lock(hashtext(threadId))`；拿不到锁 → 跳过本轮压缩（下一轮再来）。
- 拿到锁后条件写：已存在行时 `updateMany where coveredMessageCount < 新值`，0 行即放弃；不存在行时 create，捕获唯一键冲突后按条件更新重试一次。
- 进程内再维护一个 in-flight `Set<threadId>`，挡住单实例内的重复触发；Redis 锁只做快速路径，不作为正确性依赖。
- 游标越界（回滚/删消息）：写入前 `min(新值, messages.length)`，若原游标 > 当前条数则截断并记告警指标。

### D4. 触发：75% 后台预生成，90% 同步兜底，阈值以 react 输入预算为基准

- 触发点复用 `snapshotBeforeStream` 已拿到的 state：把返回值从条数扩展为 `{messages, state}`，用 `safeEstimateMessages` 估算历史 token。
- 比值基准取 `CONTEXT_BUDGET_PROFILES.react.inputTokenBudget`（17,800，四条路径中最大），避免为小路径过早生成；注入侧仍受各路径 summary 分段上限约束。
- ≥75%：后台触发（不 await，失败只记指标）；≥90%：`Promise.race` 等待生成，超时 8s 后按现有摘要/回退继续；同一轮最多尝试一次。
- 阈值写成 `constants.ts` 常量（`SUMMARY_TRIGGER_RATIO=0.75`、`SUMMARY_SYNC_RATIO=0.9`、`SUMMARY_TIMEOUT_MS`），不放 env。

### D5. 九段模板 + 归一化，缺失分段填「（无）」

- 用现有 `createLlmFromConfig` 非流式调用聊天模型，prompt 固定九段标题 + data-only header；输入只取 human/ai 文本（工具结果用 `contextState`/`pendingConfirm`/action 概括）。
- 输出按标题解析为九段；缺失分段填入「（无）」保持结构完整；总长超过 1,000 字按句子边界截断（复用 `truncateTextToTokenBudget` 的边界策略或等价实现）。
- 解析不到任何分段 → 视为失败，走 D6 回退。
- 实体与 `contextState` 冲突：注入时在摘要尾部追加「以当前实体为准」的一行，不改写摘要正文。

### D6. 回退：现有结构化摘要，不阻塞、不重试

- 失败（超时/解析失败/空结果）→ 指标 `ai_summary_failed_total{reason}`，本轮使用 `formatContextSummary(contextState, pendingConfirm)` + 安全截断。
- 失败同时写 `AiMemorySummary.lastErrorCode`（已有 ACTIVE 行则只更新错误码，不覆盖旧摘要；无行则 upsert `status=FAILED` 空摘要行），供管理端空态解释。
- 同一轮不再次调用模型（spec 要求）。

### D7. 空态三态需要持久标记：新增 `status` 与 `lastErrorCode`

- `AiMemorySummary` 增加 `status VarChar(16) @default("ACTIVE")`（ACTIVE / FAILED / CLEARED）与 `lastErrorCode VarChar(64)?`。
- 生成失败且无可用摘要 → FAILED 行；清空历史 → 内容清空、`status=CLEARED`（保留行作为标记，供管理端显示「已清理」）；每日 purge 物理删除过期行（含 CLEARED）。
- 只有 `ACTIVE` 且非空且未过期的摘要进入注入。
- 理由：三态必须可回放，不能靠内存/Redis 推断；tombstone 行不参与注入，成本可忽略。

### D8. 生命周期与审计复用现有路径

- `clearConversationSummaries` 改为「清空内容 + 标记 CLEARED」；调用方 `chat.service.clearHistory` 不变。
- 注销删除（`deleteUserMemories`）与 purge 已有实现保持；补写审计：用户清历史写 `MEMORY_CLEAR`（actor=userId），管理员删除沿用既有 `MEMORY_PURGE/MEMORY_DELETE`，purge 仅在删除数 >0 时写系统审计。
- 90 天 TTL 沿用 `MEMORY_TTL_DAYS.summary`。

### D9. 观测：计数 + 覆盖率滞后 gauge，不含正文

- 新增 `ai_summary_generated_total{result}`、`ai_summary_failed_total{reason}`、`ai_summary_injected_total`，以及 gauge `ai_summary_coverage_lag_messages`（最近一次观测的 最新游标 − 已覆盖游标）。
- 结构化日志 `event=summary.generate` 只含 threadId 哈希/路径/条数/耗时/结果，不含摘要正文。
- 复用 `metrics.ts` 的 `incCounter/setGauge`，标签保持低基数。

### D10. 管理端：批量取会话游标，空态按行状态解释

- `GET /admin/ai-memory/:userId` 返回字段补 `coveredMessageCount/status/lastErrorCode`；滞后 = `Conversation.lastMsgSeqId − coveredToSeqId`，用一次 `conversation.findMany({ where: { id: { in: [...] } } })` 批量取。
- 空态：无行 →「尚未生成」；FAILED 行 →「生成失败」+ 原因；CLEARED 行 →「已清理」。
- 管理端只读展示，不新增编辑入口；权限沿用既有 `权限必须 fail-closed`。

### D11. 开关：配置中心注册 `switches.summaryEnabled`（默认关闭）

- 生成与注入都受该开关控制；关闭时 chatStream 不触发、不注入，行为等于 P1。
- 开关与阈值走 `ai-config` 注册表，开发/生产由管理端开启，不改 `deploy/.env*`、CI、workflow。
- 理由：迁移与代码先上线、功能后开，回滚只需关开关。

## Risks / Trade-offs

- [同步兜底拖慢首响] → 8s 超时 + 失败即回退；75% 已提前后台生成，90% 同步只作为兜底。
- [摘要模型输出不稳定、缺段] → 归一化填「（无）」，解析失败即回退，不影响回答。
- [并发重复生成浪费 token] → advisory lock + 条件更新 + in-flight 集合；拿不到锁直接跳过。
- [回滚/删消息导致游标越界] → 写入与读取两侧都做 `min(count, messages.length)`，并记告警。
- [tombstone 行影响注入] → 注入只看 `ACTIVE` 且非空；purge 负责回收。
- [管理端滞后计算依赖镜像字段] → `coveredToSeqId` 可能略旧，只做展示；权威游标仍是 `coveredMessageCount`。
- [审计噪音] → 只有实际删除/清空数量 >0 才写审计。

## Migration Plan

1. Prisma 迁移：`AiMemorySummary` 加 `coveredMessageCount`、`status`、`lastErrorCode`（全部带默认值，向后兼容）。
2. 代码上线：注册开关（默认关闭）、写入服务、注入接线、管理端字段；关闭时行为不变。
3. 开发环境开启开关，按 spec 场景验证：幂等、双实例、失败回退、生命周期、管理端三态。
4. 观察 `ai_summary_*` 指标与覆盖率滞后后，再在目标环境开开关。
5. 回滚：关闭 `switches.summaryEnabled` 即回到 P1；列保留无害；无需回滚迁移。

## Open Questions

无。
