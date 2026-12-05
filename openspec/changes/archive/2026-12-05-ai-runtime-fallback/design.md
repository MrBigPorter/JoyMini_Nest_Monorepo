# Design

## Context

现状（已核对代码）：

- `createLLM` 为单次调用创建一个模型实例（`ChatOpenAI` / `ChatOllama`），只有 15s 超时与一次网络重试，没有跨 provider 回退。模型调用分散在 agent runner、intent router、orchestrator、multi-intent decider、result utils 等位置。
- `createCheckpointer` 默认 `postgres`；`DATABASE_URL` 缺失或 `setup()` 失败时打一条 warn 后返回 `MemorySaver`，进程继续运行。
- `runAgentLoop` 有 `MAX_ITERATIONS` 循环上限，结果类型声明了 `maxIterationsReached`，但循环退出后没有赋值，也没有传给上层。
- 依据门禁已实现 `off` / `shadow` / `enforce` 三态，默认 `shadow`，决定写入 `groundingGate` 状态与 trace。
- 注入检测已实现 `off` / `log` / `enforce`，但默认是 `off`。
- 指标走 `common/metrics` 的进程内计数器，`/metrics` 由 `MetricsController` 暴露。

## Goals / Non-Goals

**Goals:**

- 提供方故障在本轮内完成回退，用户不会因为主 provider 故障直接拿到通用失败。
- 运行时降级（checkpointer、迭代上限、门禁模式、注入检测）全部可在日志、指标或 trace metadata 中看到。
- 所有新增开关都有代码默认值与回退路径，不依赖部署环境变量才成立。

**Non-Goals:**

- 不引入新的第三方模型供应商，不改变现有主 provider 选择逻辑。
- 不做 PG checkpointer 表结构迁移或更换存储引擎。
- 不改 admin-next 页面；不做跨实例的指标聚合（Prometheus 按实例抓取后聚合）。
- 不在本 change 内切换生产 grounding 模式或执行部署。

## Decisions

### D1 提供方回退集中在 LLM 工厂包装层

新增 `createLlmWithFallback(primary, fallback, options)`：返回一个包装实例，`invoke()` 先试主 provider，捕获可重试故障后再用备用 provider 重跑同一输入；`bindTools()` 对两侧模型分别绑定后返回同形状包装。备用 provider 由 `AI_LLM_FALLBACK_TYPE / AI_LLM_FALLBACK_MODEL / AI_LLM_FALLBACK_BASE_URL / AI_LLM_FALLBACK_API_KEY` 配置，缺任一必需项即视为未配置。

- 可重试判定：超时、429、5xx、网络错误；参数/鉴权类 4xx 不切换（换 provider 也不会好）。
- 回退只发生在单次调用内，主 provider 每次调用都先试，恢复后自动回到主，不粘滞。
- 每次切换记录结构化日志并 `incCounter('ai_llm_fallback_total', { from, to, reason })`；本轮状态写入 `providerRuntime { primary, servedBy, fallbackReason }`，随 trace metadata 落库。
- 未配置备用 provider 或备用也失败：沿用既有 `ai-failure-handler` 固定兜底话术与转人工，不返回空回复。

替代方案：每个调用点各自 try/catch。调用点分散，漏改即形成静默缺口，且无法统一记录；弃用。

### D2 checkpointer 降级 fail-loud，不静默换内存

`createCheckpointer()` 返回 `{ saver, mode }`。初始化失败或 `DATABASE_URL` 缺失时：

- 打 ERROR（不是 warn），`incGauge('ai_checkpointer_degraded', {}, 1)`，并把 `mode='memory-degraded'` 记录在服务实例上，由健康检查/运行状态接口暴露；
- 显式 `AI_CHECKPOINTER=memory` 允许运行，但启动 WARN + 同样的 gauge 与状态可见；
- 运行中写入失败：用代理包住 saver 的 `put/putWrites`，失败时 `incCounter('ai_checkpointer_write_failures_total')`、ERROR 日志，并把该轮 trace 标为 `statePersisted=false` 后把错误交给本轮错误路径处理，不把「状态没存上」当成功。

替代方案：初始化失败直接让应用启动失败。会让一次数据库抖动放大为整机不可用，且与「允许降级但必须显式」的既有约定冲突；弃用。

### D3 迭代触顶显式标注

`runAgentLoop` 在 `iterations >= MAX_ITERATIONS` 且仍有未完成的工具调用时置 `maxIterationsReached=true` 并随 `AgentLoopResult` 返回；`agentSteps` 与 orchestrator 输出态带上该标记，最终写入 trace metadata，同时 `incCounter('ai_agent_max_iterations_total')`。触顶时若没有可用的最终文本，追加固定的「本轮未能完成」说明，避免用户看到空回复。

### D4 依据门禁模式语义对齐，不改默认值

现有实现已满足 `off/shadow/enforce` 与非法值回落 `shadow`，本 change 只做两件事：把模式决定补进 trace metadata 的稳定字段（`groundingGate.mode` 与 `wouldBlock`），并登记 `ai_grounding_gate_decisions_total{decision,mode}`。线上默认仍为 `shadow`，切 `enforce` 属于部署期动作，不在本 change 内执行。

### D5 注入检测默认开启

`injectionDetectionMode()` 缺省返回 `enforce`；显式 `log`/`off` 仍在启动时打 WARN 并登记模式 gauge。命中时 `incCounter('ai_injection_detected_total', { type, mode })`。旧变量 `AI_INJECTION_DETECTION_ENABLED=true` 的兼容映射保留。

## Risks / Trade-offs

- [备用 provider 回答质量与主不同] → 回退只在主不可用时发生；记录 `servedBy` 便于按 provider 分组看评测；回退轮次计入 trace，后续可用 harness 对比。
- [checkpointer 写失败处理过重，把回复变成失败] → 写失败即视为本轮状态不可信：记 ERROR + `ai_checkpointer_write_failures_total`，trace 标 `statePersisted=false`，由既有错误路径转人工（不把该轮当成功）。不采用「照发已流出的回答」：写失败的 checkpoint 未落盘，`getState` 只能读到上一版本，最终消息不可信；若改用服务端累积 token 发布，会绕过完成语/敏感信息/依据三道收尾门禁，风险高于收益。
- [注入默认开启带来误报] → 规则是窄模式匹配；`log` 模式可先观察，误报可通过 `ai_injection_detected_total` 与命中样本复查。
- [指标是单实例计数] → 现有 `/metrics` 由 Prometheus 按实例抓取后聚合，与现有指标同一口径，不额外引入跨实例状态。
- [回退掩盖主 provider 慢性故障] → 每轮记录 `servedBy` 与 `fallbackReason`，并设置 `ai_llm_fallback_total`，可按时间看到回退率。

## Migration Plan

1. 代码默认值先行：注入检测默认 `enforce`、checkpointer fail-loud、门禁继续 `shadow`。
2. 备用 provider 配置为可选；未配置时行为与现状一致（只是失败路径更明确）。
3. 回滚：注入检测可用 `AI_INJECTION_DETECTION_MODE=log|off` 回退；门禁可用 `AI_GROUNDING_GATE=shadow|off`；提供方回退可通过移除备用配置关闭；均不需要回滚代码。
4. 本 change 不做生产部署；部署与 grounding 切换在 5 个 MVP 全部收口后统一进行。
