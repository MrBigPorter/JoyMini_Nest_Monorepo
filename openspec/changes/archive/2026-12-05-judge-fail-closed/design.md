# Design

## Context

见 `proposal.md` 的 Why。当前实现约束：

- 判官调用失败在 `apps/api/src/admin/ai-eval/ai-eval-judge.service.ts` 里统一抛 `ServiceUnavailableException`，失败类别由 `apps/api/src/admin/rag/judge-input-spec.ts` 的 `classifyJudgeError()` 从错误文本推断；该函数最后无条件回退 `output_format`，网络错误（`ECONNREFUSED`/`ENOTFOUND`/5xx）因此被误记成格式错误。
- 外部运行的 summary 由 `ai-eval-dataset.service.ts` 的 `buildExternalSummary()` 生成：`judgeErrorRate` 只统计 `JUDGE_FAILURE_KINDS`，`accuracy` 在 `judged=0` 时为 null；但 summary 没有「判官不可用」标志。
- 外部结果同步在 `syncExternalRun()` 里无条件把 run 写成 `COMPLETED`（`ai-eval-dataset.service.ts:2270-2279`），所以 250/250 失败的运行仍是 COMPLETED。
- `JUDGE_ERROR_KINDS` / `JUDGE_FAILURE_KINDS` 在 `apps/api/src/admin/ai-eval/dto/external-eval.dto.ts`，已有 `timeout`/`auth`/`rate_limit`/`output_format`/`policy`，没有网络类。
- `tools/eval/rag/run.py` 的 `main()` 在单条异常时只写 `row["error"]` 并继续，最后无条件 `return 0`；报告没有 `valid` 字段，全量 403 时 `summarize()` 得到 `n=0` 的 0 命中。
- 质量页的 EvalPanel 读取运行 summary，既有 `quality-console` 契约要求未知不得显示为 0。

## Goals / Non-Goals

**Goals:**

- 判官不可用必须产生可观察的失败信号：失败类别、summary 标志、run 终态、页面提示四层一致。
- 网络类错误不再伪装成 `output_format`。
- 离线回归报告自带有效性声明，无效运行以非零退出，不能进入证据链。
- 不改 schema、不改判官提示词、不改评分模型、不改阈值数值。

**Non-Goals:**

- 不重跑或改写历史已完成的运行（运行结果不可变）；旧报告读取时做保守回退。
- 不引入判官重试策略或熔断器；本 change 只保证失败可见。
- 不改 `maxJudgeErrorRate` 的取值来源与基线登记逻辑（后者已正确拒绝超阈值运行）。

## Decisions

### 1. 新增 `network` 失败类别，并调整归类顺序

在 `external-eval.dto.ts` 的 `JUDGE_ERROR_KINDS` 与 `JUDGE_FAILURE_KINDS` 加入 `network`。`classifyJudgeError()` 在 `output_format` 兜底之前增加网络判定：

```ts
if (/econnrefused|enotfound|econnreset|eai_again|network|socket|fetch failed|5\d\d/.test(text))
  return 'network';
```

`timeout` 判定保持在网络判定之前，避免超时被误归为网络。理由：网络错误换 key 也不会变好，但它是「判官不可用」，必须与「输出格式不符合约定」区分；否则运营无法判断该重试还是改提示词。

### 2. external summary 增加 `judgeUnavailable`

`buildExternalSummary()` 计算：

```ts
const judged = counts.correct + counts.incorrect;
const judgeUnavailable = judgeAttempted > 0 && judged === 0;
```

保留既有 `judgeAttempted` / `judgeFailures` / `judgeErrorRate` 语义（`harness` / `not_applicable` 仍不计入失败率），summary 增加 `judgeUnavailable: boolean`。`accuracy` 继续在 `judged=0` 时为 null，不写 0。

理由：`judged=0` 可能是「全部失败」，也可能是「全部 not_applicable」；只有前者是判官不可用。用 `judgeAttempted > 0` 区分，避免把不需要判官的用例误报成故障。

### 3. 同步外部结果时按 summary 决定终态

`syncExternalRun()` 写 run 时：

```ts
status: summary.judgeUnavailable ? 'FAILED' : 'COMPLETED',
summary,
```

结果行与判官尝试照常落库（可复盘），但 run 不再以 COMPLETED 呈现。内部运行 `executeRun()` 的完成分支同样加守卫：`total > 0 && solved+partial+unsolved === 0 && judgeErrors > 0` 时写 FAILED + `judgeUnavailable=true`，而不是 COMPLETED。

理由：spec 允许「FAILED 或 judgeUnavailable=true」，选择 FAILED 是为了让现有按状态筛选的页面、证据校验与基线登记自动 fail-closed，不需要每个消费方再读新字段。

### 4. 质量页读取统一走 summary 新字段

`getRun()` 通过 `{ ...run }` 透传 summary，质量页据此读取 `judgeUnavailable`（缺失为未知）；RAG 报告页不消费该字段。EvalPanel：

- `judgeUnavailable=true` → 显示「判官不可用」，准确率显示「未知」，MUST NOT 显示 `0/0` 作为结论；
- `judgeUnavailable` 缺失但 `judged=0 && judgeAttempted>0`（旧运行）→ 按未知处理并标注「判官状态未记录」；
- 其余情况维持现有渲染。

理由：旧运行不可变，不能要求重跑才能正确显示；读取时用现有计数做一次保守推断即可。

### 5. RAG harness 输出有效性并区分退出码

`tools/eval/rag/run.py`：

- 统计 `failed = [row for row in rows if row.get("error")]`、`validCount = len(rows) - len(failed)`；
- 报告增加顶层 `valid`、`validReason`、`validCount`、`failedCount`；`valid = validCount > 0`；
- `valid=false` 时打印明确原因并 `return 2`（0 仍表示有效运行，命中率高低不影响退出码；1 留给参数/环境错误）。

当前没有页面/接口读取 RAG 报告 JSON；`valid=false` 的阻断由 harness 退出码承担（CI/脚本按 exit 2 判失败）。理由：exit code 是 CI 与脚本唯一可靠的判定信号；报告字段供人读与留档。

## Risks / Trade-offs

- [历史运行无 `judgeUnavailable`] → 读取时按 `judgeAttempted>0 && judged=0` 推断；字段缺失且计数也不足时显示「未记录」，不猜 0。
- [全部 `not_applicable` 被误判为不可用] → 用 `judgeAttempted > 0` 且 `judged=0` 判定；`not_applicable` 不计入 `judgeAttempted` 的失败口径，保持既有语义。
- [把网络错误归为 `network` 后改变历史失败率口径] → 只影响新运行；历史 summary 不变，报告页按原字段展示。
- [`valid=false` 让 CI 变红] → 这是期望行为；仅在全量请求失败/0 有效样本时触发，部分失败仍为 `valid=true` 并显示失败数。
- [run.status=FAILED 可能触发既有告警/统计] → 这正是 fail-closed 的目的；结果行仍完整保留，可复盘。

## Migration Plan

1. 先合失败类别与 summary 字段（纯增量，旧数据不受影响）。
2. 再合终态守卫；部署后用一次判官不可达的本地/预发运行验证 FAILED + 页面提示。
3. 最后合 RAG harness 的 `valid`/exit code，并在 CI 用全 403 场景验证 exit 2。
4. 回滚：恢复旧代码即可；旧运行的 summary 未被改写，新运行按新逻辑重算。
