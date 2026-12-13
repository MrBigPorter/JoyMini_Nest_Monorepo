# Design

## Context

I1 已落地：`EvalEvaluator` / `EvalEvaluatorVersion` / `EvalRule` / `EvalRuleEvaluatorAssignment` / `EvalScore`、`AiEvalCaseVersion`、`AiEvalCase` 行级版本与软删、`AiEvalDataset.inputSchema/expectedOutputSchema`；harness 已有 `EVAL_DATASET_SOURCE=jsonl|db` 双读开关，默认 `jsonl`，DB 读取失败时回退 JSONL 并标 `degraded`。判官输入由 `buildJudgeInput` 的 v5 路径生成，固定拼 `QUESTION / ANSWER / EXPECTED_ANSWER`。`AiEvalRun` 已快照 judgeSpecVersion、judgePromptHash、judgeModel/Vendor、metricSpecVersion、knowledgeFingerprint、codeVersion，但没有数据集版本与变量映射版本。

约束：内置 v5 映射必须逐字复现现有输入（`judgeInputHash` 不变是验收门）；I3 才引入多判官与每 evaluator 的映射覆盖；I4 才做配置编辑 UI；本轮不改指标口径、不部署生产。

## Goals / Non-Goals

**Goals:**

- 数据集版本可发布、可激活、可回滚，内容不可变且发布即快照。
- 变量映射成为独立、可版本化、可随运行钉住的配置。
- 运行报告能按钉住版本还原口径；缺版本字段的运行不可登记基线。
- harness 默认读 DB；JSONL 仅导入导出；默认切换前有双读比对与回切路径。

**Non-Goals:**

- 不在本轮实现映射的管理端编辑、多判官、分数类型与采样（I3/I4）。
- 不为历史运行补写版本字段；历史运行保持只读、不可 promote。
- 不改判官 prompt、指标定义或 `judgeInputHash` 的计算方式。

## Decisions

### 1. 数据集版本用「快照行 + 激活指针」

新增 `EvalDatasetVersion`：`datasetId`、`version`（数据集内递增）、`contentHash`（规范内容 sha256）、`cases Json`（`[{ caseId, caseVersion }]`）、`createdBy`、`createdAt`。`AiEvalDataset` 增加 `activeVersionId` 唯一指针。

- 发布时在同一事务内读取当前有效用例及其 `version`，写入快照行并切换指针；`@@unique([datasetId, version])` 与 `@@unique([datasetId, contentHash])` 同时防重复。
- 已发布行没有任何更新路径；回滚只改 `activeVersionId`。
- 备选：单独的 `EvalDatasetVersionCase` 关联表——行数多、查询多一跳，而 `AiEvalCaseVersion` 本身不可变，快照 JSON 已足够定位内容，故不采用。
- 备选：用「最大 caseId/updatedAt」代表版本——无法钉住内容，编辑会污染历史，故否决。

### 2. 变量映射用独立实体 + 不可变版本

新增 `EvalVariableMapping`（`key` 唯一、`name`、`source BUILTIN|CUSTOM`、`activeVersionId`）与 `EvalVariableMappingVersion`（`mappingId`、`version`、`mapping Json`、`mappingHash`、`createdBy`），内置种子 `judge-input-v5`。运行记录 `variableMappingVersionId`。

映射 DSL：`{ variables: [{ templateVariable, source: "case"|"result", column, jsonSelector?, required }] }`。内置 v5 为 QUESTION←`case.question`、ANSWER←`result.answer`、EXPECTED_ANSWER←`case.expectedAnswer`；QUESTION/ANSWER 必填，EXPECTED_ANSWER 可选——32 条负例没有预期答案，v5 对它们回退到来源判定（v2），标成必填会让 195/195 复现失败。

- 备选：复用 `EvalEvaluatorVersion.variableMapping`——它绑定判官版本，但 I2 尚未接入多判官，且独立映射需要独立回滚与独立钉住；该列保留给 I3 的每 evaluator 覆盖，本轮不用。
- 备选：把映射直接写进 `AiEvalRun` 快照——不可版本化、不可回滚，否决。

