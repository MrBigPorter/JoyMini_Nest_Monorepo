# Design

## Context

I1 已建好 `EvalEvaluator/Version`、`EvalRule`、`EvalRuleEvaluatorAssignment`、`EvalScore` 与运行时快照列；I2 让运行钉住数据集与变量映射版本。当前缺口在运行时：`EvalRuleService` 只做配置读写，注释明确「不执行采样/过滤」；`EvalScoreService` 的唯一键仍是三元组，且注释写明「本轮不接运行链路（I3 接入）」；内部运行在 `ai-eval-dataset.service.ts` 里对每条用例只调用一次 `AiEvalJudgeService.judge`，把结论写进 `AiEvalResult`。外部 harness 运行由客户端判分后整批上报，服务端只落结果与摘要。

约束：不改判官 prompt 文本与指标族/版本；不新增外部依赖；本地实现与验证，不做生产部署；管理端编辑面留到 I4，因此 I3 只提供执行能力与已有 API，不预置会改变默认成本的规则。

## Goals / Non-Goals

**Goals:**

- 让规则与指派真正驱动运行：过滤、确定性采样、延迟、多判官独立执行与落分。
- 输出定义驱动分数类型与校验，非法输出显式失败而不是 0 分。
- 由 `EvalScore` 单点计算模型间一致率，写进运行摘要供报告读取。
- 无生效指派时保持现有单判官行为与所有既有指标不变。

**Non-Goals:**

- 不在 I3 预置多判官规则，也不改外部 harness 的判官调用次数（成本翻倍留给 I4 显式启用）。
- 不做新供应商接入；只使用当前可解析的判官供应商配置。
- 不改管理端 UI、不改 `METRIC_SPEC_VERSION`、不做生产部署。

## Decisions

### D1. 规则执行独立成服务，运行链路只取「派发明细」

新增 `EvalRuleDispatchService`（`apps/api/src/admin/ai-eval/`），输入 `{ runId, caseId, runSource, caseMetadata, now }`，输出按规则分组的派发明细：`{ ruleId, ruleKey, ruleVersion, samplingSelected, excludedReason?, assignments: [{ assignmentId, evaluatorVersionId, evaluatorVersion }] }`。

- 规则选择：`targetObject` 与运行来源匹配（`INTERNAL_RUN` 对内部运行，`DATASET_ITEM` 对单条用例），取同 `ruleKey` 下未删除的最大版本。
- 过滤：对用例元数据做字段等值/集合匹配；不满足 → `excludedReason`，不进分母。
- 采样：`sha256(`${runId}:${caseId}:${ruleKey}:${ruleVersion}`)` 取前 8 个 hex 转 32 位无符号数，`/2^32 < sampling` 即选中；`sampling=1` 全量、`0` 全排除。同一输入在任意实例、任意重跑上结果一致。
- 延迟：派发前等待 `delayMs`；等待时长不得超过运行剩余预算，超出则该指派记 `delay_exceeds_run_budget` 跳过并留痕（不记 0 分）。

备选「把过滤/采样写进运行循环」被否：运行循环已经很长，规则语义会散落且无法单测。

### D2. 判官调用抽成按版本装配的 invoker

新增 `EvalJudgeInvoker`：接收一个 evaluator version，按版本内的 `promptTemplate`、`model`、`modelParams` 构建 LLM 调用，密钥沿用现有按供应商解析的环境配置。版本声明的供应商在当前进程无法解析（缺 key 或未知 baseURL）时，该指派记 `judge_unavailable` 并保留原因，不调用、不记 0 分。

备选「扩展 `AiEvalJudgeService` 接收版本覆盖」被否：任务判官与配置判官的生命周期、prompt 来源、结构化输出约束不同，硬合并会让两条链路互相牵连。

### D3. 输出定义解析器统一分数类型

新增 `parseScoreByOutputDefinition(definition, raw)`：

- `BOOLEAN`：接受 true/false 布尔或约定的文本/JSON 字段；无法解析 → 判官失败。
- `NUMERIC`：声明 `min/max` 时越界夹取并记录 `clamped=true`；缺少必需字段或非有限数 → 判官失败。
- `CATEGORICAL`：值必须在声明的枚举内；否则判官失败并保留原始输出。
- 判官失败统一抛 `JudgeOutputError`，由调用方落 `judge_error` 与失败类别，**不写 0 分**。

