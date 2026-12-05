# Design

## Context

现状（只列影响方案的事实）：

- 日快照由 `apps/api/src/admin/ai-ops/ai-ops-snapshot.service.ts` 计算，按 UTC 日 delete+create 写入 `AiOpsMetricDaily`（唯一键 `day, metric, dimension, dimensionValue`，另有未使用的 `meta Json?`）。当前 `session_volume` / `handoff_rate` 用 `NOT_SIMULATION_TRAFFIC`（排除 sim），`action_success_rate` / 反馈 / SLA / 用量没有流量过滤，延迟与意图只按 `ai_traces.source = 'production'`。
- 主 spec `openspec/specs/admin-ai/problem-analysis/spec.md` 明确 `simulation_support_v1` 计入业务、业务分母包含 sim；现有快照测试却断言 sim 被排除，属于既有口径漂移。
- `apps/api/src/common/ai/traffic-source.ts` 已有 `real / sim / acceptance` 判定与 `BUSINESS_TRAFFIC = NOT_ACCEPTANCE_TRAFFIC`；`AiTrace`、`AiActionRequest`、`AiAnswerFeedback` 都带 `conversationId`；`SupportSlaSnapshot` 是全局 `bucket`，`AiUsageDaily` 是 `(userId, date)`，二者无法归属会话。
- 已有审计载体：`AdminOperationLog`（module/action/details/adminId/adminName/requestIp/createdAt）与 `FlowBindingAuditLog`。既有写入示例（KYC）在业务事务内直接 `create`；业务事务内任一语句失败会整体中止，审计失败会连带业务失败。`OperationLogService.getList` 已支持 `page/pageSize/adminId/action/keyword/startDate/endDate`。
- 真实存在的簇/告警写接口只有：`PATCH /clusters/:id`（`status/ownerAdminId/fixType/suggestedCause`）、`POST /clusters/:id/regression`、`PATCH /alerts/:id/ack`。不存在创建/合并/撤销簇、撤销告警的接口。
- `KnowledgePrompt` / `KnowledgePromptVersion` 已存在，`version` 为 `Int`、`isActive` + `activeVersion` 表达生效版本；`activateVersion` 用批量 `$transaction`，无回滚入口。`PromptResolverService.mergeConfig()` 每轮直接查库，失败回落 TS 默认；`ai-customer.service.ts` 已把 `promptName / promptVersion` 写入 `AiTrace`。
- 评测 `promoteRun` 有完整前置校验与 `pg_advisory_xact_lock(4127401)`，但没有 `isBaseline` 守卫；`cancelRun` 用 `updateMany({status:'RUNNING'})` 幂等。
- `SystemConfig(key, value)` 已存在；发布门禁模式目前只来自部署 workflow 的 `eval_gate_mode` 输入或 `EVAL_GATE_MODE` 仓库变量，默认 advisory，应用侧无记录。`AiEvalRun.gateMode` 是依据门禁（off/shadow/enforce），与发布门禁不是同一个概念。

## Goals / Non-Goals

**Goals:**

- 快照业务分母只排除 acceptance（real+sim 计入），与主 spec 一致；排除范围与不可隔离项说清楚，不新增表/列。
- 所有治理写操作走同一审计写入与查询路径，写失败可观测且不阻塞主流程。
- Prompt 激活/回滚可追溯、并发安全、多实例一致，生效版本可被发布证据感知。
- 发布开关有单一应用侧记录与审计，部署读取证据值并可安全回落。

**Non-Goals:**

- 不新增审计表、不改 Prisma schema、不新增环境变量。
- 只改 `.github/workflows/deploy-backend.yml` 一处发布开关读取（已批准）；不做发布百分比灰度、审计保留期/归档、Flutter 端。
- 不把 Prompt 激活改造成完整发布闸门（只要求 `promptVer` 变化可被证据校验感知）。
- 不补齐尚不存在的簇/告警接口；新增接口时按同一契约审计。

## Decisions

### D1 快照验收隔离：只排除 acceptance，隔离范围按指标能力划分

- 业务分母改用 `BUSINESS_TRAFFIC`（real+sim），不再用 `NOT_SIMULATION_TRAFFIC`；`simulation_support_v1` 计入业务。这与主 spec 一致，但会抬高历史曲线，旧快照不自动重算。
- 计算前用 `traffic-source.ts` 的同一判定取该 UTC 日的 acceptance 会话 id 集合（当日创建或当日有 trace 的会话并集），并逐指标排除：
  - `session_volume` / `handoff_rate`：会话计数按 `BUSINESS_TRAFFIC` 过滤；
  - `action_success_rate`：`AiActionRequest.conversationId` 不在 acceptance 集合；
  - 反馈：`AiAnswerFeedback.conversationId` 不在 acceptance 集合；
  - 延迟 / 意图：trace 查询追加 `conversationId` 排除（可用子查询或一次取集合后在内存过滤）；
  - `session_volume_sim`：保持 sim-only 口径不变。
