# Proposal

## Why

判官失败被静默吞掉：生产一次 EXTERNAL 运行 250/250 条判官都以 `output_format` 失败，运行仍标记 COMPLETED，准确率显示 `—（0/0）`，页面没有任何「判官不可用」提示。离线 RAG 回归更直接：129/129 请求 403，脚本仍 exit 0 并输出 `hit1=0`，一次无效运行被当成有效证据。判官不可用时必须显式失败，报告必须声明自身有效性，不能让 0/0 或 0 命中冒充结论。

## What Changes

- 判官全部尝试失败（`judgeAttempted > 0` 且 `judgedCount = 0`）时，run MUST 标 FAILED 或在 summary 明确 `judgeUnavailable=true`；`accuracy` MUST 为 null/未知，MUST NOT 以 `0/0` 或 0% 呈现。
- summary MUST 区分「逐条失败但仍有有效判分」与「整体不可用」；部分失败低于阈值时仍 COMPLETED 并逐条留痕。
- 判官失败类别新增 `network`（网络不可达/5xx），与既有 `timeout`、`auth`、`rate_limit`、`output_format`、`policy` 一起进入 `JUDGE_FAILURE_KINDS`；调用失败 MUST 显式记为 `judge_error` 并计入失败率，MUST NOT 静默降级为 0 分或空结论。
- 运行报告 MUST 声明 `valid`：全量请求失败（全 403/超时/0 有效样本）时标 `valid=false` 并让 harness 非零退出，MUST NOT 产出 0 命中结论作为证据；部分失败但有效样本大于 0 时标 `valid=true` 且失败数可见。
- 质量页读取 `judgeUnavailable`，按既有「未知不得显示为 0」契约显示「判官不可用」；RAG 报告的 `valid` 由 harness 报告与退出码承担，当前没有页面/接口消费。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `admin-ai/quality-loop`: 修改「评测失败必须可见」（整体不可用必须显式失败、accuracy 不得 0/0）与「判官输出必须受结构化约束且可降级」（新增 `network` 失败类别，调用失败不得静默降级）。
- `admin-ai/kb-regression`: 修改「发布证据必须可核验」（报告必须声明 `valid`，全量请求失败判为证据不通过并以非零退出）。

## Impact

- 代码：`apps/api/src/admin/ai-eval/`（`dto/external-eval.dto.ts` 的失败类别、`ai-eval-judge.service.ts` 的调用失败归类、`ai-eval-dataset.service.ts` 的运行终态与 external summary）。
- 工具：`tools/eval/rag/run.py` 的报告 `valid` 字段与 exit code。
- 前端：`apps/admin-next/.../ai-ops/quality` 的 EvalPanel 读取 `judgeUnavailable`；RAG `valid` 暂无页面消费，不新增页面；遵循既有 `quality-console` 契约。
- API：运行详情 summary 新增 `judgeUnavailable`，纯增量；`valid` 只写在 RAG 报告文件里，不进 API；不改路由与权限。
- 数据库：无 schema 变更。
- 依赖：不新增外部依赖；不改判官提示词、评分模型、基线阈值数值与环境变量。
