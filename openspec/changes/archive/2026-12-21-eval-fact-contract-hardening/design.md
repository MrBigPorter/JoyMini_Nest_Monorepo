# Design

## Context

见 `proposal.md` 的 Why。当前实现约束：

- `requiredFacts` 以 JSON 存在 `AiEvalCase.requiredFacts` 与数据集版本快照中（`eval-dataset-version.service.ts`），无需新增数据库表。
- 现有校验 `validateRequiredFacts` 只检查数组、字段类型、`factId` 唯一、至少一条来源，不检查事实是否必需、来源是否精确、分块/章节是否存在。发布路径对名称以 `e2e:` 开头的数据集按名称隐式跳过校验。
- 知识库真源：`KnowledgeDocument` 有 `docId`、`activeVersion`（整数）与 `deletedAt`；`KnowledgeDocumentVersion` 按 `(documentId, version)` 唯一，`id` 即 `documentVersionId`；`DocumentChunk` 按 `documentId + documentVersion` 存分块，带 `headingPath`。`docKey` 对应文档的 `docId`。
- 判官输入规范停在 v8，提示词 `correctness-v4`，内置 `rag-answer-correctness` v4；指标族为 `answer_accuracy-v5` / 指标规范版本 7。最近报告元数据曾出现 `judgePromptVersion: correctness-v3`、`judgeSpecVersion: v7` 与 `metricSpecVersion: 6` 的漂移，需要版本写入与一致性校验共用同一运行上下文。
- 2026-12-19 15 条只读审计发现 7/15 用例含可选/相邻事实被标为必需（至少 13/52 条约 25%）、1/15 知识库不支持、3/15 来源章节/分块错误、5/15 仅 `docKey` 来源。问题在于契约缺少可执行约束，而非判官执行偏差。

## Goals / Non-Goals

**Goals:**

- 事实等级与精确来源成为发布前确定性约束，不依赖判官临场猜测。
- 判官与指标只把 `must_have` 当放行条件；`supporting` 覆盖只做诊断，不制造假失败。
- 旧数据集版本、旧判官/映射、旧指标族与旧运行保持只读可解释；新口径版本化并可并行。
- 契约差异、版本组合与知识库来源过期在运行、报告、基线、审计中可见且可阻断。

**Non-Goals:**

- 不改检索、意图路由、回答生成提示词、工具调用、确认卡与模型选择。
- 不重写知识库文档，不自动修改/发布数据集用例，不直接把旧事实默认升级为 `must_have`。
- 不在发布事务里调用 LLM；发布闸门只做确定性校验。
- 不预留或引入新数据库表；不改 env、nginx、部署配置。

## Decisions

### D1. `requiredFacts` 契约 v2 与版本判定

结构升级为 `CASE_REQUIRED_FACTS_V2`：

```ts
interface EvalRequiredFactV2 {
  factId: string;
  factText: string;
  essentiality: 'must_have' | 'supporting';
  sourceRefs: Array<{
    documentVersionId?: string;
    docKey?: string;
    chunkId?: string;
    sectionPath?: string;
  }>;
}
```

规则：

- 每条事实必须有合法 `essentiality`；每个用例至少一条 `must_have`。
- `must_have` 必须至少有一条来源同时包含 `documentVersionId`、`docKey`、`chunkId`、`sectionPath` 四个非空字段。
- `supporting` 沿用结构校验（至少一条非空来源），若填写精确字段则在提供时同样校验可解析；不要求四项齐全。
- 未知字段继续拒绝；数量/长度上限沿用现有常量，避免无界输入。
- **契约版本派生**：知识用例的每条 `requiredFacts` 条目都有合法 `essentiality` 且至少一条 `must_have` 时为 `required_facts_v2`；否则该版本为 `legacy_v1`。数据集版本中只要存在任一 `legacy_v1` 知识用例，整个版本按 `legacy_v1` 记录；新发布非豁免版本不允许混合/legacy。
- **指纹兼容**：`canonicalRequiredFacts`（v1）的字段集合与输出保持不变，确保历史版本哈希与 `requiredFacts` 指纹不漂移。新增 `canonicalRequiredFactsV2`：包含 `essentiality`，来源字段 trim，`sourceRefs` 按 `(documentVersionId, docKey, chunkId, sectionPath)` 稳定排序；事实顺序保持输入顺序但指纹按 `factId` 排序键汇总。仅对 v2 事实使用 v2 规范，历史 `legacy_v1` 走旧函数。

备选方案：新增独立 `requiredFactsV2` 列/表（需要迁移且双读复杂）；在运行时推断 `essentiality`（把契约错误再次留给模型）。均不采用。

### D2. 确定性发布闸门与来源解析

将现有 `assertKnowledgeCasesHaveRequiredFacts` 拆成两层：

