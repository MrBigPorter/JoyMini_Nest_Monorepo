# Design

## Context

见 `proposal.md` 的 Why。当前约束：

- 知识文档已有版本化、章节分块与激活指针（`KnowledgeDocumentVersion`、`rag-chunk.service.ts`、`rag-document-version.service.ts`）。
- 回答生成走 `apps/api/src/client/ai-customer/graph/agents/prompts/rag-prompt.ts`，指令 11/12 分别要求「覆盖每个关键事实/表格列」与「只答直接相关事实」，但没有任何请求级必答清单。
- 判官输入规范停在 v7，内置正确性判官停在 v3（`judge-input-spec.ts`、`judge-prompts.ts`、`variable-mapping.definitions.ts`），判官从 `EXPECTED_ANSWER` 与整篇 KB 临场推断必答范围。
- 指标族为 `answer_accuracy-v4` / 指标规范版本 6（`quality-contract.registry.ts`），外部 harness 在 `tools/eval/e2e/`，golden 审计在 `tools/eval/e2e/audit-golden-grounding.mjs`。
- 现有数据集用例与版本表为 `AiEvalCase` / `AiEvalCaseVersion`，已有 `expectedAnswer` 一等字段与不可变版本快照。

## Goals / Non-Goals

**Goals:**

- 让「必答范围」在知识入库、运行时生成、评测判分三处使用同一份可追溯的结构化事实标识。
- 运行时先有计划再生成，发布前有覆盖闸门；依赖失败显式降级且与回答漏答分账。
- 新判官版本与指标族可并行存在，旧运行、旧判官、旧数据集、旧指标只读可查。
- 不依赖逐条 golden 或 KB 文案修补即可稳定判分范围。

**Non-Goals:**

- 不改写现有知识库文档内容、不重写已发布数据集版本或历史运行。
- 不改变检索分层、意图路由、依据门禁、工具调用、动作确认与部署流程。
- 不引入新向量库或外部服务；事实抽取与覆盖校验复用现有 LLM/检索设施。
- 不在本次实现中自动补齐/提交 `requiredFacts` 数据（只提供审计与候选草案）。

## Decisions

### D1. 知识文档版本固化结构化事实集

新增两张表（名称以实现为准）：

- `KnowledgeFactSet`：`documentVersionId` 唯一、`status`（`pending` / `ready` / `failed`）、`extractorVersion`、`contentHash`、失败原因与时间。
- `KnowledgeFact`：`factSetId`、`factId`、`condition`（适用条件/范围）、`conclusion`（结论/数值）、`sourceChunkId`、`sourceSectionPath`、`ordinal`。

行为：

- 文档版本完成分块后在同一处理流程内抽取事实；抽取使用结构化输出（逐 chunk 生成候选事实再校验/合并），全部写入成功后事务内把 fact set 置为 `ready`；任一步失败置 `failed` 并记录原因，运行时只读取 `ready` 事实集，`pending`/`failed` 视作无事实。
- **稳定标识**：`factId = hash(documentVersionId, sourceChunkId, canonical(condition), canonical(conclusion))`（规范化空白与标点、保留原始语义文本）。同一版本重复生成得到相同标识；版本号进入哈希，版本间不会复用。same version 已有 ready fact set 时直接复用，不重复调用抽取。
- **并发幂等**：依赖 `documentVersionId` 唯一约束 + 事务内 `INSERT ... ON CONFLICT DO NOTHING` / 状态 CAS；两个实例同时处理只产生一份 fact set。
- **版本回滚**：版本切换只改激活指针；事实集挂在版本上，回滚自然读取旧版本事实集，无需复制或重算。

备选方案：把事实直接作为 chunk 元数据（不可跨 chunk 组合、难以保证整体原子性）；每次运行在线抽取（成本高且范围不稳定）。均不采用。

### D2. 请求级 AnswerPlan 与覆盖闸门

运行时新增两个内部组件（边界清晰、可单测）：

1. **Planner**（生成前）：基于检索命中的 KB chunk 关联到激活版本的 `ready` 事实，按问题筛选本轮必答事实，产出 `AnswerPlan`：`planId`、`questionFingerprint`、`knowledgeVersionId`、`factIds[]`、每条事实的 condition/conclusion。Planner 输入只来自会话请求与激活 KB；运行时代码不读取评测用例的 `expectedAnswer`/`requiredFacts`（评测也走同一运行时入口，不注入参照）。
2. **Coverage Gate**（发布前）：对草稿回答逐条校验计划事实是否覆盖，输出逐 factId 的 `covered/not_covered`。校验依赖现有 LLM，结构化输出；结果记录校验器版本。

闸门状态机：

