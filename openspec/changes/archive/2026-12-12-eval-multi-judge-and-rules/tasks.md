# Tasks

## 1. 数据库与分数唯一键

- [x] 1.1 在 `apps/api/prisma/schema.prisma` 的 `EvalScore` 增加 `assignmentKey String @default("")`，把唯一约束改为 `(runId, caseId, evaluatorVersionId, assignmentKey)`；新增迁移并回填历史行 `assignment_key=''`；验证：`prisma migrate dev` 通过，迁移前后 `eval_scores` 行数一致。[Req: 判官分数记录必须唯一且幂等]
- [x] 1.2 更新 `EvalScoreService.write` 按新唯一键查询与幂等比较，写入时 `assignmentKey = assignmentId ?? ''`；验证：`eval-score.service.spec.ts` 覆盖「同指派重复写入幂等」「同版本不同指派各一条」「历史空指派可读写」三组用例。[Req: 判官分数记录必须唯一且幂等]

## 2. 规则派发：过滤、确定性采样与延迟

- [x] 2.1 新增 `EvalRuleDispatchService`，解析与运行来源匹配的生效规则、按 `ruleKey` 取最大未删除版本、执行字段过滤并返回 `excludedReason`；验证：新增单测覆盖匹配/不匹配来源、过滤命中与排除、无规则时返回空派发。[Req: 规则必须支持目标过滤、确定性采样与延迟]
- [x] 2.2 在派发服务实现确定性采样：`sha256(run:case:ruleKey:ruleVersion)` 前 8 hex 映射到 [0,1)，`sampling=1` 全量、`0` 全排除；验证：单测断言同一输入重复调用结果一致、0.5 比例在固定样本集上可复现、不同 runId 会改变选择。[Req: 规则必须支持目标过滤、确定性采样与延迟]
- [x] 2.3 实现延迟派发：按 `delayMs` 等待，超过运行剩余预算时记 `delay_exceeds_run_budget` 跳过且不记 0 分；验证：单测覆盖预算内等待与超预算跳过两种结果，派发明细带原因。[Req: 规则必须支持目标过滤、确定性采样与延迟]

## 3. 输出定义与分数解析

- [x] 3.1 新增 `parseScoreByOutputDefinition`，支持 BOOLEAN、NUMERIC（min/max 越界夹取并标记 `clamped`）、CATEGORICAL（枚举校验）；非法输出抛 `JudgeOutputError`；验证：单测覆盖三类合法、数值越界、非法分类、缺字段。[Req: 判官输出定义必须决定分数类型与校验]
- [x] 3.2 让输出定义校验失败进入 `judge_error` 路径并保留原始输出，MUST NOT 写 0 分；验证：单测断言失败时无 `EvalScore` 落库、失败类别为 `output_format`、原始输出被截断脱敏。[Req: 判官输出定义必须决定分数类型与校验]

## 4. 按版本装配的判官调用

- [x] 4.1 新增 `EvalJudgeInvoker`，按 evaluator version 的 prompt/model/modelParams 构建调用；供应商不可解析时抛可分类错误；验证：单测用假 LLM 断言 prompt 与模型来自版本、缺供应商配置时返回 `judge_unavailable` 且不记 0 分。[Req: 规则必须可挂多个判官版本并各自独立出分]
- [x] 4.2 每个指派独立执行与容错：一个指派失败不阻塞其他指派，运行继续；验证：单测构造两指派一失败一成功，断言成功指派正常落分、失败指派只留痕。[Req: 单个判官失败不得影响其他判官或整次运行]

## 5. 内部运行接线

- [x] 5.1 内部运行对每条用例先取派发明细，再按指派逐个调用 `EvalJudgeInvoker` 并写 `EvalScore`；无生效指派时完全保留现有单判官路径；验证：`ai-eval-dataset.service.spec.ts` 覆盖「无规则路径输出不变」与「两指派产生两条 score」。[Req: 规则必须可挂多个判官版本并各自独立出分]
- [x] 5.2 运行摘要增加各 evaluator 的尝试/成功/失败计数，某 evaluator 全部失败标 `unavailable` 且不改运行终态；验证：单测断言摘要字段与运行状态，既有单判官失败熔断用例仍通过。[Req: 单个判官失败不得影响其他判官或整次运行]

## 6. 模型间一致率

- [x] 6.1 运行收尾按 `caseId` 聚合 `EvalScore` 计算一致率（数值按输出定义精度归一），样本量 < 2 时写 `not_computable`；验证：单测覆盖一同一异 0.5、全部一致 1、只有一路不可计算。[Req: 报告必须展示模型间一致率且不进入单一 verdict]
- [x] 6.2 外部运行没有多路上报时写 `not_computable`，不伪造一致率；验证：`ai-eval-external.service.spec.ts` 断言摘要字段与运行状态不受影响。[Req: 报告必须展示模型间一致率且不进入单一 verdict]
- [x] 6.3 确认一致率不进入 `AiEvalResult.verdict` 与 accuracy；验证：单测断言写入一致率前后 `summary.accuracy` 与结果行 verdict 不变。[Req: 报告必须展示模型间一致率且不进入单一 verdict]

## 7. Harness 报告与契约

- [x] 7.1 `tools/eval/e2e/metrics-spec.mjs` 增加读取 `judgeModelAgreement` 的纯函数（不改 `judgeAgreement` 口径与 `METRIC_SPEC_VERSION`）；验证：`metrics-spec.test.mjs` 覆盖 measured/not_computable/缺字段三种输入。[Req: 报告必须展示模型间一致率且不进入单一 verdict]
- [x] 7.2 `tools/eval/e2e/report.mjs` 在 summary.md 展示模型间一致率与样本量，缺省显示「不可计算」；验证：`report.test.mjs` 断言三种输入的渲染文本。[Req: 报告必须展示模型间一致率且不进入单一 verdict]
- [x] 7.3 在 `quality-contract.registry.ts` 登记新增 summary 键（有产出、有消费方）；验证：`quality-contract.spec.ts` 通过，未登记键仍报错。[Req: 报告必须展示模型间一致率且不进入单一 verdict]

## 8. 集成验证与文档

- [x] 8.1 更新 `tools/eval/e2e/README.md` 与 `docs/AI-joymini/132-AI模块配置面全景对齐与迭代.md` 的 I3 章节：说明多判官如何启用、一致率口径与 `not_computable` 语义；验证：文档中的命令与字段名与实现一致。[Req: 规则必须可挂多个判官版本并各自独立出分]
- [x] 8.2 跑全量回归：`yarn workspace @lucky/api tsc --noEmit --pretty`、`jest src/admin/ai-eval src/admin/rag`、`node --test tools/eval/e2e`、`openspec validate eval-multi-judge-and-rules --strict`；验证：全部通过并记录套件/用例数。[Req: 判官分数记录必须唯一且幂等]

## Workflow follow-up

- 实现与验证通过后归档 `eval-multi-judge-and-rules`，把 delta 同步进 `openspec/specs/admin-ai/quality-loop/spec.md`。
- 归档后回填 living doc 的迭代状态与决策台账。
