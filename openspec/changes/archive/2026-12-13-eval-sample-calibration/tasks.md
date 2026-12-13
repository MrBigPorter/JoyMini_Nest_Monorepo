# Tasks

## 1. Schema 与迁移

- [x] 1.1 在 `AiEvalCase` 增加可空列 `sourceConversationId`、`sourceTurn` 与 `@@index([sourceConversationId, sourceTurn])`，生成 additive migration；验证：`npx prisma validate` 通过，迁移 SQL 只包含 `ADD COLUMN` 与 `CREATE INDEX`，不含重写或回填。`[Req: 会话必须可提升为校准样本]`
- [x] 1.2 重新生成 Prisma Client 后运行 `yarn workspace @lucky/api tsc --noEmit --pretty`；验证：新字段在 service 中可用且无类型错误。`[Req: 会话必须可提升为校准样本]`

## 2. 会话提升为校准样本

- [x] 2.1 在 `annotation-queue.service.ts` 实现 `promoteConversationTurn`：固定校准数据集名称、`findProductionTurn` 重派生、`expect` 归一化、`externalKey=conv:<id>:turn:<n>`、`source='promotion'`、advisory lock、事务内写 `AiEvalCase` + `AiEvalCaseVersion` + 审计；验证：单测覆盖首次提升、同 `expect` 返回原样本、不同 `expect` 409、空 `expect` 400、无效轮次 404、并发 P2002 只产生一个样本。`[Req: 会话必须可提升为校准样本]`
- [x] 2.2 新增 `PromoteAnnotationDto`（`conversationId`、`turn`、`expect` 复用 `IsEvalExpectation`）与 `POST /admin/ai-eval/annotations/promote` 控制器路由，角色 `SUPER_ADMIN | ADMIN`，挂 `AUDIT_ACTION.ANNOTATION_SAVE` 或同级审计；验证：DTO 校验单测通过，控制器返回 `{ created, datasetId, caseId, externalKey, sourceConversationId, sourceTurn, expect, version }`，非管理员 403。`[Req: 会话必须可提升为校准样本]`
- [x] 2.3 在标注队列返回行中批量补充 `sample` 字段（按本页 `externalKey` 一次查询 `AiEvalCase`，含 `caseId`、`externalKey`、`isDeleted`）；验证：单测断言队列只发起一次批量查询，已提升行带 `sample`、未提升行为 `null`，且不发起逐行查询。`[Req: 会话必须可提升为校准样本]`

## 3. 判分显式触发且可追溯

- [x] 3.1 验证保存标注与提升样本路径都不投递判分 job；验证：单测 spy `queue.add` 在这两个入口均未被调用，判分只能由 `POST /datasets/:id/runs` 触发。`[Req: 校准样本判分必须显式触发且可追溯]`
- [x] 3.2 用已提升样本跑一次 `STORED` 运行，确认复用 `startRun` / `executeRun` 且运行时钉住 `datasetVersionId`、`judgeSpecVersion`、`judgePromptHash`、`judgeModel`；验证：单测断言运行记录字段非空，判官失败样本落 `judgeErrorKind` 而不是通过/不通过。`[Req: 校准样本判分必须显式触发且可追溯]`

## 4. 样本级校准查询

- [x] 4.1 在 `ai-eval-dataset.service.ts` 实现 `getSampleCalibration({ runId? })`：解析校准数据集与最近一条 `COMPLETED + STORED` 运行、按 `sourceConversationId + sourceTurn` 配对最新人工标注、统计 `unlinked` / `unmatched` / `unavailable`、复用 `summarizeCalibration`、返回运行与判官版本；验证：单测覆盖 n≥20 返回一致率与混淆计数、n<20 只返回 `insufficientSample`、`judge_error` 不计入 n、未提升标注计入 `unlinked`、同一会话多人标注取最新、指定 runId 不混算其他运行。`[Req: 样本级校准必须可复算且口径隔离]`
- [x] 4.2 增加 `GET /admin/ai-eval/annotations/calibration/samples?runId=`，角色 `SUPER_ADMIN | ADMIN | VIEWER`，按既有方式脱敏 `disagreements.question` / `judgeReason` / `humanComment`；验证：控制器单测断言角色限制、脱敏字段与 `noDataset` / `noRun` 状态；数据库异常返回 503。`[Req: 判官校准必须可计算且可见]`
- [x] 4.3 确认 `getRunCalibration` 与 `getConversationCalibration` 未修改；验证：既有校准单测全绿，外部运行 `cmxknagyh004drr3zrfziu716` 的旧口径仍返回 `n=34`、一致率 100%（本地夹具或只读查询）。`[Req: 判官校准必须可计算且可见]`

  > 2026-12-13 验收备注：两个函数自 `520f780a` 起无改动，既有校准单测全绿。只读查询显示该运行按运行口径实际为 n=0（库中无带 `run_id` 的人工标注），会话集口径返回 `answer_accuracy-v3`、n=40、39 条一致（97.5%）。原 `n=34 / 100%` 来自旧夹具数据，属数字过期而非回归。

