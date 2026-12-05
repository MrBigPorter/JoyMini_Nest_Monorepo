# 故障演练与回退开关记录

> 记录时间：2026-12-05　环境：本地（仓库工作区，未提交）
> 对应任务：6.1（四项故障演练）、6.2（全量检查）、6.3（本文件）
> 生产部署按既定节奏暂缓：5 个 MVP 全部收口后再统一部署，本次只做本地实现与验证。

## 1. 故障演练结果

演练以可执行测试固定下来，后续改动能直接回归：

`apps/api/src/client/ai-customer/runtime-fallback.drill.spec.ts`

运行：

```bash
cd apps/api
yarn jest src/client/ai-customer/runtime-fallback.drill.spec.ts --runInBand
```

| # | 演练 | 注入故障 | 期望用户可见结果 | 观测点 | 结果 |
|---|---|---|---|---|---|
| 1 | 主 provider 5xx | 主模型抛 `status=503` | 备用 provider 正常作答，用户无感 | `ai_llm_fallback_total{reason="server_error"}` + WARN 日志 + trace `providerRuntime.servedBy` | ✅ |
| 2 | 主 provider 超时 | 主模型抛 `APIConnectionTimeoutError` | 备用 provider 正常作答 | `ai_llm_fallback_total{reason="timeout"}` | ✅ |
| 3 | 全部 provider 失败 | 主备均抛 5xx | 错误上抛到服务层，由固定兜底话术接住并转人工，绝不静默返回空回复 | 抛错 + `handoffReply('ai_failure')` 非空 + 回退计数 | ✅ |
| 4 | checkpointer 初始化失败 | `DATABASE_URL` 缺失 / `setup()` 抛错 | ERROR 日志 + 运行状态 `memory-degraded`，健康检查可见 | `ai_checkpointer_degraded=1` + 健康检查字段 | ✅ |
| 5 | checkpointer 运行中写失败 | saver `put` 抛错 | 本轮标记 `statePersisted=false`，错误照常上抛 | `ai_checkpointer_write_failures_total` + ERROR 日志 | ✅ |
| 6 | 工具循环触顶 | 把 `MAX_ITERATIONS` 降到 2，模型每轮都要工具 | 停止循环并标注触顶；无最终文本时追加固定说明 | `maxIterationsReached=true` + `ai_agent_max_iterations_total` | ✅ |

补充覆盖（同一批测试）：

- `ai-customer.checkpointer.spec.ts`：缺 URL / `setup()` 抛错 / 显式 `AI_CHECKPOINTER=memory` 三条路径的日志级别与状态。
- `agent-runner.max-iterations.spec.ts`、`orchestrator.node.spec.ts`：触顶与正常结束的区分、`OrchestratorStateUpdate` 必填字段。
- `llm-factory.spec.ts`：可重试分类（超时/429/5xx/网络切、参数与鉴权类 4xx 不切）、主恢复后回主。

## 2. 全量检查结果（6.2）

| 检查 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `yarn workspace @lucky/api tsc --noEmit --pretty` | ✅ 通过（exit 0） |
| 相关 Jest 套件（17 个） | 见下方命令 | ✅ 216/216 通过 |
| OpenSpec 严格校验 | `openspec validate "ai-runtime-fallback" --strict` | ✅ `Change 'ai-runtime-fallback' is valid` |

Jest 覆盖范围：

```bash
cd apps/api
yarn jest \
  src/client/ai-customer/runtime-fallback.drill.spec.ts \
  src/client/ai-customer/graph/llm-factory.spec.ts \
  src/client/ai-customer/graph/llm-config.util.spec.ts \
  src/client/ai-customer/graph/agents/agent-runner.max-iterations.spec.ts \
  src/client/ai-customer/graph/nodes/agent-factory.spec.ts \
  src/client/ai-customer/graph/nodes/agent-factory.action-context.spec.ts \
  src/client/ai-customer/graph/nodes/orchestrator.node.spec.ts \
  src/client/ai-customer/graph/nodes/intent-router.injection.spec.ts \
  src/client/ai-customer/graph/nodes/orchestrator-utils/direct-handlers.spec.ts \
  src/client/ai-customer/graph/nodes/orchestrator-utils/grounding-gate.spec.ts \
  src/client/ai-customer/graph/nodes/orchestrator-utils/turn-failure.spec.ts \
  src/client/ai-customer/graph/utils/intent-classifier.spec.ts \
  src/client/ai-customer/ai-customer.grounding.spec.ts \
  src/client/ai-customer/ai-customer.trace.spec.ts \
  src/client/ai-customer/ai-customer.checkpointer.spec.ts \
  src/client/ai-customer/injection-detector.spec.ts \
  src/client/health/health.controller.spec.ts \
  --runInBand
```