- 全部覆盖 → `passed`，正常发布。
- 有缺项 → 以 `missingFactIds` 为唯一允许补充范围发起**一次**受约束补写；补写后再次校验，通过则 `repaired`。补写只能补充缺失事实，不允许改写成新范围。
- 补写后仍缺项 → `degraded_missing_facts`，不发布草稿，走既有澄清/转人工降级路径；记录 `missingFactIds`。
- 校验依赖不可用/超时/限流 → `degraded_checker_unavailable` / `degraded_checker_timeout` / `degraded_checker_rate_limited`，fail-closed 走澄清/转人工；不标记覆盖通过，不作为回答 `incomplete`。
- 无可用 `ready` 事实集或 Planner 未选出事实 → 沿用既有无依据降级（`no_evidence`），不生成伪计划。

生成侧调整：`rag-prompt.ts` 在存在计划时注入必答事实清单，要求逐条覆盖；指令 11/12 改为「计划内事实必须逐条覆盖；计划外相关规则不强制、不得抢答」，消除宽/窄冲突。无计划时维持原行为。

备选方案：只在提示词里列出必答事实但不设发布闸门（漏答不可控）；闸门直接拒绝（用户体验差且无补写机会）。均不采用。

### D3. 可观测记录

在每轮回答已有的元数据/依据记录中扩展结构化字段（优先复用现有 JSON 元数据列；若现结构无承载处再新增可空 JSON 字段）：

```json
{
  "answerPlan": {
    "planId": "...",
    "knowledgeVersionId": "...",
    "factIds": ["..."],
    "gateStatus": "passed|repaired|degraded_missing_facts|degraded_checker_unavailable|...",
    "missingFactIds": ["..."],
    "repairAttempts": 1,
    "degradedReason": null,
    "checkerVersion": "coverage-check-v1"
  }
}
```

评测与归因读取该记录；`degraded_*` 轮次不计入回答漏答。该字段不进入回答正文，也不改变既有依据分型字段语义。

### D4. 评测数据集 `requiredFacts`

- `AiEvalCase` 与 `AiEvalCaseVersion` 增加可空 JSON 字段 `requiredFacts`（`CASE_REQUIRED_FACTS_V1` 结构：`[{ factId, factText, sourceRefs: [{ documentVersionId?, docKey?, chunkId?, sectionPath? }] }]`，`factId` 必填且用例内唯一）。`expectedAnswer` 保留现有字段与展示/引用用途，不再参与判官范围计算。
- 发布校验（`eval-dataset-version.service.ts` + 用例 schema 校验）：新发布版本中对标记为知识正确性适用（沿用现有知识用例判定条件，例如带 `expectedAnswer` / 知识分类）的用例，缺 `requiredFacts` 则按字段级错误拦截发布；若通过导入/API 旁路进入运行，判分侧兜底为 `missing_reference` 并单列。既有已发布版本不迁移、不改写。
- 数据集版本内容哈希与快照包含 `requiredFacts`；`expectedAnswer` 或 `requiredFacts` 任一变化都使跨运行直接比较失效（沿用现有参照变化检测，扩展到 `requiredFacts` 指纹）。
- 导入/导出/编辑接口与 DTO 增加 `requiredFacts`，编辑产生新行级版本。

### D5. 判官输入规范 v8、提示词 `correctness-v4`、内置判官 v4

- **输入规范 v8**：`judge-input-spec.ts` 追加 v8，变量为 `QUESTION`、`ANSWER`、`REQUIRED_FACTS`、`REFERENCE_SOURCES`、`CITED_SOURCES`；`REQUIRED_FACTS` 逐条渲染 `factId`、condition、conclusion、sourceRefs；不再把 `EXPECTED_ANSWER` 放入判官输入。`REQUIRED_FACTS` 必填且非空（空则由调用侧先判 `missing_reference`）。v5–v7 原样保留、行为不变。
- **映射**：`variable-mapping.definitions.ts` 追加 `judge-input-v8`（`REQUIRED_FACTS ← case.requiredFacts` 经格式化/序列化来源），预置逻辑幂等；旧映射不改。
- **提示词 `correctness-v4`**：`judge-prompts.ts` 追加，输出字段在 v3 基础上增加 `missingFactIds[]`、`gapFactIds[]`（v3 字段保留兼容）。判定顺序：
  1. 回答与知识库证据矛盾或含无据实质断言 → `incorrect`；
  2. 任一 `requiredFact` 在 KB 证据中无支持 → `reference_gap`，列 `gapFactIds` 与查过的文档/章节；
  3. 任一有 KB 支持的 `requiredFact` 未被回答覆盖 → `incomplete`，列 `missingFactIds`；
  4. 全部覆盖 → `complete`。
  知识库额外事实不计入必答集合；有 KB 支持的额外回答事实允许。`expectedAnswer` 不出现在输入中，无法扩大/缩小范围。
- **内置判官 v4**：追加 `rag-answer-correctness` v4（默认新运行），`promptKind: correctness-v4`，与输入 v8 成对绑定；版本解析函数按配对表选择（`v8 ↔ correctness-v4`，`v7 ↔ correctness-v3`，`v6 ↔ correctness-v2`，`v5 ↔ correctness-v1`）。运行时校验配对，错配显式失败。v1–v3 不可变可查、可停用。
- 判官输出解析与落库扩展 `missingFactIds`/`gapFactIds`，结果保留逐次采样与一致率逻辑不变。

