# JoyMini AI 评测与标注现状对标（基于 Langfuse 分析）

> 依据：[134-Langfuse 评测与标注架构分析](./134-Langfuse评测与标注架构分析.md)。
> 证据日期：2026-12-13。本文只做现状解析与方向论证，不改代码、不改 spec。
> 结论若被采纳，按项目流程先走 `/req-gate` 出 WHAT 简报，再开 OpenSpec change。

## 0. 结论

1. JoyMini 已经有一条能跑通的自动回归链：数据集用例 → 判官判分 → 汇总/基线对比。
2. 也有标注与校准：标注队列、`ai_eval_annotations`、运行级/会话集两级校准、指标族分组、n≥20 门槛。
3. 但三者之间缺一个统一概念——**样本**。现在用 `run` 充当容器：
   - 校准默认要求「标注必须来自某次运行」；
   - 历史会话（生产或 LIVE）没有运行关联，标注了也不能进校准；
   - 运行详情那张校准卡读的运行用例级标注，当前 UI 根本没有写入路径。
4. 这不是再补一条接线能解决的；需要把「样本」提升为一等对象，run 降级为批量组织方式。方向与 Langfuse 的做法一致：**参照物（expect）只放在样本上，人工分和判官分挂在同一样本上。**

## 1. 现状模块地图

### 1.1 数据集与用例

