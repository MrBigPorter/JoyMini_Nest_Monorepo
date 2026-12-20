# Design

## 分层改动

1. **检索元数据**
   - `groupByDocument` 记录 `matchedChunkIds`；`assembleGroupContent` / `restoreSection` 返回内容是否来自整节全文，整节时把 `headingPath` 写入 `includedSections`。
   - 语义/词面扩展把实际接受章节并入 `includedSections`，省略章节不写入。
2. **上下文交付对齐**
   - `buildRagDocumentsDetailed` 返回文本与每个未被截断结果对应的交付 hit；`prepareRagContext` 在 `fitTextSegments` 截断 turn 段时清空交付 hit，避免计划要求提示词中看不到的事实。
3. **事实计划与筛选**
   - `selectAnswerPlanFacts` 支持 `chunkIds` 与任意结果形态的 `includedSections`：完整章节按 `sourceSectionPath` 匹配，部分章节按 `sourceChunkId` 匹配；broad 空 `includedSections` 仍表示全文档。
   - 新增 `AnswerPlanRelevanceFilterService`，复用 `CoverageGateService` 的 LLM 配置、短别名、严格 JSON 解析与失败分类模式。只输入用户问题与候选事实（按 `sourceSectionPath` 分组展示，提示词要求覆盖步骤/替代入口、表格行列、状态/结果分支、时效/通知/保证/补救与升级渠道；保证/真实性类问题同时包含保证声明本身及违约后果），temperature 0。候选上限 200 仅保护筛选器请求体，**不设选中事实条数上限**；筛选输出 `{"core":[...],"supporting":[...]}` 章节短别名并保留优先级；无效输出或空选择最多重试一次，重试仍失败则降级。
   - 计划只包含筛选选中的事实，不做同章节确定性补全（避免把同章节无关 FAQ/时间表拖入必答计划，导致覆盖闸门 fail-closed）；并列分支由筛选提示词约束。
   - 容量由现有 RAG 上下文 token 预算推导，不按事实条数截断或跳过计划：
     `effective = inputTokenBudget - safetyMargin`；`basePrompt = 无计划 RAG system prompt + 问题 + 语言指令`；`nonTurn = task + min(memory, memoryBudget) + min(summary, summaryBudget)`；`planBudget = max(0, effective - basePrompt - nonTurn - segmentBudgets.turn)`。
   - `AnswerPlanService.planForQuestion` 接收 `planTokenBudget`，按 token 确定性装入：全部 `core` 必进（候选顺序），再按候选顺序装入 `supporting` 直到下一个会超预算；未装入的 supporting 不进入计划、也不被覆盖闸门要求。`core` 单独超预算时不丢事实、不返回 null，标记 `coreOverflow`，生成层按章节/事实切成每批 ≤ `planBudget` 的批次逐批生成草稿后再合并，覆盖闸门仍针对完整 core 计划运行。
   - 计划文本计入上下文预算：`planTokensUsed / planTokenBudget / planDroppedSupportingFacts / planOverflowBatches` 写入 `context.budget` 报告；生成前按 `availableForDocsAndPlan - maxPlanCallTokens` 重算文档段预算。
   - 回答提示词要求所有标记（步骤/替代入口、表格行列、结果分支、时效/通知/保证/补救、升级渠道）逐项覆盖。
   - `AnswerPlanService.planForQuestion` 接受可选筛选器；筛选模型超时/限流/不可用、畸形输出或空选择仍返回 null 并记录日志，调用方沿用旧 RAG prompt 且不调用闸门；容量不足不再属于筛选失败。
4. **覆盖校验语义等价**
   - `CoverageGateService` 校验器提示词明确：语义等价、同义改写、翻译或等价状态/结果名称均视为已覆盖；不同章节/文档中表达同一规则的重复事实，回答覆盖任一表述即同时满足；缺失独立条件或结论时仍判未覆盖。补写/重查/fail-closed 状态机与 `coverage-check-v1` 不变。
5. **编排与开关**
   - `AiCustomerService` 用同一 `llmConfig` 实例化筛选器，经 `buildCustomerGraph → createOrchestratorNode → handleRagQuery` 传递；仅在总开关开启时注入。
   - 不改变 `buildRagPrompt(plan)`、`CoverageGateService.enforce` 与 `answerPlan` trace 元数据字段。

## 失败与边界

- 多实例：无内存状态；每次读取激活版本 ready 事实集，planId 可复现。
- 外部依赖失败：筛选器超时/限流/不可用直接降级，畸形或空选择重试一次后仍失败降级为无计划（旧 prompt），不 fail-closed；已有闸门失败语义不变。
- 回滚：关闭 `switches.answerFactContractEnabled` 即回到旧链路，无 schema/迁移/配置写入。
- 容量：不因事实条数拒绝或跳过计划；计划 token 预算完全由现有 RAG 上下文分段预算推导，core 溢出走分批生成+合并，合并失败仍由覆盖闸门 fail-closed。
- 截断：只对完整交付且未被截断的结果规划事实。
