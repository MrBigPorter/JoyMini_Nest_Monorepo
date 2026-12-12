# Proposal

## Why

I1 已把判官、规则与用例版本化，但判官输入仍写死在 `buildJudgeInput`（v5 常量），数据集仍以仓库里的 `golden*.jsonl` 为准：改映射、换数据集版本都无法追溯，也无法回到某次运行时的口径。I2 把数据集版本与变量映射做成可发布、可回滚、随运行钉住的一等配置，并把 DB 切为默认数据源。

## What Changes

- 新增数据集版本：发布产生带内容 hash 的不可变版本，激活指针决定新运行读取的版本；回滚只切指针，历史运行按其钉住版本解释。
- 新增变量映射实体与版本：以「模板变量 → 来源对象/列/jsonSelector」声明；内置 v5 映射逐字复现现有 `QUESTION / ANSWER / EXPECTED_ANSWER` 输入，切换前后 `judgeInputHash` 不变。
- 运行快照新增 `datasetVersionId` 与 `variableMappingVersionId`（与既有 judgeSpecVersion、metricSpecVersion 等并列）；报告按钉住版本渲染；缺版本字段的运行拒绝登记基线。
- harness 默认从 DB/API 读数据集；JSONL 降为导入导出格式。显式 `EVAL_DATASET_SOURCE=jsonl` 或主源失败时回退，并标记来源与降级状态。
- 切默认主源前执行 DB 与 JSONL 双读逐条 hash 比对；保留整体回切开关，回切不删除或改写 DB 数据。
- **BREAKING**：未显式设置数据源时，harness 默认由 JSONL 改为 DB。已有环境需先完成双读校验与回切演练。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `admin-ai/quality-loop`: 新增数据集版本、变量映射、运行钉版本、默认主源与双读回切五条要求；既有「评测标准必须版本化且随运行留存」保持不变，仅被扩展。

## Impact

- **db**: `schema.prisma` 新增 `EvalDatasetVersion`、`EvalVariableMapping`、`EvalVariableMappingVersion`；`AiEvalDataset` 增加 `activeVersionId`；`AiEvalRun` 增加 `datasetVersionId`、`variableMappingVersionId`。迁移须幂等、可 down。
- **api**: `admin/ai-eval` 增加版本发布/激活/回滚、映射读写、run 快照写入与 promote 校验；`admin/rag` 的判官输入改由映射装配，内置映射输出与现状逐字一致。
- **tools/eval/e2e**: `dataset-source.mjs` 默认 `db`；`run.mjs`、`rejudge.mjs`、`external-sync.mjs` 适配来源与版本快照；新增导入/导出与双读比对脚本；JSONL 回切开关保留。
- **admin-next**: 不改动（配置编辑 UI 属 I4）。
- **生产部署 / env / 指标口径**: 不在本轮。
