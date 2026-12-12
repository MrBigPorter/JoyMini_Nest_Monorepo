# Tasks

## 1. Schema 与迁移

- [x] 1.1 新增 `EvalDatasetVersion` 模型与 `AiEvalDataset.activeVersionId`，带 `@@unique([datasetId, version])`、`@@unique([datasetId, contentHash])`；生成迁移并本地执行，验证 `prisma migrate status` 无待应用迁移、表与列存在。 [Req: 数据集版本必须不可变且发布即快照]
- [x] 1.2 新增 `EvalVariableMapping` 与 `EvalVariableMappingVersion` 模型（`key` 唯一、`activeVersionId`、`mapping`/`mappingHash`、版本唯一），生成迁移并验证表存在。 [Req: 判官输入必须由变量映射驱动]
- [x] 1.3 `AiEvalRun` 增加可空 `datasetVersionId`、`variableMappingVersionId` 与索引/外键；生成迁移并验证旧运行读取不受影响。 [Req: 运行必须钉住数据集版本与映射版本]

## 2. 数据集版本服务

- [x] 2.1 实现 `publishDatasetVersion`：事务内快照当前有效用例（`caseId + caseVersion`）与 `contentHash`，advisory xact lock + 唯一键；单测覆盖首次发布与重复发布。 [Req: 数据集版本必须不可变且发布即快照]
- [x] 2.2 实现激活与回滚（只切 `activeVersionId`）及按版本读取；单测覆盖回滚后新运行读旧版、历史运行不变。 [Req: 数据集版本必须不可变且发布即快照]
- [x] 2.3 单测覆盖「编辑已发布版本 → 产生新版本、旧版本内容不变」与「两实例并发发布同一内容只产生一个版本」。 [Req: 数据集版本必须不可变且发布即快照]
- [x] 2.4 在 `tools/eval/e2e/README.md` 补充数据集版本发布/激活/回滚命令与版本读取语义，验证文档里的命令可执行。 [Req: 数据集版本必须不可变且发布即快照]

## 3. 变量映射

- [x] 3.1 实现映射实体与版本服务（创建、激活、回滚、读取），单测覆盖版本不可变与回滚只切指针。 [Req: 判官输入必须由变量映射驱动]
- [x] 3.2 启动幂等种子内置 `judge-input-v5`（`source=BUILTIN`），单测覆盖重复与并发执行不产生重复版本。 [Req: 判官输入必须由变量映射驱动]
- [x] 3.3 实现 `buildJudgeInputFromMapping`，内置映射复用现有 v5 装配；用 195 条用例逐条断言与 `buildJudgeInput` 的 `judgeInputHash` 完全一致。 [Req: 判官输入必须由变量映射驱动]
- [x] 3.4 单测覆盖必填变量缺失/来源为空时显式失败并指出变量名，以及改映射只影响新运行。 [Req: 判官输入必须由变量映射驱动]

## 4. 运行钉版本与 promote

- [x] 4.1 `createExternalRun` 接收并校验 `datasetVersionId`、`variableMappingVersionId`：缺失、不存在或不属于该数据集/映射时返回 400；单测覆盖。 [Req: 运行必须钉住数据集版本与映射版本]
- [x] 4.2 运行快照写入两列并在报告 meta 暴露；单测覆盖运行完成字段齐全与按钉住版本渲染。 [Req: 运行必须钉住数据集版本与映射版本]
- [x] 4.3 `promoteRun` 增加两字段非空校验，缺失时拒绝并给可读原因；单测覆盖。 [Req: 运行必须钉住数据集版本与映射版本]
- [x] 4.4 单测覆盖历史运行（两列为 null）只读可见且不可 promote。 [Req: 运行必须钉住数据集版本与映射版本]

## 5. Harness 默认源、导出与双读比对

- [x] 5.1 `resolveDatasetSource` 默认改为 `db`；显式 `jsonl`、未知值与 DB 失败降级行为保持；更新 `dataset-source.test.mjs` 并全绿。 [Req: DB 必须是默认数据源，JSONL 仅导入导出]
- [x] 5.2 新增 `export-golden.mjs`（DB → 规范 JSONL），单测覆盖导出内容与用例数，并验证导出的 JSONL 可被 `import-golden.mjs` 重新导入且不重复。 [Req: DB 必须是默认数据源，JSONL 仅导入导出]
- [x] 5.3 新增 `dataset-compare.mjs` 逐条比对 DB 与 JSONL 的 `judgeInputHash`，一致退出 0、差异列出标识并退出非零；单测覆盖一致与不一致两条路径。 [Req: 主源切换必须先双读比对且可回切]
- [x] 5.4 `run.mjs`、`rejudge.mjs`、`external-sync.mjs` 传入两个版本 id 并在报告标注 `datasetSource`/版本字段；单测覆盖 payload 与报告 meta。 [Req: 运行必须钉住数据集版本与映射版本]
- [x] 5.5 验证回切：显式 `EVAL_DATASET_SOURCE=jsonl` 读取 195 条、DB 行数不变，再切回 DB 结果一致；将该演练写入测试或验收脚本。 [Req: 主源切换必须先双读比对且可回切]
- [x] 5.6 更新 `tools/eval/e2e/README.md`：默认源改 DB、JSONL 仅导入导出、回切与降级说明；验证文档命令可执行。 [Req: DB 必须是默认数据源，JSONL 仅导入导出]

## 6. 集成验证与验收物

- [x] 6.1 本地 API 演练：发布数据集版本、双读比对 195/195 一致、抽样 `judgeInputHash` 与 I1 基线相同、切 JSONL 再切回 DB 数据与结果不变。 [Req: 主源切换必须先双读比对且可回切]
- [x] 6.2 跑 `yarn workspace @lucky/api tsc --noEmit --pretty`、`jest src/admin/ai-eval src/admin/rag`、`node --test tools/eval/e2e`、`openspec validate "eval-dataset-source-of-truth" --strict`，全部通过。 [Req: 运行必须钉住数据集版本与映射版本]
- [x] 6.3 写 `acceptance.md`，记录迁移、发布、双读、hash 抽样、回切与回归结果。 [Req: 主源切换必须先双读比对且可回切]

## 7. 文档回填

- [x] 7.1 更新 `docs/AI-joymini/132-AI模块配置面全景对齐与迭代.md`：I2 状态、证据、决策台账与更新日志；验证文档链接指向本 change。 [Req: 数据集版本必须不可变且发布即快照]

## Workflow follow-up

- 实现与本地验收通过后，运行 `openspec archive eval-dataset-source-of-truth` 并把 delta 同步进 `openspec/specs/admin-ai/quality-loop/spec.md`。
- 不提交、不推送，除非用户明确要求。
