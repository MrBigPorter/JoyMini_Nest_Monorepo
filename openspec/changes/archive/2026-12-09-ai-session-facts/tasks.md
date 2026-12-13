# Tasks

## 1. 槽位 schema 与白名单

- [x] 1.1 新增 `apps/api/src/client/ai-customer/graph/utils/slot-schema.ts`，定义 `USER_FACT_SLOT_KEYS = ['codeword','friendBudget','recipient']`、注入键数上限 12、注入字符上限 1600、值长度上限 40，并从 `tool-facts.ts` 复用工具键集合；验证 `slot-schema.spec.ts` 断言键集合与 `tool-facts.ts` 一致且上限常量为正数。 [Req: 会话事实必须与工具事实隔离]
- [x] 1.2 在 `tool-facts.ts` 导出工具事实键集合常量，删除两处重复维护的键清单；验证现有 `tool-facts` 相关测试仍通过。 [Req: 会话事实必须与工具事实隔离]

## 2. 抽取加固

- [x] 2.1 在 `context-state-utils.ts` 实现句子 → 子句 → 肯定断言的抽取流程，问句与纯否定不写入；验证 `context-state-utils.spec.ts` 覆盖“暗号是紫色小猫”“暗号是什么？”“暗号不是紫色小猫”三种输入。 [Req: 会话事实抽取必须确定性且可解释]
- [x] 2.2 实现“不是 A，是 B”取 B、金额数字归一化（`3000` / `1,000` / `三千` / `三千五`）与候选值统一清洗（控制字符、换行、纯标点、40 字符截断）；验证对应单测通过。 [Req: 会话事实抽取必须确定性且可解释]
- [x] 2.3 收礼人只从“送给”结构抽取，排除代词（你/我/他/您）与物流动作词（快递/外卖/货/餐/花）；验证“送给妈妈”命中、“送快递的到了”不命中。 [Req: 会话事实抽取必须确定性且可解释]
- [x] 2.4 支持显式取消（如“不要这个暗号了”删除 `codeword`）；验证取消后槽位不再包含该键。 [Req: 会话事实抽取必须确定性且可解释]
- [x] 2.5 拆分 `detectCorrection` 的实体纠正与事实纠正：实体纠正覆盖 `activeEntity`，事实纠正只写 `corrections` 与槽位；验证“预算不是 500，是 800”不改变 `activeEntity`、“不是苹果手机，是包包”把 `activeEntity` 设为包包。 [Req: 结构化对话状态必须跟踪纠正]
- [x] 2.6 `withUserSlots` 只写白名单键，命中工具键时保留工具值并累计冲突计数，返回不含值的诊断计数；验证“不同键共存”“同名冲突保留工具值”“白名单外不写入”三条单测通过。 [Req: 会话事实必须与工具事实隔离]
- [x] 2.7 验证槽位合并不修改入参、同一基线连续两次更新以后写为准，且不同 thread 的状态互不影响；在 `context-state-utils.spec.ts` 增加对应断言。 [Req: 会话事实写入必须并发安全]

## 3. 注入层

- [x] 3.1 改造 `context-manager.ts` 的 `formatContextSummary`：slots 行加 data-only 说明头，键数与字符超限时按“用户事实 → 工具事实 → 其他”保留并记录截断，空 slots 不输出；验证 `context-manager.spec.ts` 覆盖上限、空槽位与既有字段不变。 [Req: 会话事实注入必须受限且 data-only]
- [x] 3.2 对注入的槽位字符串值递归清洗控制字符与换行；验证含换行与控制字符的值在输出中被清洗。 [Req: 会话事实注入必须受限且 data-only]

## 4. 同轮可见