输出定义随判官版本不可变，历史结果按钉住版本解释；解析器不读取当前激活版本。

### D4. 分数唯一键扩展为「运行 + 用例 + 判官版本 + 指派键」

`EvalScore` 增加 `assignmentKey String @default("")`，写入时取 `assignmentId ?? ""`，唯一约束改为 `(runId, caseId, evaluatorVersionId, assignmentKey)`；迁移回填历史行为 `""`。

备选「PG `NULLS NOT DISTINCT`」被否：Prisma 无法表达该索引，迁移与 fake-Prisma 测试都会失去一致性；`assignmentKey` 用普通列即可覆盖历史与多指派两种形态。`EvalScoreService.write` 改用新复合唯一键，幂等与「不覆盖不同结果」语义不变。

### D5. 一致率由 EvalScore 单点计算

运行收尾时按 `caseId` 分组读取本次运行的 `EvalScore`：

- 每路结论归一化：BOOLEAN 取布尔值；CATEGORICAL 取分类；NUMERIC 按输出定义精度（默认 4 位小数）归一后比较。
- 一致 = 某用例所有参与判官结论完全相同；样本量 = 参与判官数 ≥ 2 的用例数。
- 样本量 < 2 → `status: "not_computable"`，`value: null`；不得输出 0%/100%。
- 写入 run summary 的 `judgeModelAgreement: { status, value, sampleSize, evaluators }`，并附各 evaluator 的成功/失败计数。
- 该字段是派生只读指标：不改 `AiEvalResult.verdict`、不改 accuracy、不进发布证据。

外部运行的判官由 harness 执行；若客户端没有上报多路分数，服务端只写 `not_computable`，报告如实展示，不伪造一致率。

### D6. 失败隔离与摘要

每个指派独立 `try/catch`：失败记 `judge_error` 与该 evaluator 的失败计数，继续下一个指派。某 evaluator 在本次运行中全部尝试失败 → 摘要标 `unavailable`；其他 evaluator 与整次运行照常完成。原有「全部判官失败」的运行级判定只作用于既有单判官路径，不因多判官扩展而放宽。

### D7. 兼容与开关

- 无生效规则/指派：完全走现有单判官路径，输出、摘要、指标逐字不变。
- 有生效指派：多判官路径额外写 `EvalScore` 与摘要字段；`AiEvalResult` 仍保留现有主判官结论，作为下游既有指标的来源。
- 摘要新增键在 quality contract 注册表登记为「有产出、有消费方」；`METRIC_SPEC_VERSION` 不变，因为派生字段不改变任何既有指标定义。
- harness 报告读取 `judgeModelAgreement`，缺省显示「不可计算」；`metrics-spec.mjs` 只增加读取/格式化函数，不改 `judgeAgreement` 现有口径。

## Risks / Trade-offs

- [多判官成本翻倍] → I3 不预置规则，默认零额外调用；由 I4 显式启用，且规则可先用 sampling 控量。
- [供应商配置不可解析导致指派不可用] → 记 `judge_unavailable` 并在摘要可见，不静默记 0 分；测试覆盖缺 key 场景。
- [延迟拖慢运行] → 延迟受运行剩余预算约束，超预算记原因跳过；单测覆盖边界。
- [数值一致率对精度敏感] → 统一按输出定义精度归一化后比较，避免浮点尾差造成假分歧。
- [唯一键迁移影响历史行] → 先加列并回填 `""`，再建唯一索引；回滚只删索引与列，旧代码不读新列即可恢复。
- [外部运行拿不到多路分数] → 如实标 `not_computable`，不用重复采样冒充模型间一致率。

## Migration Plan

1. expand：新增 `eval_scores.assignment_key`（非空，默认 `""`）与对应复合唯一索引；保留旧三元组索引一个版本周期。
2. backfill：迁移内把既有行 `assignment_key` 置 `""`（默认值覆盖，无业务改写）。
3. switch：`EvalScoreService.write` 切换到新唯一键；写路径同时写 `assignmentId` 与 `assignmentKey`。
4. contract：确认无旧读者后，再在后续 change 删除旧三元组唯一索引。
5. rollback：代码回滚后旧服务不读 `assignment_key`，新索引不影响写入；必要时删除新索引与列，历史分数内容不变。

## Open Questions

无。数值比较精度、延迟预算与外部运行的一致率口径已在上面的决策中定死；若 I4 需要调整，按新版本处理。
