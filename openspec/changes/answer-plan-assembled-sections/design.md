# Design

## 分层改动

1. **检索元数据**
   - `groupByDocument` 记录 `matchedChunkIds`；`assembleGroupContent` / `restoreSection` 返回内容是否来自整节全文，整节时把 `headingPath` 写入 `includedSections`。
   - 语义/词面扩展把实际接受章节并入 `includedSections`，省略章节不写入。
2. **上下文交付对齐**
   - `buildRagDocumentsDetailed` 返回文本与每个未被截断结果对应的交付 hit；`prepareRagContext` 在 `fitTextSegments` 截断 turn 段时清空交付 hit，避免计划要求提示词中看不到的事实。
3. **事实计划与筛选**
   - `selectAnswerPlanFacts` 支持 `chunkIds` 与任意结果形态的 `includedSections`：完整章节按 `sourceSectionPath` 匹配，部分章节按 `sourceChunkId` 匹配；broad 空 `includedSections` 仍表示全文档。
   - 新增 `AnswerPlanRelevanceFilterService`，复用 `CoverageGateService` 的 LLM 配置、短别名、严格 JSON 解析与失败分类模式。只输入用户问题与候选事实，temperature 0，畸形输出最多重试一次；候选/选中数量设上限。
   - `AnswerPlanService.planForQuestion` 接受可选筛选器；筛选失败返回 null 并记录日志，调用方沿用旧 RAG prompt 且不调用闸门。
4. **编排与开关**
   - `AiCustomerService` 用同一 `llmConfig` 实例化筛选器，经 `buildCustomerGraph → createOrchestratorNode → handleRagQuery` 传递；仅在总开关开启时注入。
   - 不改变 `buildRagPrompt(plan)`、`CoverageGateService.enforce` 与 `answerPlan` trace 元数据字段。

## 失败与边界

- 多实例：无内存状态；每次读取激活版本 ready 事实集，planId 可复现。
- 外部依赖失败：筛选器超时/限流/不可用/畸形/空选择均降级为无计划（旧 prompt），不 fail-closed；已有闸门失败语义不变。
- 回滚：关闭 `switches.answerFactContractEnabled` 即回到旧链路，无 schema/迁移/配置写入。
- 截断：只对完整交付且未被截断的结果规划事实。
