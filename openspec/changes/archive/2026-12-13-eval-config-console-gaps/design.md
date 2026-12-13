# Design

## Context

I4 交付了评测配置管理端与配置 API（`POST admin/ai-eval/config/evaluators`、`POST .../rules`、`POST .../evaluators/:id/versions`、`POST .../assignments`），后端已具备创建、内置判官 400 拒绝、乐观并发 409、advisory lock 串行化与同事务审计。缺的是页面入口与运行快照；所以本 change 以「补 UI + 补一个运行快照字段写入 + 补上下文展示」为主，不新增配置模型。

## Goals / Non-Goals

- Goal：让运营只靠管理端完成「新建判官 → 新建规则 → 指派 → 运行 → 看结果并行动」的闭环。
- Non-Goal：不改判官判定逻辑与分数口径；不做规则 filter DSL/延迟；不新增外部依赖；不做生产部署。

## Decisions

### D1 判官与规则的新建入口只改前端

- 后端接口与 DTO 已存在：`CreateEvalEvaluatorDto`（key/name/promptTemplate/model/vendor/modelParams/outputDefinition/variableMapping）、`CreateEvalRuleVersionDto`（ruleKey/name/targetObject/sampling/delayMs/expectedVersion）。`EvalRuleService.appendVersion` 在 ruleKey 首次出现时 `currentVersion=0`，自然产出 v1。
- `apps/admin-next/src/api/index.ts` 已有 `createEvaluator`、`createEvaluatorVersion`、`appendRuleVersion`，本轮不扩 API。
- `eval-config-panel.tsx`：
  - `EvaluatorTab` 头部加「新建判官」按钮（`canWrite` 才渲染），打开一个与「复制为新版本」同字段的表单（无 base 版本），提交 `createEvaluator({..., reason})`；JSON 字段复用 `parseJsonObject` 校验。
  - `RulesTab` 的 `list.length === 0` 空态替换为「新建规则」表单（ruleKey、name、targetObject 下拉、sampling）；有规则时也在顶部保留同一入口，提交 `appendRuleVersion({ruleKey, name, targetObject, sampling, delayMs: 0, expectedVersion: 0})`。
  - 创建成功 `refresh()`；409 用现有 `mutationErrorMessage` 展示，不覆盖数据。

### D2 内置判官只读守卫

- `EvaluatorCard` 的「复制为新版本」按钮条件改为 `canWrite && evaluator.source !== 'BUILTIN'`；内置判官保留「版本历史」与「停用」。
- 后端 `EvalEvaluatorService.createVersion` 已对 BUILTIN 抛 400，不再改动；补一条 Jest 用例锁定该行为（防止未来被「统一处理」改坏）。

### D3 内部运行快照数据集版本

- `AiEvalDatasetService` 注入同模块的 `EvalDatasetVersionService`（`ai-eval.module.ts` 已注册）。
- `startRun` 在创建 run 之前调用 `datasetVersionService.publish(datasetId, createdBy)`：发布当前有效用例为不可变版本（内容 hash 相同则复用既有版本，避免重复），随后 run 写入 `datasetVersionId: published.version.id`。
- 发布只切换 `activeVersionId` 指针，不改用例数据；失败（数据集无用例等）在 `startRun` 前置校验阶段已拦住，异常照常冒泡为 4xx。
- `buildPinnedVersions` 增加 `taskJudge: { specVersion, model, vendor }`（取自 run 行已有的 `judgeSpecVersion/judgeModel/judgeVendor`，为空则不返回）；`eval-panel.tsx` 的「钉住版本」渲染优先展示 `datasetVersion` 与 `taskJudge`，规则派出的 evaluator 版本仍按 `eval_scores` 推导；历史 run 缺列仍显示「未记录」，不回填。

### D4 用例写操作后刷新版本历史

- `eval-panel.tsx` 的 `saveCase`/`removeCase`/`restoreCase` 成功后，若 `caseVersions?.caseId === item.id`，复用现有加载函数重新 `listCaseVersions(selectedId, item.id)`；否则维持现状。
- 不引入全局缓存失效，改动局限在单次操作回调。

### D5 运行结果的样本量与低分行动

- 运行详情读取 `summary.total / summary.judged / summary.judgeErrorRate` 展示「用例总数 / 判定成功 / 判官失败率」。
- 新常量 `EVAL_SMALL_SAMPLE_THRESHOLD = 20`（`eval-panel.tsx` 内，导出以便测试）；`summary.judged < 阈值` 时渲染「样本不足，仅供参考，不构成发版证据」。
- 未设置 `baselineRunId` 时展示「选择对比基线」按钮，`scrollIntoView` 到启动区的基线下拉（启动控件加 id `eval-start-controls`）；已有启动控件与 `evalRunOptionLabel` 复用。
- 结果行：unsolved/partial 行展开区展示 `result.case.answer`（原始回答）与 `result.case.expectedAnswer`（预期答案）；提供「发起新运行」按钮复用 `start()` 流程（整集重跑），按钮在 `RUNNING` 或非可写角色时禁用。单用例重跑端点不在本 change 范围。

### D6 新建写入的幂等与并发

- 后端行为已存在：判官 create 撞唯一键 → 409；规则 appendVersion 用 `pg_advisory_xact_lock(hashtext('eval-rule:'+ruleKey))` + `expectedVersion` 校验 → 409，不会重复建版本。本轮只补回归测试，不改实现。
- 前端创建按钮在请求中置 busy、禁用重复提交。

## Risks / Trade-offs

- 内部运行调用 `publish` 会把数据集激活指针切到当前内容；这是「发布即快照」的既定语义，但运营若手工激活过旧版本，启动运行会把它指回最新内容。缓解：发布内容 hash 相同则复用旧版本；在运行详情可见版本号与 hash。
- 样本量门槛是前端常量，不同页面口径可能漂移；本轮先固定 20（与校准最小样本一致），后续再迁配置中心。
- 低分行动用「整集重跑」而不是单用例重跑：成本更高但零新增后端路径，符合本轮范围。

## Migration

- 无 schema 变更：`ai_eval_runs.dataset_version_id` 已存在（外部 run 已在写），只是内部 run 之前未写。
- 历史 run 不回填，按「未记录」展示。

## Testing

- API：`eval-evaluator.service`/`eval-rule.service` 单测（重复 key 409、ruleKey 并发追加不重复）；`startRun` 快照断言（run.datasetVersionId 非空、同内容重复启动复用同一版本）。
- 前端：`eval-config-panel` 创建入口与内置判官守卫（可渲染断言）；`eval-panel` 版本历史刷新与样本量标注。
- 手动：admin-dev 完整走一遍创建判官/规则/指派 → 启动运行 → 查看钉住版本与样本量提示。
