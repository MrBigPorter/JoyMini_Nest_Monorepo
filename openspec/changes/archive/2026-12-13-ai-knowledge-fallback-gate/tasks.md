# Tasks

## 1. 判据收敛（knowledge-fallback）

- [x] 1.1 将 `shouldConsultKnowledge` 改为只按意图判定（consultable 集合不变），`INFORMATIONAL` 仅保留给低分回落闲聊与拒答识别；补单测覆盖 8 个 consultable 意图、general 与未知意图。验证：`knowledge-fallback.spec.ts` 通过，且无其他调用点仍传 `userInput`。[Req: 信息类问题必须触发知识库检索]
- [x] 1.2 将 `shouldUseKnowledgeFallback` 的前置信息题判断移除，改为「输出全部为拒绝/无信息话术」；补单测：拒答 + 非信息题 → true，正常工具事实 → false。验证：对应单测通过。[Req: 知识兜底必须按依据分型采用]

## 2. 预取时机与 ask 分支（orchestrator）

- [x] 2.1 把唯一的 `ragPrefetch` 启动点前移到多意图裁决之前，条件为 consultable 意图、无 `pendingConfirm`、检索服务可用；普通路径与 ask 分支共用同一 promise。验证：单测断言裁决前已发起检索，且普通路径不重复发起。[Req: 信息类问题必须触发知识库检索]
- [x] 2.2 ask 分支有界等待预取：命中达阈值时用 `handleRagQuery({ prefetchedResults })` 生成知识答案并把澄清句追加为第二段；未命中或超时保持现有反问返回。验证：两条单测分别断言「有答案 + 澄清」「仅澄清」。[Req: 模糊澄清前必须先用已命中知识作答]
- [x] 2.3 `executionOrder` 含 `rag` 时把 `prefetchedResults` 传给 `handleRagQuery`，避免二次检索。验证：单测断言同一轮检索服务只被调用一次。[Req: 信息类问题必须触发知识库检索]
- [x] 2.4 审计每条提前返回路径的 `retrievalMeta`，按分支写入 `pending_confirm`、`general_chat`、`service_unavailable`、`service_error`，移除默认 `not_informational` 兜底。验证：单测枚举四种跳过原因，`attempted=false` 时 `skipReason` 均非空。[Req: 检索跳过必须可观测]

## 3. 合成采用规则（orchestrator）

- [x] 3.1 合成阶段显式区分「有工具事实 → KB 追加」与「拒绝话术/Agent 报错 → KB 替换」；Agent 报错归入无事实。验证：单测覆盖工具事实 + KB 并存、拒绝话术替换、全部 Agent 报错时用 KB，且工具事实不被覆盖。[Req: 知识兜底必须按依据分型采用]
- [x] 3.2 更新 `orchestrator.node.spec.ts` 中受预取时机与调用次数影响的既有断言，确保原有场景仍通过。验证：`orchestrator.node.spec.ts` 与 `direct-handlers.spec.ts` 全绿。

## 4. 集成验证

- [x] 4.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与本次涉及的单测。验证：命令退出码 0，无新增类型错误。
- [x] 4.2 用 `node tools/eval/e2e/benchmark.mjs` 重跑 landing-50，按 `answer-key.md` 重新逐题判分并跑 `score.mjs`。验证：15 道路由失败出现知识库内容；旧 20 题子集 ≥10/16；负样本 ≥9/10；输出新数字与 Wilson CI。
- [x] 4.3 对比基线（知识题 20/40 = 50%，负样本 9/10）并把结果写入 `tools/eval/benchmarks/landing-50/README.md`。验证：README 同时记录基线、本轮数字与失败分类，且 CI 未被省略。[Req: 信息类问题必须触发知识库检索]

## Workflow follow-up

- 评审通过后按项目流程归档 change，并同步 delta spec 到主 spec。
- 达标后按单独的部署审批执行生产上线与 smoke；本 change 不预授权部署。
