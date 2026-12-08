# Design

## Context

见 proposal.md — Why。当前 `ConversationContextState` 已有 `slots` 字段并通过 LangGraph checkpoint 按 `threadId` 持久化，`formatContextSummary` 会把 `slots` 原样序列化进任务段；工具事实与用户抽取值共用同一 `slots` 命名空间。未提交的实验补丁只在 `context-state-utils.ts` 内做纯正则抽取，缺 schema、上限、清洗、同轮覆盖与观测。

约束：

- 不新增数据库表、不写入 `AiUserMemory`、不打开 `switches.memoryV2Enabled`。
- `task` 段在 `context-budget.ts` 中是预算保护段，不做常规裁剪，因此槽位体积必须自行设限。
- 通用闲聊、RAG、答案合成目前读取上一轮 `state.contextState`；ReAct 已读本轮 `nextContextState`。
- 改动只落在 api / admin-next / qa 脚本三层，不改 env、配置、workflow。

## Goals / Non-Goals

**Goals:**

- 槽位键与上限只有一个定义源，抽取、注入、调试、评测共用。
- 抽取结果可解释：同一句输入在单测中稳定得到同一组键值或空结果。
- 同轮抽取在四条回答路径都可见，且合成使用含工具事实的最新状态。
- 注入体积有界、内容清洗、语义标记为 data-only。
- 冲突、丢弃、截断可计数，且不记录槽位值。

**Non-Goals:**

- 不做 LLM 抽取、不做多语言、不做槽位 TTL 与时间衰减。
- 不做独立会话事实表、不合并长期记忆。
- 不做 checkpoint 清理（清空历史/注销遗留缺口）。
- 不在管理端提供槽位写入或回放入口。

## Decisions

### D1 抽取单位：句子 → 子句 → 肯定断言

按标点与连接词切子句；先判定子句是否为问句或纯否定，再匹配白名单模式。候选值统一经过“非空、非疑问词、非否定词、非纯标点、≤40 字符、清洗控制字符”校验。

替代方案：整句匹配（现补丁做法）会把含疑问词的陈述句整句丢弃；用 LLM 抽取则引入非确定性与外部依赖，与“确定性且可解释”的要求冲突。

### D2 命名空间：封闭白名单 + 冲突保护，不加前缀

`slot-schema.ts` 维护 `USER_FACT_SLOT_KEYS = ['codeword','friendBudget','recipient']`，工具键集合从 `tool-facts.ts` 导出复用，避免两处维护。用户值只写白名单键；命中工具键时保留工具值并记冲突。

替代方案：给用户键加 `user:` 前缀可彻底隔离，但会改变现有槽位读取方与工具事实的命名约定，且管理端与评测都需同步迁移；冲突概率低，白名单更小改动。

### D3 同轮可见：可选参数覆盖，不克隆整个 state

`buildGeneralChatContext` / `handleGeneralChat` / `prepareRagContext` / `handleRagQuery` 增加可选 `contextState` 参数，缺省回退 `state.contextState`；编排器在工具事实合并之后把 `nextContextState` 传入。合成器在合并点之后读取，不提前构造值对象。

替代方案：在抽取后立即改写 `state.contextState` 再让所有函数读 state；但编排器内多处基于旧 state 做分支，写入全局 state 会放大副作用，可选参数更局部。

### D4 注入上限：task 段仍有界

`formatContextSummary` 对 slots 施加键数（12）与字符（1,600）上限，按“用户事实 → 工具事实 → 其他”优先级保留；超限只写键名与截断标记。所有字符串值递归清洗控制字符与换行。slots 行带 data-only 说明头；空 slots 不输出。

替代方案：把 slots 移出 task 段交给常规裁剪；但 slots 正是要避免被裁掉的契约事实，移出会重新引入丢失风险。

### D5 生命周期：等于 thread 生命周期

槽位随 checkpoint 持久化，不做 TTL、不建表、不写长期记忆。新 thread 从空状态开始。取消语义作为唯一的删除入口。

替代方案：按时间衰减或按轮次过期；缺少可验证的衰减参数，且与“用户明确说过的契约事实要一直可用”冲突。

### D6 可观测：只记键名与计数

在 `metrics.ts` 注册抽取、丢弃、冲突、截断四个计数指标，维度只用键名、来源与枚举原因；编排器在抽取后与工具合并后各发一条结构化日志。

替代方案：记录槽位值便于排查；但槽位可能含用户隐私（收礼人姓名、暗号），与既有“指标不含敏感值”契约冲突。

### D7 管理端：后端计算 `slotSources`，前端只读分组

`inspectConversationState` 返回值增加 `slotSources: Record<string,'user'|'tool'|'other'>`，由 `slot-schema.ts` 计算；admin 页仅按该字段分组渲染，旧快照缺字段时全部归“其他”，不新增任何写入控件。

替代方案：前端维护一份键清单做分组；会与后端白名单漂移，且新增键时前端需同步发版。

### D8 实体纠正与事实纠正拆分

`detectCorrection` 结果区分“实体纠正”与“事实纠正”：实体纠正继续覆盖 `activeEntity`；事实纠正只写 `corrections` 与对应槽位，不改 `activeEntity`。判定依据是纠正对象是否命中白名单槽位键或数值型事实。

替代方案：保持现状并在下游过滤 `activeEntity`；会把“800”当作实体注入 ReAct 与合成，污染更隐蔽。

## Risks / Trade-offs

- **实体纠正行为回归** → 增加“预算不是 500，是 800”与“不是苹果手机，是包包”两条对照测试；若回归不可控，退回“事实纠正只跳过 activeEntity 赋值”的最小改法。
- **同轮可见改变 prompt 内容**，可能影响措辞与 token → 先完成抽取与注入加固，再改同轮覆盖；用 main / acceptance 档对比。
- **评测读 checkpoint 依赖 LangGraph 内部结构** → 优先走 admin 调试接口；回退 checkpoint 读取时在报告标注来源与局限，不可用时将该检查记为 null 而非失败。
- **无 TTL，旧事实持续注入** → 依赖显式取消与同键覆盖；时间衰减留待后续 change。
- **槽位上限截断可能丢掉后写入的键** → 按来源优先级保留，并在日志中记录被截断键名，便于运营判断。

## Migration Plan

1. 先合入 `slot-schema.ts` 与抽取/注入改造，槽位内容与现有补丁兼容，无需数据迁移。
2. 同轮可见改造随后合入；上线即生效，无开关。
3. 管理端 `slotSources` 对旧快照向后兼容，可独立发布。
4. 回滚策略：回退代码即可；checkpoint 中多出的槽位键对旧代码无副作用（旧代码只序列化 `slots`）。

## Open Questions

无。评测槽位断言的来源优先级（admin 接口优先、checkpoint 回退）已在设计中确定。
