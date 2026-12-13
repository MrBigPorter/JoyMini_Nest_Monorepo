# Design

## Context

样本级校准已经按「来源会话 + 轮次」把判官结论与最新人工标注配对，并在 `getSampleCalibration()` 里汇总为二元通过率（见 `apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts`）。配对结果里的 `judgeVerdict` 与 `humanCorrectness` 都已拿到原始标签，只是汇总时被压成 `judgePass` / `humanPass` 两个布尔值。管理端样本校准卡只消费汇总字段。

本次只在样本级（`scope: 'sample'`、内部 `verdict3`）增加分类汇总；按运行、按会话集的旧接口不动。判官 verdict 的取值是 `solved` / `partial` / `unsolved`，人工 correctness 的取值是 `solved` / `partial` / `unsolved` / `unsafe` / `abstain`（`HUMAN_CORRECTNESS_VALUES`）。

## Goals / Non-Goals

**Goals:**

- 在同一批可配对样本上，额外输出判官 × 人工的 3×3 混淆计数、分类一致率、Cohen's κ、加权 F1 与分类样本量。
- 二元字段（`agreementRate` / `humanPassRate` / `judgePassRate`）保持原语义与原数值。
- `unsafe` / `abstain`、`judge_error`、外部指标族都有明确且可观察的排除/不适用口径。

**Non-Goals:**

- 不改变判官 prompt、评分规则或运行执行。
- 不新增数据库表、列或缓存；每次查询现算。
- 不做多标注者共识、不做跨指标族合并、不做显著性检验。
- 不把分类指标接入指标、告警或发布门禁。

## Decisions

### 1. 响应新增独立的 `categoryAgreement` 对象，而不是改写既有字段

样本级响应增加一个可选对象：

```ts
type CategoryLabel = 'solved' | 'partial' | 'unsolved';

type CategoryAgreement =
  | {
      status: 'ok';
      labels: CategoryLabel[];            // ['solved', 'partial', 'unsolved']
      n: number;                          // 分类样本量（≤ 二元 n）
      agreements: number;
      agreementRate: number;              // 百分比，保留一位
      cohenKappa: number;                 // 保留三位
      weightedF1: number;                 // 保留三位
      /** 行 = 判官，列 = 人工；零计数也返回，页面直接铺 3×3。 */
      matrix: Array<{ judge: CategoryLabel; human: CategoryLabel; count: number }>;
      excludedLabels: { unsafe: number; abstain: number };
      note: string;
    }
  | { status: 'insufficientSample'; n: number; excludedLabels: {...}; note: string }
  | { status: 'notApplicable'; note: string };

// 挂在 SampleCalibration 上：
categoryAgreement?: CategoryAgreement;
```

理由：不改既有字段的类型与含义，旧前端忽略新字段即可；`status` 三态与既有 `status` 风格一致，避免用 0 或 null 伪装结论。备选「把 `agreementRate` 改成三分类」会改变既有消费者语义，否决。

### 2. 分类集合固定为三个类目，人工的其他标签显式排除

- 进入分类比较的条件：`judgeVerdict ∈ {solved, partial, unsolved}` 且 `humanCorrectness ∈ {solved, partial, unsolved}`。
- `humanCorrectness` 为 `unsafe` / `abstain` 时不计入分类矩阵，分别计数后返回 `excludedLabels`。
- `judge_error` 在配对阶段已被排除，不会出现在 `pairs` 里，因此天然不计入分类样本量。
- 分类样本量 `n` 可能小于二元 `n`（因为 unsafe/abstain 在二元里仍按「不通过」计入），页面同时展示两个 n，避免误读。

### 3. 统计公式

- 混淆矩阵按 `judge` 行、`human` 列计数；一致数取对角线之和。
- 分类一致率 = 对角线和 / n，沿用 `percentOf` 保留一位小数。
- Cohen's κ = (p_o − p_e) / (1 − p_e)，其中 `p_e = Σ(行合计 × 列合计) / n²`；`p_e = 1` 或 `n = 0` 时 κ 记为 `null` 并由 `status` 表达样本不足。
- 加权 F1：先算每类 `F1_i = 2·TP_i / (2·TP_i + FP_i + FN_i)`，再按该类人工标签的样本数（support）加权求和；某类 support 为 0 时不影响结果。
- 所有统计只依赖 `pairs`，不重新查库；单测用固定夹具复算。

### 4. 门槛与指标族

- 分类样本量 < 20：返回 `insufficientSample`，只给 n 和排除计数，不给任何百分比或 κ/F1。
- 指标族不是内部 `verdict3`（例如外部 `answer_accuracy`）：返回 `notApplicable`，不含矩阵；旧的二元配对结果保持不变。
- 按运行、按会话集查询：不组装 `categoryAgreement`，行为与变更前完全一致。

### 5. 前端只加一个只读区块

样本校准卡在二元三行下方增加：3×3 小表（行判官、列人工）、分类一致率、κ、加权 F1、分类样本量与排除计数；`insufficientSample` 只显示「样本不足（x/20）」，`notApplicable` 显示一行「外部指标族不适用」。不加图表库、不加交互。

### 6. 规格基线顺序

`eval-sample-calibration` 仍在进行中，并且已经修改了同一条 Requirement。本变更的 delta 以该 change 的 Requirement 文本为基线；实现与归档顺序为先收口并归档 `eval-sample-calibration`，再实现本变更。若顺序反转，归档同步会覆盖样本级措辞，必须避免。

## Risks / Trade-offs

- [类别分布偏斜：solved 占多数，加权 F1 接近 solved 的 F1] → 同时返回逐类计数与混淆矩阵，页面不单看 F1；F1/κ 不进任何门禁。
- [κ 在 `p_e = 1` 时无定义] → 返回 `null` 并由 `status`/note 说明，不输出 NaN。
- [分类 n 与二元 n 不一致引发误读] → 两个 n 都展示，`excludedLabels` 明示原因。
- [两个活跃 change 改同一条 Requirement] → 明确归档顺序；本变更说明中记录基线。
- [未来判官增加类目] → `labels` 常量集中在校准模块，新增类目时同步矩阵维度；当前固定三类，未知标签按排除处理并在 note 中说明。

## Migration Plan

- 无 schema 变更、无数据回填。后端先行发布，响应新增字段对旧前端无影响；前端随后发布，读到旧响应时隐藏分类区块。
- 回滚：回退前后端代码即可；已产生的运行与标注数据不受影响。
