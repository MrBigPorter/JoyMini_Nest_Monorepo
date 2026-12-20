# Design

## 分层改动

1. **检索元数据**
   - `groupByDocument` 记录 `matchedChunkIds`；`assembleGroupContent` / `restoreSection` 返回内容是否来自整节全文，整节时把 `headingPath` 写入 `includedSections`。
   - 语义/词面扩展把实际接受章节并入 `includedSections`，省略章节不写入。
2. **上下文交付对齐**
   - `buildRagDocumentsDetailed` 返回文本与每个未被截断结果对应的交付 hit；`prepareRagContext` 在 `fitTextSegments` 截断 turn 段时清空交付 hit，避免计划要求提示词中看不到的事实。
3. **事实计划与筛选（窄必答 + 宽证据）**
   - `selectAnswerPlanFacts` 支持 `chunkIds` 与任意结果形态的 `includedSections`：完整章节按 `sourceSectionPath` 匹配，部分章节按 `sourceChunkId` 匹配；broad 空 `includedSections` 仍表示全文档。
   - `AnswerPlanRelevanceFilterService`（`answer-plan-filter-v4`）只输入用户问题与候选事实（按 `sourceSectionPath` 分组展示，事实短别名 `F1..Fn`，不暴露内部 `factId` 与评测字段），temperature 0。候选上限 200 仅保护请求体，不设选中事实条数上限。
   - 筛选输出事实级 `{"required":["F1","F3"],"supporting":["F2"]}`：required 是删掉后答案不完整或误导的事实（直接规则/步骤/渠道/费用/时限/资格/结果分支/例外/约束）；supporting 是同主题背景、定义、其他活动、通用 FAQ、未询问边界，仅作可选证据。提示词按事实级执行主题边界：客服渠道任一被询问时电话/in-app chat/email 并必答；活动按「该活动的完整机制」判 required（含与优惠券/金币/闪购的结算组合），不因活动名不同（如 Flash Sale）把同一机制的事实降为 supporting；退款/退货/正品/隐私/KYC 等按询问面判 required。明确禁止因同章节或主文档自动整章设为 required。严格 JSON 解析：required/supporting 必须同时为数组、别名仅来自候选且不重复不重叠、required 非空；空 required 或畸形各最多重试一次，仍失败降级为无计划，不注入全量候选。
   - `AnswerPlanService` 只把 required 事实按候选顺序装入 `AnswerPlan.facts/factIds`；supporting 仅记入 `budget.supportingFactIds/supportingFactCount`，不进入计划、提示词必答要求或覆盖闸门。required 永不因 token 预算丢弃；`requiredOverflow = planTokenBudget !== undefined && requiredTokens > planTokenBudget` 交生成层分批。
   - 容量由现有 RAG 上下文 token 预算推导：
     `effective = inputTokenBudget - safetyMargin`；`basePrompt = 无计划 RAG system prompt + 问题 + 语言指令`；`nonTurn = task + min(memory, memoryBudget) + min(summary, summaryBudget)`；`availableForDocsAndPlan = max(0, effective - basePrompt - nonTurn)`；`planTokenBudget = availableForDocsAndPlan`（不再先扣固定 `segmentBudgets.turn` 文档下限）。
   - 生成层（`direct-handlers.ts`）：`maxPlanCallTokens` 取单次或分批中最大 required 计划 token，`docsBudget = max(0, availableForDocsAndPlan - maxPlanCallTokens)`；初始文档 token 超出 `docsBudget` 时按现有 `prepareRagContext(..., { turnTokenBudget: docsBudget })` 重建文档段。计划候选只来自初始交付 hit，不因重建文档补造事实。
   - required 渲染 token 超过 `planTokenBudget` 时，用 `splitAnswerPlanFactsByTokenBudget` 按章节优先、单节超限再拆事实切成每批 ≤ 预算的批次，以现有 `RAG_PLAN_BATCH_CONCURRENCY` 有界并发生成草稿，再合并为统一回答；覆盖闸门校验完整 required 计划。
   - 上下文预算报告与 `context.budget` 日志记录 `planTokenBudget / planTokensUsed / planRequiredFactCount / planSupportingFactCount / planRequiredOverflow / planOverflowBatches`；不再记录 `planDroppedSupportingFacts`。
   - `AnswerPlanService.planForQuestion` 的筛选降级语义不变：超时/限流/不可用/畸形/空 required 或无效成员仍返回 null，调用方沿用旧 RAG prompt 且不调用闸门。
4. **覆盖校验与有界补写**
   - 校验器提示词保持 `coverage-check-v1`：语义等价、同义改写、翻译、等价状态/结果名称、跨章节重复事实覆盖任一表述均视为已覆盖；缺失独立条件或结论仍判未覆盖。
   - `CoverageGateService.enforce` 改为有界循环：首次校验 → 缺项时最多 `COVERAGE_MAX_REPAIR_ATTEMPTS = 2` 次补写，每次只补当前缺失事实并基于上一版回答，补写后立即重新校验；第 1/2 轮补齐分别记 `repaired` 且 `repairAttempts` 为 1/2；达到上限仍缺项返回 `degraded_missing_facts`、`published=false`、`repairAttempts=2`。校验依赖失败（超时/限流/不可用/畸形输出）保持原 fail-closed 分类与对应 `degraded_checker_*` 状态，记录已发生的 `repairAttempts`。
5. **编排与开关**
   - `AiCustomerService` 用同一 `llmConfig` 实例化筛选器，经 `buildCustomerGraph → createOrchestratorNode → handleRagQuery/generateKnowledgeAnswer` 传递；仅在总开关 `switches.answerFactContractEnabled` 开启时注入。
   - `orchestrator.node.ts` 的工具补充路径（`keepAgentOutputs`，工具事实已可回答、仅追加知识）不传入 `answerPlanService / answerPlanRelevanceFilter / coverageGateService`，不运行计划/筛选/闸门；无可用工具事实的 KB 替换路径仍传入完整契约服务。补充失败只撤下补充内容，保留工具回答且不转人工。
   - 不修改 `coverage-check-v1`、`RAG_MERGE_PROMPT` 合并语义、trace 元数据字段、schema、env 或评测指标族。

## 失败与边界

- 多实例：无内存状态；每次读取激活版本 ready 事实集，planId 可复现。
- 外部依赖失败：筛选器超时/限流/不可用直接降级；畸形或 required 为空重试一次后仍失败降级为无计划（旧 prompt），不 fail-closed；覆盖校验依赖失败维持 fail-closed 分类，不发布假通过。
- 回滚：关闭 `switches.answerFactContractEnabled` 即回到旧链路，无 schema/迁移/配置写入。
- 容量：不因事实条数拒绝或跳过计划；required 永不丢弃，超预算走分批生成+合并，文档使用共享预算剩余部分；supporting 不占必答预算也不被闸门要求。
- 截断：只对完整交付且未被截断的结果规划事实。
