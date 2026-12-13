# Langfuse 评测与标注架构分析

> 研究对象：本地源码 `/Volumes/MySSD/work/langfuse`，v4.84.0，HEAD `948ac04`（2026-12-13）。
> 研究方式：只读源码，两路并行梳理「判官执行 / 评分模型」与「标注队列 / 数据集实验」。
> 用途：为 JoyMini AI 评测判官设计提供对标依据；本文件不构成实现承诺。
> 项目文档不迁移：外部仓库路径保留原样，便于复查。

## 0. 结论摘要

1. Langfuse 把「自动评测」和「人工标注」都归一到同一张 **Score** 表，用 `source` 区分：`EVAL`（判官）/ `ANNOTATION`（人工）/ `API`。
2. 它**没有**「判官校准」成品：没有校准对象、没有人工复核判官的抽样队列、没有 gold label 闭环、没有多标注者共识。最接近的能力是一个通用的「两个 Score 对比」分析页（混淆矩阵、Cohen's κ、加权 F1、一致率），手动配置、按需查询、不持久化。
3. **生产 trace 没有 expectedOutput**，只有 dataset item 有。判官跑生产数据时没有内建参照物；Langfuse 给出的人工路径是「把 trace 提升为 dataset item，由人补 expectedOutput」。
4. 对 JoyMini 最有价值的借鉴不是某个功能，而是三条边界：
   - 分数与来源分离（`EVAL` vs `ANNOTATION`）；
   - 参照物（expected）只存在于「样本/数据集项」上，不污染生产记录；
   - 人工分与判官分挂在同一对象上才可比。

## 1. 数据模型：四层积木

### 1.1 Evaluator 与 EvaluatorVersion

- `Evaluator`：稳定身份（项目、名称、类型 `LLM_AS_JUDGE | CODE | DECISION_MODEL | FACET`、是否内置、暂停/阻塞状态）。
- `EvaluatorVersion`：不可变快照，含 `promptMessages`、`provider/model/modelParams`、`variableMapping`、`outputDefinition`。版本只追加，更新时内容有变化才升版本；运行期取最新版本，并把 `evaluatorVersionId` 写进分数元数据。
- 内置判官模板有独立目录（`managedTemplatesCatalog.ts`），内置 evaluator 不可编辑。
- 输出契约由数据描述并编译成结构校验：`NUMERIC` / `BOOLEAN` / `CATEGORICAL`，同时保留 `reasoning`。

关键文件：

- `packages/shared/prisma/schema.prisma`（`Evaluator`、`EvaluatorVersion`、`EvaluationRule`、`EvaluationRuleEvaluatorAssignment`）
- `web/src/features/evals/v2/server/evaluators/evaluatorRepository.ts`
- `packages/shared/src/features/evals/outputDefinition.ts`
- `packages/shared/src/server/evals/llmEvaluatorExecution.ts`

### 1.2 EvaluationRule（自动化规则）

- 规则承载 `targetObject`、`filter`、`sampling`、`delay`、`timeScope`。
- 一个规则可挂多个 evaluator，每个指派可覆盖变量映射。
- 触发来源：trace/dataset 旧路径、OTel 实时 observation、实验根 span、批量重跑。
- 采样只决定「判官跑不跑」（确定性哈希采样），与人工复核无关。

### 1.3 Score（ClickHouse）

一条统一的分数表，关键列：

```
id, project_id, trace_id, observation_id, session_id, dataset_run_id,
name, value, string_value, data_type, source, comment,
author_user_id, config_id, queue_id, execution_trace_id
```

- `source ∈ {API, EVAL, ANNOTATION}`；`EVAL` 只由内部 worker 写，公开 API 不能伪造。
- 人工分必须绑定 `ScoreConfig`（类型、范围、分类项），并记录 `author_user_id`、可选 `queue_id`。
- 判官分不需要 ScoreConfig，自带输出 schema；元数据里带 evaluator/rule/version/执行 trace。

### 1.4 AnnotationQueue

- 队列固定一组 `scoreConfigIds`（即人工复核的评分表），可选会话视图。
- 条目对象类型只有 `TRACE | OBSERVATION | SESSION`；状态只有 `PENDING | COMPLETED`。
- 入队方式：UI 手动、按当前筛选批量动作（一次性快照）、公开 API。**没有持续采样规则**。
- 取件靠 5 分钟锁，任意被指派的人拿下一个待办；同一对象同一评分项的人工分默认**后写覆盖**，没有多标注者冗余/共识。

### 1.5 Dataset / DatasetItem / Experiment

- `DatasetItem` 才有 `input`、`expectedOutput`、`metadata`、`sourceTraceId/sourceObservationId`，并带版本（`validFrom/validTo/isDeleted`）。
- 生产 trace 提升为 dataset item 是**手动策展**：UI「Add to datasets」预填输入/输出，人补 expectedOutput；或走公开 API。
- Experiment（= dataset run）按 item 跑 prompt/model，再派发 evaluator；evaluator 可通过变量映射拿到 `experimentItemExpectedOutput`。
- 实验表格把 `name-source-dataType` 作为列标识，人工分与判官分天然分列显示。