### 3. 内置映射复刻走现有 v5 代码路径

新增 `buildJudgeInputFromMapping(mapping, inputs)` 作为通用装配入口；当映射等值于内置 v5 时，内部复用现有 `buildV5Input`（脱敏、截断常量、字段顺序一致），保证逐字节相同。通用路径按 `variables` 声明顺序拼块，复用同一套 `redactForJudge` 与上限常量。

- 验收用全量 195 条逐条比较 `buildJudgeInput` 与 `buildJudgeInputFromMapping` 的 `judgeInputHash`，必须 195/195 相等；不等即阻止切换。
- 备选：直接重写通用渲染并期望「拼出来一样」——风险高，否决；先等价再泛化。

### 4. 运行快照新增两列，外部运行强制携带

`AiEvalRun` 增加可空 `datasetVersionId`、`variableMappingVersionId`。harness 创建 EXTERNAL 运行时必须传；服务端在创建时校验版本存在且属于该数据集/映射，缺字段直接 400。`promoteRun` 增加两项非空校验，与现有 metricSpecVersion / judgeSpecVersion 校验并列。

历史运行保持 null：只读可看，不补写、不可 promote（与 I1 缺版本字段的口径一致）。

### 5. 默认数据源切 DB，回切保留

`resolveDatasetSource` 未设置时返回 `db`；显式 `jsonl` 保持原路径；未知值仍回落 `jsonl` 并 `degraded`；DB 失败仍回退 JSONL 并 `degraded`（沿用 I1）。新增 `export-golden.mjs`（DB → 规范 JSONL）与 `dataset-compare.mjs`（逐条 hash 比对，差异非零退出）。

切换顺序：迁移与种子 → 发布初始数据集版本 → 双读比对通过 → 改默认值。回切只需 `EVAL_DATASET_SOURCE=jsonl`，不触碰 DB 数据。

### 6. 指纹口径按「来源 + 版本」

外部运行 `datasetFingerprint`：DB 来源用 `EvalDatasetVersion.contentHash`（带 `db:` 前缀），JSONL 来源仍用文件原文。跨来源或跨版本不得 promote；I1 已登记的这条例外继续有效。

### 7. 并发控制

发布数据集版本与映射版本使用 advisory xact lock（`eval-dataset-version:<datasetId>` / `eval-mapping-version:<mappingId>`）+ 唯一键兜底；运行创建与激活指针读取在同一事务内完成，避免读到「指针已切、快照未写」的半状态。

## Risks / Trade-offs

- [通用渲染与 v5 字节漂移] → 全量 195 条 hash 等价测试作为合并门；不等则回退到直接复用 v5 路径。
- [默认切 DB 后未导入数据集的环境直接失败] → 明确错误提示先跑 `import-golden.mjs`；仍保留 JSONL 回切与降级标记。
- [快照 JSON 随用例增长] → 195 条约数十 KB，可接受；后续若到万级再拆关联表。
- [历史运行无版本字段] → 明示「只读、不可 promote」，不伪造回填。
- [映射独立于 evaluator 版本，I3 可能双处配置] → I3 设计时明确优先级（evaluator 覆盖 > 数据集映射），本轮先立独立映射。

## Migration Plan

1. expand：新增三张表与两列，全部可空/有默认，旧代码不受影响。
2. seed：启动时幂等写入内置 `judge-input-v5` 映射 v1。
3. backfill：为已有导入数据集发布初始版本（发布动作幂等）。
4. verify：`dataset-compare.mjs` 双读 195/195 一致 + 抽样 `judgeInputHash` 不变。
5. switch：改 harness 默认值并更新文档。
6. rollback：`EVAL_DATASET_SOURCE=jsonl`；down migration 删除新表/列，`AiEvalCase` 数据不动。

## Open Questions

无。
