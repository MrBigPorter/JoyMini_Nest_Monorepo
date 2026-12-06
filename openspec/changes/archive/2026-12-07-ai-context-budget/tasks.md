# Tasks

## 1. 预算基础设施

- [x] 1.1 在 `graph/constants.ts` 增加分段预算与四条路径的预算档位常量，删除已无引用的 `MAX_CONTEXT_MESSAGES` 并修正相关注释；验证 `rg "MAX_CONTEXT_MESSAGES" apps/api/src` 无结果，`yarn workspace @lucky/api tsc --noEmit --pretty` 通过。[Req: 上下文按 token 预算裁剪]
- [x] 1.2 在 `context-manager.ts` 增加 `safeEstimateTokens` 与分段估算函数，覆盖循环引用、非字符串、NaN/Infinity 的保守回退；补单测验证正常估算、异常回退和结果始终为有限值。[Req: 上下文按 token 预算裁剪]
- [x] 1.3 新增 `graph/utils/context-budget.ts`，实现消息型 `assembleAgentContext` 与文本型 `fitTextSegments`，统一保护项、裁剪顺序和截断标记；补单测验证最旧组先裁、最近 6 条与工具对不拆、保护项超预算时继续本轮。[Req: 上下文按 token 预算裁剪]
- [x] 1.4 实现工具结果与 RAG chunk 的单条截断函数，按句子/换行边界切并保留来源与 `…[truncated]` 标记；补单测验证无边界时硬切、空结果不产生占位内容。[Req: 上下文按 token 预算裁剪]
- [x] 1.5 在 `common/metrics/metrics.ts` 注册上下文预算指标，并新增一个结构化日志辅助函数，只输出分段计数、裁剪数、路径与降级标志；补单测验证指标计数增加且日志不含消息正文。[Req: 上下文预算必须可观测]

## 2. ReAct 路径接入

- [x] 2.1 改造 `runStandardAgent`：先估算 system、工具定义和注入消息，把剩余预算交给历史裁剪，并把分段报告随执行结果返回；补单测验证总估算不超过输入预算，system、动作上下文、最近消息和工具对保持不变。[Req: 上下文按 token 预算裁剪]
- [x] 2.2 覆盖 ReAct 的降级与超限场景：估算器抛错时回退保守估算并继续，保护项本身超预算时记录超限指标并继续；补单测断言两种场景都不抛错、回答流程继续。[Req: 上下文按 token 预算裁剪]
- [x] 2.3 在 ReAct 每轮组装完成后上报分段指标与结构化日志；补单测验证 `path=react` 的指标与日志各出现一次，且日志字段不含正文。[Req: 上下文预算必须可观测]

## 3. 其余三条回答路径

- [x] 3.1 改造 `handleGeneralChat`：记忆、结构化摘要和最近历史分别按文本段估算与截断后再拼接；补单测验证历史为空、只有记忆、超预算三种输入均不超段预算。[Req: 上下文按 token 预算裁剪]
- [x] 3.2 改造 `handleRagQuery`：按 topK 计算单条 chunk 上限并截断，总量受 RAG 段预算约束，空结果走既有 fallback 且不填充占位文档；补单测验证超长 chunk 被截断、来源字段保留、空结果行为不变。[Req: 上下文按 token 预算裁剪]
- [x] 3.3 改造 `synthesizeAnswers`：为单个 Agent 输出设置上限并对合计做预算裁剪，截断时保留标注；补单测验证多路输出超限时总量受控且单路不被整条丢弃。[Req: 上下文按 token 预算裁剪]
- [x] 3.4 补一条跨路径一致性测试：四条路径都调用同一组装器/估算器，同一份输入得到相同的分段估算与保护集合；测试同时断言各路径上报了对应的 `path` 标签。[Req: 上下文按 token 预算裁剪] [Req: 上下文预算必须可观测]

## 4. 观测验证

- [x] 4.1 增加指标渲染冒烟测试：模拟一轮预算上报后调用 `renderMetrics()`，验证六个新指标名与对应 series 出现。[Req: 上下文预算必须可观测]
- [x] 4.2 增加日志隐私测试：捕获结构化日志，验证只有 `context.budget` 事件、分段计数、裁剪组数、释放 token 数和路径，不含用户输入或消息内容。[Req: 上下文预算必须可观测]

## 5. 收尾验证

- [x] 5.1 运行本次涉及的单测（`context-manager.spec.ts`、新增 `context-budget.spec.ts`、`agent-factory.action-context.spec.ts` 及三条 direct handler 相关 spec），全部通过。[Req: 上下文按 token 预算裁剪]
- [x] 5.2 运行 `yarn workspace @lucky/api tsc --noEmit --pretty`，确认无类型错误；再运行一次上下文相关测试确认无回归。[Req: 上下文按 token 预算裁剪] [Req: 上下文预算必须可观测]

## Workflow follow-up

- 实现与本地验证完成后，按项目流程运行 code review，再归档本 change。
