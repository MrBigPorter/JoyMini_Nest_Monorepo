# Design

## Context

I1–I3 已经把配置对象落库并版本化：`eval_evaluators` / `eval_evaluator_versions`、`eval_rules` / `eval_rule_evaluator_assignments`、`eval_dataset_versions`、`eval_variable_mappings`，以及 `eval_scores`。`admin/ai-eval/config` 已有读写接口，用例编辑（行级版本、软删、恢复、versions 查询）也已存在。管理端 `eval-panel.tsx` 目前只展示反馈与运行，没有配置编辑入口；写接口大多只有 `@Audit` 兜底拦截，没有期望版本校验，也没有把审计放进业务事务。

运行已经钉住 `datasetVersionId` / `variableMappingVersionId`，`summary` 里有 `judgeModelAgreement` 与 `evaluatorStats`；但运行详情没有把「判官版本 + 模型 + 分数类型」作为可展示字段拼出来。

约束：不新建 capability；不改 I1–I3 的版本与分数不变式；不新增外部依赖；管理端沿用现有 ADMIN / SUPER_ADMIN / VIEWER 权限模型与页面骨架。

## Goals / Non-Goals

**Goals:**

- 在现有质量控制台内提供可用的配置面：列表 → 版本历史 → 复制/激活/回滚；用例编辑与恢复。
- 写入路径统一带期望版本，冲突返回 409；重复复制/启停幂等。
- 每个配置写操作与审计同事务（`recordTx` fail-closed）。
- 运行详情与报告按快照展示钉住版本、模型与一致率。

**Non-Goals:**

- 不实现 CODE / DECISION_MODEL / FACET 判官、沙箱、远程实验触发。
- 不改版本表结构语义；必要索引走 expand 迁移。
- 不做多租户、组织级权限、生产部署。
- 不在 UI 里做 prompt 试跑或模型调用（沿用 harness / run 流程）。

## Decisions

### D1. 页面放在现有质量控制台，按角色分视图

在 `eval-panel.tsx` 的评测区新增「配置」子视图，复用现有 `useAiOpsRole`、`PageHeader`、错误横幅与请求封装；VIEWER 进入只读模式（按钮隐藏 + 接口仍兜底 403）。备选是新建独立路由，但会重复权限、导航与数据加载逻辑，收益不抵成本。

### D2. 复用 `admin/ai-eval/config` 控制器，只加必要读写

- 读：evaluator 列表/版本、规则/指派、数据集版本与用例 versions 已有；补「运行钉住的版本摘要」读取。
- 写：现有 `POST evaluators`、`POST versions`、`activate`、`deactivate`、`rules`、`assignments`、`DELETE assignments` 逐步加 `expectedVersion`；用例更新复用 `PATCH datasets/:id/cases/:caseId`，补 `expectedCaseVersion`。
- 不新建平行控制器，避免两套鉴权与审计入口。

### D3. 乐观并发用「条件更新 + 对象级 advisory lock」

写请求携带期望版本（evaluator 的 `activeVersion.version`、规则的当前 `version`、用例的 `caseVersion`）。事务内先按 key 取 `pg_advisory_xact_lock`，再 `updateMany({ where: { id, ...期望条件 } })`；`count === 0` 时抛 `ConflictException`（409）。备选是纯版本列比较，但缺少锁时两个事务可能同时通过读检查；advisory lock 与现有规则追加版本的做法一致。

复制新版本幂等：对 `(evaluatorId, promptHash, model, vendor, modelParams, outputDefinition, variableMapping)` 计算内容指纹；若最新版本指纹相同则返回该版本（`created=false`），否则新建。指派启停继续用 `upsert` 与 `disabledAt` 幂等。

### D4. 审计用 `recordTx`，写操作标 `risk: 'high'`

服务层在同一 `$transaction` 内调用 `AuditLogService.recordTx(tx, { module, action, target, from, to, reason })`，写失败直接抛出使事务回滚；控制器保留 `@Audit({ risk: 'high' })` 作为元数据与兜底告警。既有 `@Audit` 拦截器在服务已显式写审计时不会重复写（`markAuditHandled`）。

### D5. 用例编辑沿用行级版本，不引入新表

`updateCase` 已按「新行 + 旧行关闭」写入；本轮只补期望版本校验与 UI 表单（题干、expectedAnswer、标签、判分条件），删除/恢复沿用软删与 `restoreCase`。查重继续走现有规范化题干校验，冲突返回 400/409 并在表单提示。

### D6. 运行详情返回 `pinnedVersions`

`getRun` 在现有 select 上补 `datasetVersion`（版本号、hash）与 `variableMappingVersion`，并按本次运行 `EvalScore` 的去重 `evaluatorVersionId` 关联 evaluator 版本，返回 `{ evaluatorKey, version, model, vendor, scoreType }` 列表。UI 与 harness 报告都只读这份快照，不重新解析当前激活版本。

### D7. 一致率与版本展示复用既有字段

运行详情与报告直接读 `summary.judgeModelAgreement`（I3 已写入），缺字段或样本不足显示「不可计算」；不新增计算路径，避免两套口径。

## Risks / Trade-offs

- [期望版本让旧客户端写入失败] → 先在后端把 `expectedVersion` 设为可选：缺省时保持现状，UI 全量带上后再收紧为必填；用测试锁定两种行为。
- [内容指纹把「有意重复」判成幂等] → 指纹只用于「复制为新版本」入口；显式要求「总是新建」时可传 `force: true`，审计里记录该选择。
- [运行详情关联 EvalScore 增加查询] → 按 `runId` 聚合一次，版本表按 id 批量查；运行详情本来就有分页与上限，不引入 N+1。
- [审计同事务拉长事务] → 审计只写一行、无外部调用；高风险的配置写入本身已在一个事务内，锁粒度按对象 key，不跨对象。
- [VIEWER 仍可能看到敏感 prompt] → 沿用现有角色可见范围；prompt 不额外脱敏，但写按钮与接口均按角色拒绝。