1. **纯结构校验**（`required-facts.ts`）：`validateRequiredFacts` 增加 v2 结构错误（缺 `essentiality`、非法值、无 `must_have`、`must_have` 精确字段不齐、`expectedDocIds` 为空/越界等可静态判断的部分）。
2. **知识库解析校验**（发布事务内的新服务/方法，使用同一 `tx`）：批量解析来源，禁止逐条查询。

解析算法（对每个知识用例的所有事实，先收集集合再批量查询）：

- 收集所有引用的 `documentVersionId`、`chunkId`、`docKey`；查询 `KnowledgeDocumentVersion`（含 `document`）与 `DocumentChunk`、`KnowledgeDocument`（过滤 `deletedAt = null`、`isActive = true`）。
- `expectedDocIds` MUST 非空；每条 `must_have` 来源的 `docKey` MUST 位于 `expectedDocIds`。
- `docKey` 解析为 `KnowledgeDocument.docId`，且文档必须存在且启用；`documentVersionId` 必须解析到同一文档的版本行，且版本行的 `version === document.activeVersion`（指向旧版本视为过期/不匹配）。
- `chunkId` 必须解析到 `DocumentChunk`，其 `documentId` 与文档一致、`documentVersion === document.activeVersion`；`sectionPath` 与 `chunk.headingPath` 经 trim + 空白折叠后必须一致；`headingPath` 为空的旧分块不能作为精确来源。
- `supporting` 若携带任一项精确字段，按同样解析；仅 `docKey` 等非精确来源只要求结构合法。
- 所有问题收集为 `{ caseId, factId?, field, path, code, reason }`，沿用 `BadRequestException` 的 `issues` 字段与消息截断策略；同一用例/来源的多个错误一次返回，便于人工修复。
- 解析用集合查询按分块批次（例如每批 500 个 id）执行，避免大量用例时 SQL 参数上限；校验期间不调用 LLM。

**移除按名称跳过**：不再判断 `dataset.name.startsWith('e2e:')`。唯一豁免是数据集元数据显式声明 `requiredFactsContractExemption`（含 `reason`、`approvedBy`、`approvedAt`），发布版本记录 `contractStatus: 'exempt'`；豁免版本及其运行在报告和基线登记中被标为契约未验证，MUST NOT 登记基线。外部 harness 物化数据集时必须提供 v2 事实或显式豁免；已发布旧版本不改写。

备选方案：发布时调用 LLM 判断事实是否必需（慢、非确定性、事务内外部依赖风险）；只在运行期兜底（错误进入评测分母太晚）。均不采用。

### D3. Golden 语义审计升级

`tools/eval/e2e/audit-golden-grounding.mjs` 升到 `AUDIT_VERSION = "v3"`：

- **确定性前置检查**（不发 LLM）：从管理端只读接口获取当前激活文档版本与分块，复刻 D2 的解析规则，产出 `deterministicErrors`（缺等级、无 `must_have`、来源不精确、分块/章节不匹配、越界文档）。存在确定性错误时报告仍完整落盘，但进程退出码非 0。
- **语义检查**（可复用判官）：对每条事实判定 `kb_grounded` / `kb_gap`；`must_have` 无 KB 支持、明显可选/相邻事实标为 `must_have`、`supporting` 无 KB 支持输出 `scopeWarnings`，供人工复核。判官使用与当前契约匹配的 v9 / `correctness-v5`（`legacy_v1` 审计仍可用 v8 / `correctness-v4`，报告标明版本）。
- **只读**：只写独立报告目录，不调用写接口，不改知识库、用例或数据集指纹；`--propose-required-facts` 仍只生成草案，草案为每条候选事实给出建议 `essentiality` 与解析到的精确来源，未解析项显式标空，不能直接发布。
- 报告字段：`auditVersion`、`judgeSpecVersion`、`judgePromptVersion`、`deterministicErrors[]`、`scopeWarnings[]`、`facts[].verdict`、`gapList[]`。重复运行在同输入下结果稳定。

### D4. 判官输入规范 v9、`correctness-v5`、内置判官 v5