- `AiEvalDataset` / `AiEvalCase`：[schema.prisma:2647](../../apps/api/prisma/schema.prisma#L2647)、[:2669](../../apps/api/prisma/schema.prisma#L2669)。
- 用例字段：`question`、`answer`（历史回答）、`expect`（任务判分参照）、`expected`（兼容字段）、`expectedAnswer`（答案准确性判官参照）、版本与软删。
- 数据集版本：`EvalDatasetVersion` 发布即快照，run 启动时钉住版本；回滚只切 `activeVersionId`。

### 1.2 运行

- 模式：`STORED | LIVE | EXTERNAL`（[schema.prisma:2702](../../apps/api/prisma/schema.prisma#L2702)）。
- 启动：`startRun` 校验每条用例都有期望（`expect.mustMention` 或 `expected`），钉住数据集版本与判官 spec（[ai-eval-dataset.service.ts:1538](../../apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts#L1538)）。
- 执行（[executeRun:4109](../../apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts#L4109)）：
  - `STORED`：复用用例里保存的 `answer`，直接判。
  - `LIVE`：`runLiveCase` 调真实客服图 `testChat(question, evalUser, ..., sessionId)`，拿实际回答、检索依据、待确认卡后再判（[:5095](../../apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts#L5095)）。
  - `EXTERNAL`：由 `tools/eval/e2e` harness 分两段写入，不走队列。
- 结果：`AiEvalResult` 同时存 `verdict`（任务成功率族）与 `answerVerdict`（答案准确性族）、实际回答、检索证据、判官失败类型（[schema.prisma:2873](../../apps/api/prisma/schema.prisma#L2873)）。

### 1.3 判官

- 输入固定为 `{ question, answer, expectTask, pendingConfirm }`（[ai-eval-judge.service.ts:342](../../apps/api/src/admin/ai-eval/ai-eval-judge.service.ts#L342)）。
- `expectTask` 来自 `resolveExpectation`：优先 `expect`，否则把 `expected` 当成 `{ mustMention: [...] }`（[:5068](../../apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts#L5068)）。
- 没有期望就拒绝启动（每轮校验），因为判官无法判「任务是否解决」。

### 1.4 标注

- 表：`AiEvalAnnotation`，双目标模型（[schema.prisma:2914](../../apps/api/prisma/schema.prisma#L2914)）：
  - `targetType=run_case`：带 `runId + caseId`，`turn=0`；当前只有 `savePrelabel` 写入，人工 UI 不写。
  - `targetType=conversation`：带 `conversationId`，`turn≥1`；当前人工保存全部落这里。
- 队列两条来源（[annotation-queue.service.ts:258](../../apps/api/src/admin/ai-eval/annotation-queue.service.ts#L258)）：
  - 生产窗口：7 天窗口 + 首问去重 + 30 条上限（[:274](../../apps/api/src/admin/ai-eval/annotation-queue.service.ts#L274)）。
  - 显式 `runId`：取该运行关联的全部会话，绕过窗口/去重/上限；无关联会话返回 200 空集与原因（[:383](../../apps/api/src/admin/ai-eval/annotation-queue.service.ts#L383)）。
- 保存入口 `save()` 最终走 `saveToProduction()`：**永远写会话级标注**（[:762](../../apps/api/src/admin/ai-eval/annotation-queue.service.ts#L762)）。
- 前端：标注页读 `runId` 查询参数并显示运行/用例徽标；评测面板只在 `COMPLETED` 运行上显示「去标注该运行会话」（[eval-panel.tsx:1700](../../apps/admin-next/src/components/ai-ops/eval-panel.tsx#L1700)）。

### 1.5 校准

- 运行级：`getRunCalibration`，取 `runId + turn=0 + source=human` 的标注，与运行结果配对（[:2704](../../apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts#L2704)）。
- 会话集：`getConversationCalibration`，取 `targetType=conversation` 的标注，经 `Conversation.evalRunId/evalCaseId` 与 `AiEvalResult` 配对，再按指标族分组，每组独立过 20 条门槛（[:2820](../../apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts#L2820)）。
- 口径：人工 `solved` 通过，其余不通过；内部判官读 `verdict`，外部读 `answerVerdict`；`judge_error` 不计入 n。
- 规范边界：[quality-loop/spec.md:187](../../openspec/specs/admin-ai/quality-loop/spec.md#L187)「标注只用于校准判官、不得进入质量指标」；[:254](../../openspec/specs/admin-ai/quality-loop/spec.md#L254)「校准只用于评估判官、不得进入指标或发布证据」。

## 2. 与 Langfuse 逐项对照

| 概念 | Langfuse | JoyMini 现状 | 差距 |
|---|---|---|---|
| 判官定义 | Evaluator + 不可变版本 + 输出 schema | 判官 spec 版本 / prompt hash / 模型快照，存 run 上 | 基本对齐；判官定义本身未独立成版本对象 |
| 触发规则 | EvaluationRule（filter/sampling/timeScope） | 手动启动 run；EXTERNAL 由 harness 登记 | 无持续自动抽样评测 |
| 评分模型 | 统一 Score 表，`source=EVAL/ANNOTATION` | 判官分在 `AiEvalResult`，人工分在 `AiEvalAnnotation` | 两张表、两套语义；靠 run/case 隐式对齐 |
| 人工标注 | 队列 + ScoreConfig，挂 trace/observation/session | 队列 + 固定标签枚举，挂会话或运行用例 | 我们的标签枚举更贴合业务；但没有「样本」概念 |
| 标注队列抽样 | 手动/批量/API，无持续规则 | 生产窗口自动抽样 + runId 作用域 | 我们更强；但 runId 作用域只对外部运行有效 |
| 参照物 | `expectedOutput` 只在 dataset item | `expect/expected` 只在 `AiEvalCase` | **相同约束**：生产会话没有参照物 |
| 历史数据进入评测 | 手动 Add to dataset + 补 expected | 无入口；历史会话标注不进校准 | 缺「会话 → 样本」的提升动作 |
| 人工 vs 判官比对 | Score Analytics 两两对比（κ/F1/混淆矩阵），按需 | 一等对象：n/通过率/一致率/分歧，持久响应 | 我们更聚焦；但仅覆盖 run 关联样本 |
| 校准工作流 | 无 | 有，但绑死 run 关联 | 需要把绑定从 run 换成样本 |

## 3. 关键断点与证据

### 3.1 外部运行：链路已通

运行 `cmxknagyh004drr3zrfziu716`（EXTERNAL，50 条会话）：

- `queue?runId=...` → `meta.source=run`、`sampledConversations=50`、返回 50 行，每行带 `runId/evalCaseId`（不受 30 条上限）。
- 会话集校准 → 单分组 `answer_accuracy-v3`：`n=34`、`unavailable=16`、人工/判官通过率 94.1%、一致率 100%。
- 运行级校准 → `n=0`：这 50 条是 `turn=1` 会话标注，而运行级只读 `turn=0`。

结论：外部运行能标注、能校准，但数字只在会话集卡片上，不在运行详情卡上。

### 3.2 LIVE 运行：无法按运行标注

运行 `cmxltebuv0051rr409hj93p23`（LIVE，21 条）：

- 21 条全部判完，通过率 81%，判官失败率 0%。
- `Conversation.eval_run_id` 关联 **0 条**；`queue?runId=...` 返回 0 行，`reason: 该运行没有关联会话`。
- 运行详情「判官校准」卡显示 `可比对人工标注 0 条 / 样本不足（0/20）`。

原因：`testChat` 的 eval 会话不落 `Conversation` 关联；只有 EXTERNAL harness 会写 `eval_run_id/eval_case_id`。

### 3.3 写入路径不对称

- 人工 UI 只能写会话级标注（`saveToProduction`）。
- 运行用例级标注只有预标注（`savePrelabel`，`source=prelabel`，被校准排除）。
- 因此运行级校准卡在当前产品里没有人工数据来源，除非有历史/离线写入。

### 3.4 生产标注无法校准判官

- 生产窗口抽样的会话没有 run 关联，会话集校准把它们计入 `unlinked`，不进入一致率。
- 这些标注能发现问题、能导出，但不能回答「判官准不准」。
- 与 Langfuse 一样：没有参照物，判官无法判任务是否解决。

## 4. 根因

不是接线漏了一条，而是**三个概念被混在一起**：

1. **run**：批量组织与版本快照的单位。
2. **sample/用例**：question + answer + expect 的可判分单元。
3. **annotation**：人对某一个样本（或其会话轮次）的标签。

当前实现把「校准的前提」绑在 run 上，导致：

- 只有 run 产出的、且带关联的会话才能进校准；
- 历史会话永远缺一个 run；
- 补 run 关联（harness、runId 队列）变成不断打补丁；
- 参照物（expect）只存在于用例表，会话标注无法携带，于是历史会话即使标了也没法判。

## 5. 三条路线

| 路线 | 做法 | 优点 | 代价/风险 |
|---|---|---|---|
| **A. 样本中心（推荐）** | 标注历史会话时补 `expect`；会话变成样本；判官判样本；校准不再要求 run 关联 | 历史/外部/LIVE 统一；run 只做批量；与 Langfuse 的 dataset 思路一致 | 标注多一步；`expect` 要能挂在会话标注/新样本上；spec 与页面要改 |
| B. 无期望质量判官 | 判官不看定论，只评忠实度/有用性 | 不需要补期望 | 这是另一个指标，不能校准 verdict3，也不等于用户问题解决；会再开一套口径 |
| C. 维持现状 | 只校准外部 harness 运行 | 改动最少 | 历史会话与 LIVE 永久割裂；继续加补丁 |

## 6. 推荐目标模型（A）

### 6.1 样本定义

```
样本 = question + answer + expect + humanLabel + judgeVerdict
```

- `expect`：至少一条期望要点（可复用 `mustMention` 结构）。
- `humanLabel`：solved / partial / unsolved / unsafe / abstain。
- `judgeVerdict`：判官在同一份 question/answer/expect 上的结论。
- 样本可以是：
  - 数据集用例（天然有 expect）；
  - 外部运行关联的会话（harness 有用例）；
  - 历史生产会话经人工标注补 expect 后提升；
  - LIVE 运行的用例（可选，走 run_case 或提升为样本）。

### 6.2 流程

```
历史会话 / 外部会话 / 数据集用例
        → 样本（缺 expect 的由人工补）
        → 判官判样本（有 expect 才判）
        → 回归：批量判 → 分数 / 基线
        → 校准：同一样本 human vs judge → 一致率（按指标族）
```

- run 只负责「批量跑哪些样本、钉住哪个版本」，不再是校准前提。
- 校准仍只评估判官，不进入指标或发布证据（spec 边界不变）。
- 可复用现有 `AiEvalResult`、`AiEvalAnnotation`、指标族分组与 n≥20 门槛；不需要引入 Langfuse 的 ClickHouse Score 表。

### 6.3 与 Langfuse 的对应

| Langfuse | 我们的对应 |
|---|---|
| dataset item + expectedOutput | 样本 + expect |
| Add to dataset（人工策展） | 标注时补 expect（流程内完成） |
| Score `source=EVAL/ANNOTATION` | `AiEvalResult`（判官）+ `AiEvalAnnotation`（人工），按样本对齐 |
| Score Analytics κ/F1 | 现有二元一致率；κ/F1 作为后续增强 |

## 7. 最小闭环与变更边界（待批准后走 `/req-gate`）

**建议纳入最小闭环**

1. 会话标注可携带 `expect`（至少一条要点），或提供「提升为样本」动作生成带 expect 的用例。
2. 判官可对「会话样本」判分，结果可持久化并与人工标签配对。
3. 校准查询改为按样本对齐，不再要求 `Conversation.evalRunId`。
4. 标注页显示期望要点输入与「是否可校准」状态；运行详情入口语义与卡片口径对齐。

**建议排除**

- 不引入通用 Score 表/ClickHouse。
- 不改判官 prompt 与指标定义。
- 不做 κ/F1、不自动抽检进队列（可作为后续 change）。
- 不迁移历史 worksheet 数据。

**可能触达的文件（仅预估，批准后才列正式清单）**

- `apps/api/prisma/schema.prisma`（标注/样本字段）
- `apps/api/src/admin/ai-eval/annotation-queue.service.ts`（保存与提升）
- `apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts`（校准配对）
- `apps/admin-next/src/app/(dashboard)/ai-ops/annotations/page.tsx`（表单与状态）
- `apps/admin-next/src/components/ai-ops/eval-panel.tsx`（入口与卡片）
- `openspec/specs/admin-ai/quality-loop/spec.md`（口径变更）

## 8. 风险

1. **spec 口径**：从「run 关联」改成「样本」，影响 `判官校准必须可计算且可见` 与 `生产标注样本必须从生产会话派生且可复现` 两条 Requirement，必须走 change 声明。
2. **标注成本**：每条多写一句期望；需要预标注/相似问题复用降低负担，且必须允许人工确认。
3. **存量数据**：现有 50 条会话标注没有 expect，不能静默当成可校准；应标记为「不可校准」留档或回填。
4. **LIVE 语义**：LIVE 的 eval 会话是否落库、是否进入会话表，涉及数据口径，不能顺手改。
5. **不改变边界**：校准仍不是发布证据；不要借这次改动把人工标签塞进质量指标。

## 9. 待决问题

1. 第一步是否只做最小闭环（历史会话 + 样本 + 校准），还是连 LIVE 运行一起纳入。
2. 存量 50 条无 expect 的会话标注：标记留档，还是回填期望。
3. 运行详情那张运行级校准卡：保留并改造，还是被「按样本/按运行过滤」的新卡片替代。

## 10. 采纳方案（2026-12-13 落地，change: eval-sample-calibration）

按 Langfuse 既有模型实现最小闭环，不新建样本表、不引入统一 Score 表。

### 10.1 Langfuse 映射

| Langfuse | JoyMini 实现 |
|---|---|
| `DatasetItem.input / expectedOutput` | `AiEvalCase.question / answer / expect`（已同构） |
| `DatasetItem.sourceTraceId / sourceObservationId` | `AiEvalCase.sourceConversationId / sourceTurn`（本次新增，可空 + 索引） |
| `DatasetRunItem` 冻结 item 版本与 expectedOutput | `AiEvalRun` 钉 `datasetVersionId` + `datasetSnapshot`；`AiEvalResult(runId, caseId)` |
| Add observations to dataset | `POST admin/ai-eval/annotations/promote`：「提升为校准样本」 |
| Dataset experiment | 管理员显式触发的 `STORED` 运行（复用 `startRun/executeRun`） |
| Score source `EVAL` / `ANNOTATION` | 判官分 `AiEvalResult.verdict`；人工分 `AiEvalAnnotation.correctness` |
| Score Analytics 两分数配对 | `GET admin/ai-eval/annotations/calibration/samples?runId=`：按样本内连接，取混淆计数 + 一致率 |

### 10.2 写入口径（安全）

- 校准数据集固定名 `标注校准样本`，首次提升自动创建；`externalKey = conv:<conversationId>:turn:<n>`，靠 `(datasetId, externalKey)` 唯一键幂等。
- 提升时冻结该轮 `question/answer`，`expect` 必填至少一条 `mustMention`；同期望重复提升返回原样本，不同期望或样本已删除返回 409，空期望 400，轮次不可标注 404。
- 事务内加 advisory lock，写入 `AiEvalCase` + `AiEvalCaseVersion` + 审计日志；不改动原会话与标注行。
- 判分只在管理员点「运行校准判分」时触发，`STORED` 模式只调判官模型，不调聊天客服；同一数据集至多一条 RUNNING 沿用既有约束。

### 10.3 校准口径（准确）

- 校准取校准数据集最近一次 `COMPLETED` 的 `STORED` 运行（也可显式传 `runId`，必须属于该数据集）；一次校准不混合不同运行或指标族。
- 按 `sourceConversationId + sourceTurn` 配对同轮人工标注，同一轮多条只取最新一条；内部指标读 `verdict`，外部读 `answerVerdict`；`judge_error` 不计入 n。
- 未提升的会话标注、本次运行无结果的样本、判官未判定、人工侧不可用分别以 `unlinked / unmatched / unavailable / excluded` 返回，页面明示，不静默计入。
- n < 20 只返回「样本不足（n/20）」，不显示任何百分比；`ok` 才返回通过率、一致率与逐条分歧。
- 校准只用于评估判官，不进入指标或发布证据；数据库不可用返回 503。

### 10.4 与旧口径的关系

- 运行级（`getRunCalibration`）与会话集级（`getConversationCalibration`）保持原实现不变，外部运行结果不受影响；样本校准以独立卡片叠加，不替换。
- 存量无 `expect` 的会话标注不回填，在校准中显示为不可用原因（`unlinked`/`excluded`）。
- LIVE 运行落 `Conversation.evalRunId` 不在本次范围，留待单独 change。

### 10.5 已知边界

- 提升后会话继续变化不自动同步：样本保留提升时快照，溯源自 `sourceConversationId/sourceTurn`。
- 判分后改人工标签：校准反映查询时最新标签，卡片注明「人工分取查询时最新值」。
- 首版统计只做二元混淆计数与一致率，未做 Cohen's κ / 加权 F1；分类一致性见第 11 节（后续 change 补齐）。

## 11. 分类一致性（2026-12-13，change: eval-calibration-categorical-agreement）

二元通过率会把「判官 partial、人工 unsolved」这类差异吞掉。本节按 Langfuse Score Analytics 的两分数分类对比补齐三分类口径，二元字段保持原语义。

### 11.1 Langfuse 对应

| Langfuse Score Analytics | JoyMini 实现 |
|---|---|
| categorical score 混淆矩阵 | `categoryAgreement.matrix`：行 = 判官，列 = 人工，固定 3×3 |
| agreement rate | `categoryAgreement.agreementRate`：对角线和 / n |
| Cohen's κ | `categoryAgreement.cohenKappa` |
| weighted F1 | `categoryAgreement.weightedF1` |
| score class 可配置 | 固定 `solved / partial / unsolved`，不开放配置 |

### 11.2 类目与排除

- 进入矩阵的条件：判官 `verdict ∈ {solved, partial, unsolved}` 且人工 `correctness ∈ {solved, partial, unsolved}`。
- 人工 `unsafe / abstain` 不映射到三类，分别计入 `excludedLabels.unsafe / abstain`，不进入矩阵与分类分母。
- `judge_error` 在配对阶段已排除，天然不计入分类样本量。
- 分类样本量 `n` 可能小于二元 `n`（unsafe / abstain 在二元口径仍按不通过计入），页面上两个 n 同时展示。

### 11.3 公式

- 分类一致率 = 对角线和 / n，百分比保留一位小数。
- Cohen's κ = (p_o − p_e) / (1 − p_e)，其中 `p_e = Σ(行合计 × 列合计) / n²`（仅同类目相乘）；`p_e = 1` 或 `n = 0` 时 κ 无定义，返回 `null`。
- 加权 F1：每类 `F1_i = 2·TP_i / (2·TP_i + FP_i + FN_i)`，按该类人工标签 support（列合计）加权求和；某类 support 为 0 时该项不计入。
- 全部统计只依赖已配对样本，不额外查库；单测夹具可复算。

### 11.4 响应与门槛

- 样本级响应新增可选 `categoryAgreement`：`ok` 带矩阵、一致率、κ、加权 F1；`insufficientSample` 只带分类 n 与排除计数；外部指标族返回 `notApplicable`，不含矩阵。
- 分类门槛与二元一致为 20 条，但按分类 n 判定；二元 `ok` 不代表分类 `ok`。
- 按运行、按会话集查询不新增该字段，行为与变更前完全一致。
- 分类指标与二元一致率一样只用于评估判官口径，不进入指标、告警或发布证据。

### 11.5 取舍

- 加权 F1 按人工 support 加权：若人工标注中没有 partial（support = 0），partial 类的错误不会拉低 F1，可能出现「一致率 96.7% 但 F1 = 1.0」的偏乐观数字；需要与矩阵、κ 一起读。
- κ 对小样本和极端边际分布敏感；n 刚过 20 时只作趋势参考，不作为单次结论。
- 本 change 不改判官 prompt、评分规则、运行执行与旧二元口径，也不做自动重判或自动改标注。