- `SupportSlaSnapshot`（全局分钟桶）与 `AiUsageDaily`（用户/日）没有会话关联，**不排除**，保持现有口径；写入时在 `AiOpsMetricDaily.meta` 标注 `{ isolation: 'unavailable', reason: 'acceptance-not-attributable' }`。
- 排除计数继续写独立行 `acceptance_excluded_conversations` / `acceptance_excluded_events`（dimension=source、dimensionValue=acceptance），`meta` 标 `{ kind: 'diagnostic' }`；趋势服务按 `METRIC_ORDER` 白名单只输出业务曲线，诊断行不进业务序列，可在诊断区读取。
- 既有测试 `ai-ops-snapshot.service.spec.ts` 的「sim 被排除」断言改为「sim 计入、acceptance 排除」；补 SLA/用量不可隔离用例。
- 备选：给 `AiOpsMetricDaily` 加排除列——拒绝，属 schema 变更且超出本 change。

### D2 审计写入：业务提交后 best-effort，独立连接

- 新增轻量 `AuditLogService.record({ module, action, target, from, to, reason, actorId, actorName, ip })`：把 target/from/to/reason 序列化进 `AdminOperationLog.details`。
- **调用点在业务事务提交之后**，用 `PrismaService` 的独立查询写入；不加入业务 `$transaction`。写失败只 `logger.error` 并递增 `ai_audit_write_failures_total{module,action}`，不向调用方抛错。既有 KYC 事务内审计不在本 change。
- actor：控制器已有 `@CurrentUserId()`，`AuditLogService` 用该 id 查 `AdminUser.username` 作为 `adminName`；查询失败不影响主流程，`adminName` 退化为 `unknown:<id>` 并 WARN。`details` 里同时保留 `actorId`。
- 模块/动作常量：
  - `ai-ops-clusters`：`update-status`、`assign-owner`、`set-fix-type`、`create-regression`
  - `ai-ops-alerts`：`ack`
  - `ai-eval`：`promote`、`cancel`、`set-release-gate-mode`
  - `ai-prompt`：`activate`、`rollback`
- promote 在加锁后的合法状态校验里补 `isBaseline` 检查：已是基线直接返回当前结果，不写第二条审计；cancel 只在 `updateMany.count > 0` 时写。
- Flow 绑定继续写 `FlowBindingAuditLog`，不迁移历史数据。
- 备选：新建统一审计表——拒绝，需 schema 变更。

### D3 审计查询：复用 `OperationLogService`，两来源分视图

- 扩展 `OperationLogService.getList`：`module` 支持白名单数组，保留 action/keyword/时间过滤，返回 list/total/page/pageSize；排序用 `createdAt desc, id desc` 保证稳定。
- 归一化：把 `details` 解析为 `target/from/to/reason`，解析失败保留原始 `details`；响应带 `source: 'operation-log'`。flow 绑定查询仍走既有 `FlowBindingAuditLog` 入口，响应带 `source: 'flow-binding'`。
- admin-next 的 AI 治理审计视图按来源分 tab 或分区展示；**不把两表拼进同一 offset 分页**。若将来要统一时间线，先按各自游标取页再合并。
- 备选：各模块各自提供审计接口——拒绝，查询分散且无法覆盖全部治理操作。

### D4 Prompt 激活/回滚：复用版本表，串行化同一提示词的激活

- 新增 `rollback`：在 `version < activeVersion` 中取最大版本重新激活；不存在更早版本时抛可读的 `BizException`（如「没有可回滚的历史版本」），active 不变且不写审计。
- `activateVersion` 改为交互式事务：事务内先 `pg_advisory_xact_lock(hashtext(promptId))`，再 deactivate + activate + 更新 `activeVersion`，消除双 active 竞态。
- 激活与回滚成功、事务提交后调用 `AuditLogService.record`（module `ai-prompt`）。
- 历史版本只读；不提供修改/删除版本接口（现状已如此，补契约测试防回归）。
- 备选：数据库部分唯一索引保证单 active——需 schema 变更，拒绝。

### D5 多实例一致与可观测：不引入缓存，按轮读库

- `PromptResolverService` 保持每轮查库，不做进程内缓存，天然满足「1 分钟内一致」；`activateVersion` 的 TODO（全局 configVersion 热更新）不实现。
- `ai-customer.service.ts` 已把 `promptBinding` 的 `name/version` 写入 `AiTrace.promptName / promptVersion`；本 change 只补回归测试验证两实例记录同一版本，不重复实现写入。
- 查询失败保留现有回退 TS 默认行为，日志提到 WARN，递增 `ai_prompt_resolve_failures_total`；回落时 `promptBinding` 为空，`AiTrace` 版本记为未使用数据库版本（null），不得伪装成已生效版本。
- 备选：60s TTL 缓存——增加失效窗口与一致性讨论，收益不足，拒绝。