- **输入规范 v9**（`judge-input-spec.ts`）：变量仍为 `QUESTION`、`ANSWER`、`REQUIRED_FACTS`、`REFERENCE_SOURCES`、`CITED_SOURCES`；`buildV9Input` 在 `REQUIRED_FACTS` 每条渲染中显式标注 `essentiality`，并按 `must_have` 在前、`supporting` 在后分组（组内保持输入顺序），来源引用原样展示。不放入 `EXPECTED_ANSWER`。v5–v8 输出逐字不变，v8 渲染不含等级。
- **变量映射**：`variable-mapping.definitions.ts` 追加 `BUILTIN_JUDGE_INPUT_MAPPING_V9`，`REQUIRED_FACTS` 仍来自 `case.requiredFacts`，`specVersion` 联合类型增加 `'v9'`；映射校验接受 v9，v5–v8 保持不可变。
- **提示词 `correctness-v5`**（`judge-prompts.ts`）：输出结构在 v4 基础上增加 `omittedSupportingFactIds: string[]`；判定顺序：
  1. 回答与知识库证据矛盾或含无据实质断言 → `incorrect`；
  2. 任一 `must_have` 在 KB 证据中无支持 → `reference_gap`，`gapFactIds` 只列 `must_have`；
  3. 任一有 KB 支持的 `must_have` 未被覆盖 → `incomplete`，`missingFactIds` 只列 `must_have`；
  4. 全部 `must_have` 覆盖 → `complete`；未覆盖的 `supporting` 只写入 `omittedSupportingFactIds`，不影响 verdict/score；`supporting` 无 KB 支持也不触发 `reference_gap`。
- **配对与内置版本**：固定配对表 `v9 ↔ correctness-v5`、`v8 ↔ correctness-v4`、`v7 ↔ correctness-v3`、`v6 ↔ correctness-v2`、`v5 ↔ correctness-v1`；错配显式失败。`BUILTIN_EVALUATORS` 追加 `rag-answer-correctness` v5（`promptKind: correctness-v5`），`eval-config-seed.service.ts` 幂等预置并设为新运行默认；v1–v4 原样保留、可停用。
- **运行时**（`rag-faithfulness.service.ts`）：`answerFactContractEnabled` 开启时默认选 `v9`，关闭时维持 `v7`；显式指定的 `v8` 仍可用于历史对照回放。v9 仅接受 `required_facts_v2` 用例；遇到 `legacy_v1` 时返回/记录 `missing_reference` 或显式配置错误，不推断默认等级。词法输出与结果落库包含 `omittedSupportingFactIds`。
- **外部 harness**：`judge.mjs` / `judge-normalization.mjs` / `run.mjs` / `rejudge.mjs` 识别 v9、`correctness-v5` 与新字段，报告记录配对与版本；未知 verdict/字段维持既有降级为 `judge_error`。

### D5. 指标族 `answer_accuracy-v6` / 指标规范版本 8

`quality-contract.registry.ts`、`metrics-spec.mjs`、`METRICS.md` 与服务端接受版本同步：

- 新族 `answer_accuracy-v6`，`summarySpecVersion: '8'`；`metricSpecVersionForJudgeSpec` 映射 `v9 → 8`，`v8 → 7`，旧值不变。
- 放行指标：
  - `mustHaveCompleteness = complete / (complete + incomplete)`
  - `mustHaveGroundedCorrectRate = complete / (complete + incomplete + incorrect)`
  - `hitAt3`（沿用检索指标口径）
- 诊断指标（不参与放行/基线判定）：
  - `supportingCoverage = 已覆盖 supporting 事实数 / 已判定用例 supporting 事实总数`，分母为 0 时返回 `null` 并在报告显示 N/A
  - `factCoverage = 已覆盖全部契约事实数 / 已判定用例契约事实总数`（按事实计）
  - `omittedSupportingFactIds` 逐用例可见
- `reference_gap`、`missing_reference`、`judge_error` 排除出放行分母（沿用现有排除逻辑）；`faithfulness`、`kbGapCount`、`referenceGapRate` 保留。
- 旧族 `answer_accuracy-v5` / v4 / v3 保留注册与历史读取；跨族比较拒绝并返回可读原因，历史运行不重算。
- 运行元数据统一由同一个运行上下文写入 `metricFamily`、`metricSpecVersion`、`judgeSpecVersion`、`judgePromptVersion`、`datasetContractVersion`、`requiredFactsFingerprint`，避免最近报告中出现的版本漂移；结果落库解析与 summary 生成共用该上下文。

### D6. 基线与版本一致性

- 基线登记/比较增加条件：`datasetContractVersion` 相同、`requiredFactsFingerprint` 同源、同指标族、运行报告的判官输入/提示词版本与内置配对一致；不满足时拒绝并说明哪一项不一致。
- 新运行使用 v9/`correctness-v5` 时要求数据集版本为 `required_facts_v2`；`legacy_v1` 数据集只能由旧判官版本（v8 或更早）解释，无法登记 v6 基线。
- 知识库来源过期检查：报告根据当前激活版本与数据集快照记录的来源版本比较，列出待复核用例/来源字段；存在过期来源时拒绝新基线登记，但历史运行仍可查看。
- 对 `required_facts_v2` 数据集，报告与基线记录契约版本和指纹；`legacy_v1` 明确标记，防止用新旧口径凑基线。

### D7. 一次迁移与兼容矩阵

**迁移步骤（只通过管理端 API/界面写入，不直连数据库改用例）：**