## 3. 回退开关清单（6.3）

所有开关都由服务端配置读取，**切换不需要改代码、不需要发版**；改的是部署环境变量，重启进程后生效（环境变量在进程启动时读入）。

### 3.1 依据门禁 `AI_GROUNDING_GATE`

| 值 | 行为 | 用户可见结果 |
|---|---|---|
| `shadow`（**默认**） | 只计算并记录「本应拦截」，照常发布回答 | 无变化；trace `groundingGate.wouldBlock=true` 可查 |
| `enforce` | 判定 degrade 时拦截，改发「先确认再回答」并转人工 | 无依据回答被替换为兜底话术 |
| `off` | 完全不跑门禁判断 | 与改造前一致 |

- 非法值（拼错、空串）回落 `shadow` 并打一次 WARN，不会造成永久失效或永久生效。
- `enforce` 不改写两类轮次：已经转人工的、以及带确认卡等待用户确认的（改写会吞掉卡片或与告别话术冲突）。
- 观测：`ai_grounding_gate_decisions_total{decision,mode}`；trace metadata `groundingGate.mode / decision / wouldBlock`。
- 依据分型口径（fallback > tool > kb > none）不随模式变化。

### 3.2 注入检测 `AI_INJECTION_DETECTION_MODE`

| 值 | 行为 | 用户可见结果 |
|---|---|---|
| `enforce`（**默认**） | 命中注入直接降级为普通问答，不进入业务 Agent | 注入输入拿不到业务能力 |
| `log` | 命中只记录，继续正常分类 | 无拦截；启动 WARN「检测被弱化」 |
| `off` | 完全不检测 | 无拦截；启动 WARN「检测被弱化」 |

- 兼容旧变量：`AI_INJECTION_DETECTION_ENABLED=true` 映射为 `enforce`；其余取值不再影响默认。
- 观测：`ai_injection_detected_total{type,mode}`；日志只含类型/长度/模式，不含用户原文。

### 3.3 跨 provider 回退 `AI_LLM_FALLBACK_*`

| 变量 | 说明 |
|---|---|
| `AI_LLM_FALLBACK_TYPE` | `online` 或 `local`；缺失或非法 = 未配置备用 |
| `AI_LLM_FALLBACK_MODEL` | 备用模型名（必需） |
| `AI_LLM_FALLBACK_BASE_URL` | 备用 API 地址（必需） |
| `AI_LLM_FALLBACK_API_KEY` | 仅 `online` 需要；同一 baseURL 时可复用主 provider 的 key |

- 任一必需项缺失、或与主 provider 完全相同（同 type/model/baseURL）→ 不创建回退包装，行为与改造前一致。**回滚 = 移除这些变量。**
- 只在超时、429、5xx、网络错误时切换；参数错误、鉴权失败、模型名不存在不切换（换家也一样失败）。
- 观测：`ai_llm_fallback_total{from,to,reason}`；trace `providerRuntime.primary / servedBy / fallbackReason`；每轮不粘滞，主 provider 恢复后下一次调用回到主。

### 3.4 checkpointer `AI_CHECKPOINTER`

| 值 | 行为 |
|---|---|
| 未设置 / `postgres`（**默认**） | 使用 PostgresSaver，跨重启/多实例共享状态；初始化失败或 `DATABASE_URL` 缺失 → ERROR + `memory-degraded` |
| `memory` | 显式使用 MemorySaver（仅测试/本地），启动 WARN，状态重启即丢 |

- 没有「静默降级到内存」的开关：降级必然带 ERROR 日志、`ai_checkpointer_degraded=1`、健康检查 `aiCheckpointerMode/aiCheckpointerDegraded`。
- 观测：`ai_checkpointer_write_failures_total`；trace `statePersisted`。
- 注意：`PostgresSaver.setup()` 会在首次启动时创建 checkpoint 表。若生产迁移策略要求表结构变更单独评审，接入前需确认数据库账号有建表权限或改用已迁移的表。

## 4. 已知限制 / 后续

- 所有指标为进程内计数，重启归零；多实例需由 Prometheus 聚合（指标名与标签已稳定，聚合侧无需改代码）。
- 生产环境默认值变更（注入 `enforce`）属于行为收紧，上线时按发布流程单独确认；本次不部署。
- grounding 从 `shadow` 灰度到 `enforce` 的验收数据（误降级率）在真实流量上采集，本记录只覆盖机制与开关可用性。