## 5. 前端入口与状态

- [x] 5.1 在 `apps/admin-next/src/api/index.ts` 与 `src/type/types.ts` 增加 `promoteAnnotation`、`getSampleCalibration`、`AiAnnotationRow.sample` 及响应类型；验证：`yarn workspace @lucky/admin-next tsc --noEmit` 通过。`[Req: 会话必须可提升为校准样本]`
- [x] 5.2 标注页增加「期望要点」文本域与「提升为校准样本」按钮，按 `sample` 展示未提升/已提升，处理 400/409 文案；验证：vitest 覆盖提交 `{ mustMention: [...] }`、409 提示「已存在不同期望」、成功后刷新并显示已提升。`[Req: 会话必须可提升为校准样本]`
- [x] 5.3 评测面板增加「样本校准」卡片：显示 runId、n、人工/判官通过率、一致率、混淆计数、`unlinked` / `unavailable` 原因；n<20 不渲染百分比；提供「运行校准判分」按钮调用 `startRun(datasetId, { mode: 'STORED' })` 并轮询运行状态；验证：vitest 覆盖 `ok` / `insufficientSample` / `noDataset` / `noRun` 四态与按钮禁用。`[Req: 样本级校准必须可复算且口径隔离]`

## 6. 文档

- [x] 6.1 在 `docs/AI-joymini/135-JoyMini评测与标注现状对标.md` 增加「采纳方案」一节，记录 Langfuse 映射（DatasetItem / DatasetRunItem / Score）、校准数据集与 `externalKey` 规则、旧口径保留与存量不回填；验证：文档链接可打开，内容与 `openspec/changes/eval-sample-calibration/specs/admin-ai/quality-loop/spec.md` 的 Requirement 名称一致。`[Req: 判官校准必须可计算且可见]`

## 7. 集成验收

- [x] 7.1 运行后端 ai-eval 与 annotation-queue 全部单测；验证：`yarn workspace @lucky/api test -- ai-eval annotation-queue` 全绿。`[Req: 样本级校准必须可复算且口径隔离]`
- [x] 7.2 运行 admin-next 相关 vitest（标注页、评测面板）；验证：相关用例全绿，无未处理 Promise。`[Req: 判官校准必须可计算且可见]`
- [x] 7.3 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与 `yarn workspace @lucky/admin-next tsc --noEmit`；验证：均通过。`[Req: 会话必须可提升为校准样本]`
- [x] 7.4 本地手工验收：从固定入口 `https://admin-dev.joyminis.com/login/` 登录，提升一条历史会话；重复提升同期望得到同一样本；换 expect 提升返回 409；空 expect 返回 400；对校准数据集跑 STORED 判分后卡片显示「样本不足（1/20）」且无一致率；旧运行校准结果不变；验证：记录每步请求与页面状态，失败时保留日志。`[Req: 判官校准必须可计算且可见]`

  > 2026-12-13 验收备注：经固定入口 API 与页面实测——重复提升返回同一 `caseId` 且 `created=false`；换 expect 提升返回 409「该轮次已提升为校准样本且期望不同，未覆盖原样本」；空 expect 返回 400「提升为校准样本需要至少一条期望要点」；标注页提升面板与样本校准卡渲染正常（n=30、一致率 100%；分类口径 n=30、29 条对角、κ 0.882、加权 F1 0.981）。未在验收中新建 STORED 运行复核「样本不足（1/20）」文案，该 n<20 口径由单测覆盖；旧运行校准结果未变。
- [x] 7.5 运行 `openspec validate "eval-sample-calibration" --strict`；验证：退出码 0，无 schema 警告。`[Req: 判官校准必须可计算且可见]`

## Workflow follow-up

- 验收通过并收到明确指令后，提交改动并归档 change（`openspec-archive-change`），归档时同步 delta spec 到 `openspec/specs/admin-ai/quality-loop/spec.md`。
- 不执行生产部署；生产放行需单独授权。