1. 部署代码但保持评测默认关闭/旧版本可回放；新发布闸门已可拦截。
2. 对当前激活数据集版本运行审计 v3，得到确定性错误、语义告警和候选 `essentiality`/精确来源草案（只落盘）。
3. 人工逐条确认草案（至少 `must_have` 的等级与四项精确来源；`supporting` 可先只填结构来源），通过管理端编辑用例产生行级新版本。
4. 发布新的数据集版本；发布闸门通过后，用 v9/`correctness-v5`、`answer_accuracy-v6`/spec 8 跑一次全量运行并登记新基线。
5. 旧版本保持 `legacy_v1` 可查，旧运行按其钉住版本解释；不修改历史快照。

| 组件 | 新默认 | 保留只读/旧行为 |
|---|---|---|
| `requiredFacts` | 契约 v2（`must_have` / `supporting` + 精确来源） | 旧版本 `legacy_v1` 不可变 |
| 发布闸门 | 确定性结构 + 知识库来源解析；仅显式豁免 | 已发布版本不改写 |
| 判官输入 | v9（带 `essentiality` 的 `REQUIRED_FACTS`） | v5、v6、v7、v8 |
| 正确性判官 | 内置 v5 / `correctness-v5` | v1–v4 / `correctness-v1..v4` |
| 指标族 | `answer_accuracy-v6`，指标规范版本 8 | `answer_accuracy-v5`（spec 7）、v4、v3 |
| 审计 | v3（确定性 + 语义） | 旧审计报告保持可读 |

### D8. 主要文件影响

- 后端：`apps/api/src/admin/ai-eval/required-facts.ts`、`eval-dataset-version.service.ts`（及新增/扩展的纯校验/解析工具）、`ai-eval-dataset.service.ts`、`eval-config-seed.service.ts`、`quality-contract.registry.ts`；`apps/api/src/admin/rag/judge-input-spec.ts`、`variable-mapping.definitions.ts`、`judge-prompts.ts`、`rag-faithfulness.service.ts` 及对应单测。
- 评测工具：`tools/eval/e2e/metrics-spec.mjs`、`METRICS.md`、`judge.mjs`、`judge-normalization.mjs`、`run.mjs`、`rejudge.mjs`、`audit-golden-grounding.mjs` 及对应测试。
- 管理端：`apps/admin-next/src/components/ai-ops/dataset-governance/dataset-governance-lib.ts`、`SchemaCaseForm.tsx` 及展示/校验提示组件。

## Risks / Trade-offs

- [迁移需要人工确认全部知识用例，成本高] → 审计批量生成精确来源候选与等级建议，人工只复核草案；按数据集分批迁移，旧版本继续可读，不阻塞上线；优先迁移当前基线数据集。
- [严格来源校验可能阻断外部 harness 快照发布] → 提供显式元数据豁免并标记契约未验证、禁止登记基线；harness 逐步补齐 v2 事实，避免靠名称旁路静默绕过。
- [事实分级本身仍带主观性] → 语义审计对「可选/相邻事实标 `must_have`」与无 KB 支持事实输出复核告警，人工确认后才发布；诊断指标观察 `supportingCoverage`，不把诊断混入放行。
- [知识库版本更新导致来源频繁过期] → 报告显式列出待复核来源并阻止污染基线；提供基于 `docKey + sectionPath` 的候选新来源提示，人工确认后发布新数据集版本，不自动改写已发布版本。
- [判官提示词变化引入新偏差] → 新提示词只在新版本生效，历史版本不可变；增加回归用例锁定「漏 supporting 仍 complete」「supporting 无出处不 reference_gap」「must_have 漏答仍 incomplete」，并用审计与定向回放对比。
- [发布事务耗时增加] → 只做批量 ID 查询，按批分页，不调用 LLM；校验问题集中返回，避免反复试错。
- [回滚] → 判官/映射/指标族保留旧版本与旧注册；通过开关回退默认判官到 v7 或显式指定 v8；旧数据集版本不迁移、不改写。

## Migration Plan

1. **代码上线（兼容态）**：新增契约 v2 校验、v9 判官、v6 指标与审计 v3；旧默认行为可通过开关保持，已有发布版本不改写。
2. **审计与迁移**：对当前激活数据集运行审计 v3 → 人工确认 → 通过管理端 API/表单编辑用例并发布新数据集版本；发布闸门按契约 v2 校验。
3. **切换与基线**：新运行默认使用 v9 / `correctness-v5` / `answer_accuracy-v6`，全量跑一次并登记新基线；报告确认版本组合一致且无过期来源。
4. **回滚**：若需回退，关闭新契约默认开关或显式指定旧判官 v8/v7；`answer_accuracy-v6` 历史运行保留可查，旧指标族与旧数据集版本不受影响。无需数据库回滚。
