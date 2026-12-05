# Tasks

## 1. 判官失败归类

- [x] 1.1 在 `apps/api/src/admin/ai-eval/dto/external-eval.dto.ts` 的 `JUDGE_ERROR_KINDS` 与 `JUDGE_FAILURE_KINDS` 加入 `network`；改 `apps/api/src/admin/rag/judge-input-spec.ts` 的 `classifyJudgeError()`，在 `output_format` 兜底前识别 `ECONNREFUSED`/`ENOTFOUND`/`ECONNRESET`/`EAI_AGAIN`/`socket`/`fetch failed`/5xx，`timeout` 判定保持在前。验证：单测覆盖网络错误、5xx、既有 `timeout`/`auth`/`rate_limit`/`policy` 归类不变，且未知文本仍为 `output_format`；`yarn workspace @lucky/api tsc --noEmit --pretty` 通过。[Req: 判官输出必须受结构化约束且可降级]
- [x] 1.2 核对 `apps/api/src/admin/ai-eval/ai-eval-judge.service.ts` 的失败路径：重试耗尽后抛出的错误必须携带 `classifyJudgeError()` 的 kind，且该条结果写 `judge_error`，MUST NOT 落 0 分或空结论。验证：单测断言判官端点返回连接失败时，抛出/记录的错误 `kind === 'network'` 且该条为 `judge_error`。[Req: 判官输出必须受结构化约束且可降级]

## 2. summary 与运行终态

- [x] 2.1 改 `apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts` 的 `buildExternalSummary()`：增加 `judgeUnavailable = judgeAttempted > 0 && (counts.correct + counts.incorrect) === 0`，`accuracy` 在无有效判定时继续为 null；`judgeErrorRate` 口径与 `harness`/`not_applicable` 排除规则不变。验证：单测覆盖全部失败 → `judgeUnavailable=true`、accuracy=null；部分失败 → `judgeUnavailable=false` 且失败率可见；全部 `not_applicable` → `judgeUnavailable=false`。[Req: 评测失败必须可见]
- [x] 2.2 改 `syncExternalRun()`：写 run 时 `status = summary.judgeUnavailable ? 'FAILED' : 'COMPLETED'`，结果行与判官尝试照常落库，并保留可读失败原因。验证：单测断言全失败同步后 run.status=FAILED 且结果行数量不变；正常同步仍为 COMPLETED。[Req: 评测失败必须可见]
- [x] 2.3 在 `executeRun()` 的完成分支加同义守卫：`total > 0 && solved + partial + unsolved === 0 && judgeErrors > 0` 时写 FAILED 并在 summary 标 `judgeUnavailable=true`，而不是 COMPLETED。验证：单测覆盖内部运行全判官失败 → FAILED；单条失败但其余成功 → COMPLETED。[Req: 评测失败必须可见]

## 3. 报告与页面

- [x] 3.1 `getRun()` 已通过 `{ ...run }` 透传 summary，无需改 API；在 `apps/admin-next/src/lib/ai-ops-eval.ts` 新增 `evalJudgeStatus(summary)`，返回 `ok | unavailable | unrecorded`：优先读 `summary.judgeUnavailable`；字段缺失但 `judged=0` 且有判官失败时归 `unrecorded`（旧运行无法区分「真不可用」与「当时没记录」）。验证：单测覆盖新运行、旧运行推断、正常运行三态。[Req: 评测失败必须可见]
- [x] 3.2 改 `apps/admin-next/src/app/(dashboard)/ai-ops/quality/page.tsx` 的 `EvalPanel` 运行头：`unavailable` 显示「判官不可用」、`unrecorded` 显示「判官状态未记录」，两种都不得把 `0/0` 或 0% 当结论；`ok` 维持现值。验证：本地启动管理端手工核对三态，且 admin-next 类型检查通过。[Req: 评测失败必须可见]

## 4. RAG harness 有效性

- [x] 4.1 改 `tools/eval/rag/run.py`：统计 `validCount` 与 `failedCount`（行含 `error` 即为失败），报告顶层增加 `valid`、`validReason`、`validCount`、`failedCount`；`validCount === 0` 时打印原因并 `return 2`，有效运行仍 `return 0`，参数/环境错误保留非零。验证：用全 403 的 base URL 跑一次，断言退出码 2 且报告 `valid=false`、`validReason` 可读；用正常 base URL 跑一次，断言退出码 0 且 `valid=true`。[Req: 发布证据必须可核验]
- [x] 4.2 `valid=false` 的阻断由 harness 退出码承担：CI/脚本调用 `run.py` 时按 exit 2 判失败，不得把该次报告当证据。当前没有页面/接口读取 RAG 报告 JSON，本 change 不新增消费者。验证：在调用脚本的 CI 步骤或 run-replay 包装脚本中确认 exit 2 会中断后续步骤；报告中 `valid=false` 与退出码一致。[Req: 发布证据必须可核验]

## 5. 集成验证

- [x] 5.1 用测试桩让判官对全部用例返回失败（模拟 250/250 `output_format`/`network`），走一次外部运行同步：断言 run.status=FAILED、summary.judgeUnavailable=true、accuracy=null，报告页显示「判官不可用」。验证：集成测试输出与页面截图/文本一致；`yarn workspace @lucky/api tsc --noEmit --pretty` 通过。[Req: 评测失败必须可见]
- [x] 5.2 用 129/129 403 的 RAG 运行验证：报告 `valid=false`、退出码 2、不得作为证据；再用部分失败场景验证 `valid=true` 且 `failedCount` 可见。验证：两份报告文件与退出码对照记录。[Req: 发布证据必须可核验]
- [x] 5.3 回归既有判官与评测测试：`cd apps/api && yarn jest src/admin/ai-eval src/admin/rag --runInBand` 全部通过；`yarn workspace @lucky/api tsc --noEmit --pretty` 无错误。验证：命令全绿，无新增跳过用例。[Req: 判官输出必须受结构化约束且可降级]

## Workflow follow-up

- 不重跑、不改写历史运行；旧报告读取时按回退规则显示未知，不做数据修复。
- 部署后各用一次判官不可达与全量 403 场景验证终态、页面提示与退出码，并把结果记入运行备注。
- 实现并验证通过后运行 `openspec archive judge-fail-closed`。
