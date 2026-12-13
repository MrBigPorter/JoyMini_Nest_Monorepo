# Proposal

## Why

外部运行（e2e harness）把判官结论落在 `answer_verdict`（correct / incorrect / judge_error），而判官校准只读 `verdict`，所以每轮验收跑完、会话也建立之后，校准卡仍然只有 0 条可配对样本。与此同时，标注队列固定按 7 天窗口 + 首问去重 + 30 条上限采样，运行关联的会话会被更早批次的同问会话遮蔽，无法按某次运行集中标注。两条断点叠加，「标注 → 校准」闭环无法用真实运行完成验收。

## What Changes

- 判官校准按指标族配对：内部运行读 `verdict`，外部运行读 `answer_verdict`；人工标注 `solved` 记为通过，`partial` / `unsolved` / `unsafe` / `abstain` 记为不通过；`judge_error` 记为不可用，不计入样本量 n，但在响应中单列可见。
- 运行级与会话级校准共用同一指标族 guard；会话集包含多个指标族时按族分组，不产出混合一致率；校准查询遇到数据库不可用返回 503 与可读原因，不得伪装成 0 样本。
- 标注队列支持显式 `runId`：只取该运行关联的会话，绕过 7 天窗口、首问去重与 30 条上限，逐行标记运行与用例；运行无关联会话返回 200 空集与原因，运行不存在返回 404。
- 管理端运行详情提供「去标注该运行会话」入口，进入后队列自动带 `runId`，并显示每条样本的运行/用例标识。
- 不改变判官判定逻辑、prompt、模型或分数口径；不变更 schema；不新增写路径。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `admin-ai/quality-loop`: `判官校准必须可计算且可见`——按指标族配对、外部运行使用 `answer_verdict`、`judge_error` 不计入 n、不混合指标族、数据库不可用 503。
- `admin-ai/quality-loop`: `生产标注样本必须从生产会话派生且可复现`——`runId` 作用域绕过窗口/去重/30 条上限、空运行与 404、运行详情入口。

## Impact

- API：`apps/api/src/admin/ai-eval/ai-eval-dataset.service.ts` 的运行级/会话级校准与汇总；`annotation-queue.service.ts` 的队列采样；`annotation-queue.controller.ts` 与 `ai-eval.controller.ts` 的查询参数和响应形状。
- admin-next：`ai-ops/annotations` 页面支持 `runId` 并展示运行/用例标识；`eval-panel` 运行详情增加「去标注」入口。
- DB：只读，无 schema 迁移；复用既有 `Conversation.evalRunId/evalCaseId` 与 `AiEvalResult.answerVerdict`。
- 测试：校准与队列单测新增外部运行、`runId` 作用域场景；内部运行口径保持回归。