### D6 发布开关：应用侧单一记录，证据暴露值，workflow 读取并可回落

- `SystemConfig` 键 `ai.eval.release_gate_mode`，取值 `advisory | enforce`；缺失或非法一律按 `advisory` 并 WARN。
- 管理员读写接口（ADMIN/SUPER_ADMIN），写入成功后用 `AuditLogService.record`（module `ai-eval`，action `set-release-gate-mode`，from/to 记录模式变化）；读取不缓存。
- 发布证据响应增加 `releaseGateMode` 字段（当前应用开关值），**不使用 `gateMode`**，避免与 `AiEvalRun.gateMode`（依据门禁 off/shadow/enforce）混淆。
- `deploy-backend.yml` 判定顺序：
  1. 证据中存在合法 `releaseGateMode` → 使用该值；
  2. 证据不可达或字段缺失 → 本次部署输入 `eval_gate_mode` → 仓库变量 `EVAL_GATE_MODE` → `advisory`；
  3. 证据中字段存在但非法 → `advisory` + 告警，不回落到更严格的输入。
- 现有输入校验（advisory|enforce）保留；workflow 只改读取与判定顺序，不改发布步骤。
- 风险：workflow 依赖证据端点。发布顺序为先 api（证据字段）→ admin-next → workflow，回落逻辑保证字段未上线时不破坏现有发布。
- 备选：让应用端点直接阻断 CI——需要额外凭据且超出边界，拒绝。

### D7 promptVer 感知：复用现有版本清单

- `release-manifest.service.currentPromptVersion()` 已从 DB active 版本计算；激活/回滚后值变化，旧证据的 `promptVer` 校验自动判不通过，无需新逻辑。

## Risks / Trade-offs

- [sim 口径改变] → 历史曲线抬升、旧快照不重算；发布说明注明，既有测试同步改断言。
- [acceptance 会话集合扫描] → 限定 UTC 日窗口，用既有会话/trace 索引一次查出；集合过大时分批过滤。
- [审计 actor 查名多一次 DB 读] → 只在新治理写操作发生，量小；查名失败降级不阻塞。
- [审计 details 为自由 JSON] → 统一序列化与解析，解析失败保留原文。
- [应用开关与 workflow 双源残留] → 证据值优先 + 回落顺序明确；发布流程先对齐再部署。
- [`AdminOperationLog` 持续增长] → 保留期/归档不在本 change；查询强制时间范围与分页。
- [SLA/用量不可隔离] → 明确标注，不声称已排除；避免把全局指标误当业务指标。

## Migration Plan

1. 先发布 api（快照口径、审计服务、Prompt rollback、开关接口、证据 `releaseGateMode`），再发布 admin-next（审计视图、回滚入口、开关展示），最后改 workflow 读取证据值。
2. 无 schema 变更、无数据回填；旧快照不重算，新口径从下一次快照任务起生效（历史重算走既有手工补跑入口）。
3. 回滚：回退代码即可；`SystemConfig` 新增键与审计行不影响旧逻辑，保留无害；workflow 的回落逻辑保证证据字段缺失时行为不变。
4. Prompt 回滚使用新增入口，等价于重新激活更早版本，可再次回滚。

## Verification

| Requirement | 验证 |
| --- | --- |
| 运营指标必须按完整 UTC 日留存并可重算 | 快照单测：real+sim 进分母、acceptance 排除、sim-only 日不被排除、只有 acceptance 日可归属指标为 null、SLA/用量带不可隔离标注；重算幂等 |
| 证据门禁必须区分告警与阻断 | 开关服务单测：缺失/非法→advisory；切换写审计；证据响应带 `releaseGateMode`；workflow 手工演练：证据值优先、缺失回落、非法不阻断 |
| 审计必须可查询 | 审计服务与查询单测：真实簇/告警操作、promote/cancel、Prompt 激活/回滚可查；写失败不抛错且计数 +1；既有 flow 查询不变 |
| 簇与告警操作必须可审计 | 簇/告警服务单测：状态/负责人/修复类型、转回归、告警确认各产生一条记录 |
| 评测晋升与取消必须可审计 | promote/cancel 单测：成功留痕；重复 promote/cancel 无第二条 |
| 提示词版本必须可激活且可回滚 | 激活/回滚单测 + 并发激活：至多一个 active；无可回滚版本报错且不改 active；审计 from/to |
| 生效版本必须多实例一致且可观测 | resolver 单测：按轮读库、失败回退并告警；两实例记录同一 `promptName/version` |
