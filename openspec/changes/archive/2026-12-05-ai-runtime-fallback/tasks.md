# Tasks

## 1. 模型提供方回退 [Req: 模型提供方故障必须自动降级且可观测]

- [x] 1.1 在 LLM 工厂新增备用 provider 配置解析与 `createLlmWithFallback` 包装（超时/429/5xx/网络错误切换，参数与鉴权类 4xx 不切换），验证：新增单测覆盖可重试分类、主 5xx 切备用、主超时切备用、全部失败、主恢复后回到主
- [x] 1.2 把回退包装接入聊天链路所有模型创建点（agent、intent router、orchestrator、multi-intent、result utils），验证：`yarn workspace @lucky/api tsc --noEmit --pretty` 通过，相关既有 spec 全绿
- [x] 1.3 每轮记录 `providerRuntime { primary, servedBy, fallbackReason }` 并写入 trace metadata，登记 `ai_llm_fallback_total` 指标，验证：单测断言 metadata 字段与指标计数，未配置备用 provider 时行为不变

## 2. 推理迭代触顶 [Req: 推理迭代必须受限并如实标注]

- [x] 2.1 `runAgentLoop` 在达到 `MAX_ITERATIONS` 且仍有未完成工具调用时置 `maxIterationsReached=true` 并随结果返回，验证：单测把上限调低后断言标记为 true、正常结束为 false
- [x] 2.2 orchestrator 输出态与 trace metadata 带上触顶标记，触顶且无最终文本时追加固定说明，验证：单测断言状态字段、用户可见说明与 `ai_agent_max_iterations_total` 计数

## 3. checkpointer fail-loud [Req: 会话状态可从持久化存储重建]

- [x] 3.1 `createCheckpointer` 返回 `{ saver, mode }`，初始化失败或 `DATABASE_URL` 缺失时打 ERROR、登记 `ai_checkpointer_degraded` gauge 并记录 `memory-degraded` 状态，验证：单测覆盖数据库缺失、`setup()` 抛错、显式 `AI_CHECKPOINTER=memory` 三种路径的日志级别与状态
- [x] 3.2 用代理包住 saver 的写入方法，写失败时登记 `ai_checkpointer_write_failures_total`、打 ERROR，并把该轮 trace 标为 `statePersisted=false`，验证：单测注入写失败后断言指标、日志与 trace 标记
- [x] 3.3 健康检查/运行状态接口暴露 checkpointer 当前模式与降级标记，验证：单测或接口测试断言 `postgres` / `memory` / `memory-degraded` 三态可见

## 4. 依据门禁模式语义 [Req: 事实性回答必须有可追溯的依据]

- [x] 4.1 trace metadata 稳定输出 `groundingGate.mode` 与 `wouldBlock`，登记 `ai_grounding_gate_decisions_total{decision,mode}`，验证：单测覆盖 shadow 只记录、enforce 拦截、非法值回落 shadow 并告警
- [x] 4.2 补齐模式切换的回归测试（env 从 enforce 切回 shadow 后不再拦截、依据分型不变），验证：新增/更新单测通过，默认模式仍为 shadow

## 5. 注入检测默认开启 [Req: 输入侧必须识别注入意图]

- [x] 5.1 `injectionDetectionMode()` 缺省改为 `enforce`，显式 `log`/`off` 启动时打 WARN，验证：更新现有单测覆盖默认值、显式关闭、旧变量兼容映射
- [x] 5.2 命中时登记 `ai_injection_detected_total{type,mode}` 并保持日志不含原文，验证：单测断言指标标签与日志脱敏

## 6. 故障演练与整体验证

- [x] 6.1 四项本地故障演练：主 provider 5xx/超时切备用、全部 provider 失败兜底、checkpointer 初始化失败高声告警、工具循环触顶标注；验证：演练脚本或集成测试全部通过并记录结果
- [x] 6.2 全量检查：`yarn workspace @lucky/api tsc --noEmit --pretty`、相关 jest 套件、`openspec validate "ai-runtime-fallback" --strict` 全部通过
- [x] 6.3 在 change 目录记录演练结果与回退开关清单（注入/门禁/提供方回退各自的 env 与预期表现），验证：文档存在且命令/开关与实际代码一致

## Workflow follow-up

- 全部任务完成后走代码评审并归档 change，归档前保持生产部署暂缓（5 个 MVP 收口后统一部署）。