- [x] 4.1 给 `buildGeneralChatContext` / `handleGeneralChat` / `prepareRagContext` / `handleRagQuery` 增加可选 `contextState` 参数，缺省回退 `state.contextState`；验证 `direct-handlers.spec.ts` 断言传入状态优先。 [Req: 会话事实必须在本轮所有回答路径可见]
- [x] 4.2 编排器在抽取后与工具事实合并后，把 `nextContextState` 传给通用闲聊、RAG 与答案合成调用点（含工具事实合并之后的合成读取）；验证 `orchestrator.node.spec.ts` 断言本轮槽位出现在四条路径、合成状态包含本轮工具事实。 [Req: 会话事实必须在本轮所有回答路径可见]
- [x] 4.3 覆盖澄清、转人工、空 labels 等早退路径，确保仍返回 `nextContextState`；验证 `orchestrator.node.spec.ts` 中早退用例断言状态更新。 [Req: 会话事实必须在本轮所有回答路径可见]

## 5. 可观测

- [x] 5.1 在 `apps/api/src/common/metrics/metrics.ts` 注册 `ai_session_fact_extracted_total`、`ai_session_fact_dropped_total`、`ai_session_fact_conflict_total`、`ai_session_fact_truncated_total`，维度仅键名、来源与枚举原因；验证指标注册单测或类型检查通过。 [Req: 会话事实必须可观测且不泄值]
- [x] 5.2 编排器在抽取后与工具事实合并后各发一条结构化日志，只含键名、计数、来源与枚举；验证日志参数中不出现槽位值（用单测 spy 断言）。 [Req: 会话事实必须可观测且不泄值]

## 6. 管理端只读分类

- [x] 6.1 `inspectConversationState` 返回值增加只读 `slotSources: Record<string,'user'|'tool'|'other'>`，同步 `ConversationDebugSnapshot` 与 admin `types.ts`；验证后端 `ai-customer.service.spec.ts` 断言分类结果。 [Req: 上下文槽位必须按来源只读分类]
- [x] 6.2 `/ai-ops/context` 页按 `slotSources` 分“会话事实 / 工具事实 / 其他”三组展示，旧快照缺字段时全部归“其他”，不新增写入控件；验证 `AiContext.test.tsx` 覆盖三类分组、未知键与旧快照回退。 [Req: 上下文槽位必须按来源只读分类]

## 7. 评测

- [x] 7.1 `qa/scripts/long-conversation.mjs` 增加 `readContextState(threadId)`：优先 admin 调试接口，回退动态 import checkpoint 读取，都不可用时标记 `slotSource: 'unavailable'` 且不阻塞；验证 `--dry-run` 可完成且报告含来源字段。 [Req: 会话事实必须可观测且不泄值]
- [x] 7.2 每个探针增加 `slotHasFact` / `slotKeys`（只记键名），新增 `checks.sessionFactsStable`（不可用时为 null 且不纳入门禁）；验证报告 JSON 不含槽位值。 [Req: 会话事实抽取必须确定性且可解释]
- [x] 7.3 更新 `qa/README.md` 说明槽位断言来源与局限；验证文档中的命令可照原样执行。 [Req: 会话事实必须可观测且不泄值]

## 8. 集成验证

- [x] 8.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与 `yarn workspace @lucky/admin-next tsc --noEmit --pretty`，确认 0 错误。 [Req: 会话事实必须在本轮所有回答路径可见]
- [x] 8.2 运行目标后端测试（context-state-utils / slot-schema / context-manager / direct-handlers / orchestrator.node）与管理端 `AiContext.test.tsx`，确认全 PASS。 [Req: 上下文槽位必须按来源只读分类]
- [x] 8.3 在 DeepSeek 低谷时段运行 `--tier=main` 与 `--tier=acceptance`，确认 main 15/15 且 `sessionFactsStable=true`、acceptance 的 near / memory / 泄漏 / 任务链不退化、报告不含槽位值。 [Req: 会话事实抽取必须确定性且可解释]

## Workflow follow-up

- 实现与验证通过后，经用户确认再运行 `openspec archive ai-session-facts`，将 delta 同步进主 spec。
- 本 change 不提交、不推送、不部署，是否进入 PR 由用户另行决定。