## 2. 判官执行链

```
规则/实验触发 → 组装评测对象变量（input/output/metadata/toolCalls，
                 实验项额外带 expectedOutput）
             → 编译 prompt 变量 → 调模型 → 按 outputDefinition 校验
             → 写 source=EVAL 的 Score（附 evaluator/version/rule 元数据）
```

- 生产 observation 的可用变量只有 observation 自身字段，**没有 expected 字段**；参照物只能由调用方塞进 input/output/metadata 或写进 prompt。
- UI 的「测试运行」与线上执行共用同一执行函数，保证所见即所跑；测试不落分数（只留内部判官 trace）。
- 判官因模型/鉴权/计费失败会被自动暂停并记录阻塞原因；不会因为人工一致率低而自动调整。

## 3. 人工标注链

1. 手动/批量/API 把 trace、observation 或 session 入队。
2. 标注者取件（锁 5 分钟），右侧表单按队列绑定的 ScoreConfig 渲染。
3. 保存即写 `source=ANNOTATION` 的 Score，立即进入表格、筛选、仪表盘和 Score Analytics。
4. 完成只改队列条目状态；不强制必须打分，没有「跳过 / 待复核 / 驳回」状态。
5. 人工分不修改 dataset、不触发 evaluator、不自动变成标签。

## 4. 人工 vs 判官：现有能力与边界

**有的能力**

- Score Analytics 的「两分数对比」：可直接选 `accuracy (EVAL)` 与 `accuracy (ANNOTATION)`，按同一挂载点（trace/observation/session/dataset_run）内连接。
- 指标：数值型 Pearson/Spearman、MAE/RMSE；分类型/布尔型混淆矩阵、Cohen's κ、加权 F1、一致率。
- 标注抽屉与实验面板会只读展示其他来源的分数，便于人眼对照。

**明确没有**

1. 没有校准对象/工作流：不能定义「用这批人工标签验证这个判官」。
2. 没有持久化的一致率、阈值、告警、判官质量门禁。
3. 不能由判官结果自动抽检进人工队列；队列也不会按「判官与人分歧」分层。
4. 没有多标注者共识；默认后写覆盖。
5. 没有标注覆盖率（只有单队列 pending/completed）。
6. 没有从人工纠正/标签回灌 dataset 或 evaluator 的闭环。
7. 没有把 rubric 作为独立版本对象；rubric 散落在 ScoreConfig 描述与判官 prompt 里。

## 5. 对本项目的启示

### 5.1 值得借

- **分数与来源分离**：人工分和判官分同表、同挂载点，用 source 区分；这是能做一致性统计的前提。
- **参照物只放在样本上**：expectedOutput 属于 dataset item，不属于生产 trace；判官通过变量映射拿参照物。
- **提升动作**：生产 trace → dataset item（人补 expected）是 Langfuse 给出的「历史数据如何进入评测」的标准答案，尽管它是手动策展。
- **判官版本审计**：evaluator identity 与不可变 version 分离，运行记录版本 id。
- **统计层可复用**：κ、加权 F1、混淆矩阵是现成口径，后续可在我们的一致率之上补充。

### 5.2 不该照搬

- 不照搬「纯手动策展」：我们的标注流程可以直接产出带期望的样本，减少二次搬运。
- 不照搬「Score 同表」的全部复杂度：ClickHouse + 多对象挂载是为通用可观测平台设计的，我们只需覆盖会话/用例。
- 不指望它提供校准闭环：这块它没有，我们要自己定义。

### 5.3 一句话对照

> Langfuse 证明了「人工分 + 判官分 + 同一对象」是可比较的；
> 也证明了「没有参照物，判官就无法判任务是否解决」。
> 它把补参照物的活留给了人（Add to dataset + expectedOutput）。

## 附：关键文件索引

| 主题 | 路径 |
|---|---|
| Prisma 模型 | `packages/shared/prisma/schema.prisma` |
| Output schema | `packages/shared/src/features/evals/outputDefinition.ts` |
| 判官执行 | `packages/shared/src/server/evals/llmEvaluatorExecution.ts` |
| Worker 执行 | `worker/src/features/evaluation/evalService.ts` |
| 实时 observation 评测 | `worker/src/features/evaluation/observationEval/scheduleObservationEvals.ts` |
| 分数来源/类型 | `packages/shared/src/domain/scores.ts` |
| 人工分写入 | `web/src/server/api/routers/scores.ts` |
| 标注队列 | `web/src/features/annotation-queues/server/annotationQueueItemsRouter.ts` |
| 数据集实验 | `web/src/features/experiments/server/router.ts` |
| 分数对比统计 | `web/src/features/score-analytics/lib/statistics-utils.ts` |