### D6. 指标 `answer_accuracy-v5` / 指标规范版本 7

- `quality-contract.registry.ts` 新增族 `answer_accuracy-v5`，`summarySpecVersion: '7'`；服务端接受版本与口径文本同步升到 7。旧族 `answer_accuracy-v4` / `v3` 保留注册用于历史读取与解释，但跨族比较入口（报告、基线、晋升）统一拒绝并给可读原因。
- 指标计算口径沿用分层分母，数据源改为 v4 判官输出的 `verdict`；`incomplete` 报告展示 `missingFactIds`，`reference_gap` 展示 `gapFactIds`。
- 报告新增运行级覆盖闸门分账：`coverageGate.passed / repaired / degradedMissingFacts / degradedCheckerFailures`，这些计数单列，不混入 `answerCompleteness` 分母。依赖失败计入运行可靠性而非回答质量。
- 基线登记校验继续要求版本一致、判官错误率、一致率门槛，并增加：参与比较的运行必须同指标族且 `requiredFacts` 指纹同源。

### D7. Golden 溯源审计升级

- `tools/eval/e2e/audit-golden-grounding.mjs` 改为以用例 `requiredFacts` 为审计对象，对照当前激活 KB `ready` 事实/来源 chunk 校验支持关系；输出保持 `kb_grounded` / `kb_gap`，缺口清单含 `caseId`、`factId`、`factText`、查过的文档与章节。
- 可选 `--propose-required-facts`：从 `expectedAnswer` + KB 生成候选 `requiredFacts` 草案到独立报告目录，标注 `draft: true`，不写 KB、不改用例、不改数据集指纹。审计输出不含时间戳以外的随机性（或报告目录外内容稳定），相同输入可重复比对。
- 不自动调用任何写接口；人工确认后按 D4 的编辑/发布流程登记。

### D8. 版本与兼容矩阵

| 组件 | 新默认 | 保留只读/旧行为 |
|---|---|---|
| 判官输入 | v8 | v5、v6、v7 |
| 正确性判官 | v4 / `correctness-v4` | v1–v3 |
| 指标族 | `answer_accuracy-v5`，spec 7 | `answer_accuracy-v4`（spec 6）、v3 |
| 数据集 | 新发布版本要求知识用例 `requiredFacts` | 旧版本原样可读可解释 |
| 运行时 | AnswerPlan + Coverage Gate | 旧运行元数据原样可读 |

## Risks / Trade-offs

- [事实抽取成本与延迟] → 抽取按文档版本一次并持久化，运行时不再调用；并发只跑一次；失败不激活，可人工重试。
- [事实粒度失控（过碎导致清单膨胀或过粗漏检）] → 抽取按「条件/范围 + 结论」约束，按 chunk 合并同范围事实；对过长清单设置上限并记录截断，超限时拆题或告警（进入任务验证）。
- [覆盖闸门误判导致正常回答被拦] → 仅一次受约束补写；失败走既有澄清/转人工；记录逐 factId 判定与校验器版本；上线前用离线回放对比闸门通过率与误拦样本。
- [依赖失败被误当回答错误] → 闸门状态与评测指标显式分账，`degraded_checker_*` 不进入回答分母；报告中单列。
- [判官仍可能自行扩大范围] → v8 输入不提供 `EXPECTED_ANSWER`；提示词与输出 schema 限定只对 `REQUIRED_FACTS` 判完整度，并加 golden/红队用例锁定「KB 额外事实不扩大范围」。
- [旧数据集缺 `requiredFacts` 导致不可判] → 新版本发布校验拦截；旁路数据标 `missing_reference` 单列，不污染准确率。
- [回滚与并存] → 事实集按版本不可变；旧判官/映射/指标族保留注册与查询；运行时开关关闭可回到旧生成链路，无需数据回滚。

## Migration Plan

1. **Schema（可空、只增）**：新增 `KnowledgeFactSet` / `KnowledgeFact`、`AiEvalCase.requiredFacts` 与 `AiEvalCaseVersion.requiredFacts`；所有新字段可空，旧数据不受影响。
2. **代码上线但默认不改行为**：事实抽取流水线、运行时 AnswerPlan/闸门由配置开关控制，默认关闭；判官 v4、输入 v8、指标 v5 仅在显式选择时生效。旧默认（v7/v3/`answer_accuracy-v4`）保持不变，直到数据就绪。
3. **回填与审计**：对当前激活文档版本执行一次事实抽取回填（记录状态与失败清单）；运行新 golden 审计并人工确认候选 `requiredFacts`。
4. **数据集发布**：把确认后的 `requiredFacts` 写入新数据集版本并发布；旧版本保留。
5. **切换**：先开启运行时闸门（按配置/比例观察闸门通过与降级率），再切换新运行默认判官到 v4、输入 v8、指标族 v5，重新登记基线。
6. **回滚**：关闭运行时开关回到旧链路；新运行默认指回 v7/v3/`answer_accuracy-v4`；已产生的 v4/v5 历史运行与数据集版本保持可查，不重算、不删除。
