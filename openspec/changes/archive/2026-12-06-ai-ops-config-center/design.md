# Design

## Context

See proposal.md - Why. 现状：AI 行为参数全部由 `process.env` 在调用点即时读取（功能开关、注入模式、检索阈值、配额等）或模块加载时固化为常量（意图阈值）。已有 `SystemConfigService` 读 `system_config` 表，但无版本、无审计、无缓存、无类型约束，不适合承载高风险 AI 参数。

约束：多实例部署；Redis 可能断开；DB 可能不可用；消费方大多是 per-message 热路径，必须同步取值。

## Goals / Non-Goals

**Goals:**

- 统一注册表 + DB 覆盖层 + env 兜底，写入有版本/审计/回滚。
- 热路径同步读取，进程内快照 + Redis 缓存 + TTL，不做同步 IO。
- 多实例收敛：写入后本实例立即生效、广播失效、TTL 兜底。
- 权限分级与危险项二次确认；密钥类键硬拒绝。

**Non-Goals:**

- 不做密钥托管（API key 仍走 env）。
- 不做通用 SystemConfig 迁移；只纳管注册表中的 AI 参数。
- 不做配置灰度/按租户覆盖；单租户。
- 不引入新的配置分发中间件（不新增依赖，复用 redis 客户端）。

## Decisions

### 1. 注册表在代码，DB 只存覆盖值

`ai-config.registry.ts` 声明 key/group/label/type/default/bounds/options/minRole/requiresConfirm/highRisk/appliesAt/env。未知 key 直接 400；密钥语义 key（`api_key|secret|token|password|dsn|database_url`）即使注册也拒绝。

理由：类型与边界属于代码契约，DB 只承担运营覆盖；避免运营把系统写坏。替代方案（DB 存元数据）无法保证与代码消费方同步。

### 2. 读取：进程内快照为主，Redis/DB 为刷新源

每实例维护 `Map<key, {value, version, source, stale, expiresAt}>`。`getSync(key)` 从不阻塞：命中且未过期直接返回；过期或缺失时返回最后已知值（缺失则 env/default），并 `setImmediate` 触发异步刷新。异步刷新顺序 Redis → DB → 保持旧值并标 stale。

TTL：普通项 15s，`highRisk` 项 5s。写入提交后：更新本实例快照 + 写 Redis（TTL 同上）+ publish `ai:config:invalidate`；订阅方收到后删除本地条目，下一次读取走刷新。pub/sub 创建失败只记日志，靠 TTL 收敛。

理由：消费方是同步函数（intent-router、retrieval、usage），不能 await。替代方案（全异步解析）会改动大量热路径签名。

### 3. 静态消费方经模块级运行时单例取配置

`ai-config.runtime.ts` 暴露 `setAiConfigRuntime(cache)`、`getAiConfig(key)`、`getAiConfigEntry(key)`。`AiConfigModule.onModuleInit` 注入实现。纯函数模块（injection-detector、intent-thresholds、rag-retrieval）在无 DI 时调用 `getAiConfig`，未初始化时回退 env/default，保证单测与启动早期安全。

### 4. 写入事务：CAS + 版本行 + 审计同事务

`PATCH` 要求 `expectedVersion`（未覆盖为 0）。事务内：`updateMany where {key, version}`（count≠1 → 409）或 create；插入 `ai_config_versions`（key+version 唯一）；`auditLog.recordTx`（fail-closed）。`rollback`/`reset` 复用同一写路径，`changeType` 区分并记录 `restoredFromVersion`。

替代方案（先读后写不加 where）存在丢更新；唯一索引作为第二道保险。

### 5. `appliesAt` 区分运行时与重启生效

模型名、判官模型在构造期解析，标记 `appliesAt: 'restart'`，页面显式提示；其余为 `runtime`。避免「改了没生效」的假象。

### 6. 首批纳管 26 项

- 开关（3）：`switches.feedbackUi`、`switches.evalEnabled`、`switches.evalTrigger`
- 安全（1）：`security.injectionMode`（enum off/log/enforce，SUPER_ADMIN + confirm + highRisk）
- 意图（6）：`intent.llmFallbackScore`、`intent.executionMinScore`、`intent.scoreMargin`、`intent.tieEpsilon`、`intent.vectorFusionWeight`、`intent.bm25FusionWeight`
- 检索（4）：`retrieval.relevanceFloor`、`retrieval.cjkVectorAnchor`、`retrieval.cjkRelevanceFloor`、`retrieval.lexicalMinScore`
- SLA（1）：`support.slaMinutes`
- 配额（2）：`usage.dailyTokenLimit`、`usage.sessionTokenLimit`
- 保留期（2）：`traces.retentionDays`、`eval.judgeAttemptRetentionDays`
- 模型（2）：`llm.model`、`eval.judgeModel`（restart）
- 评测门禁（5）：`eval.releaseGateMode`、`eval.maxJudgeErrorRate`、`eval.minJudgeAgreement`、`eval.maxHarnessFailureRate`、`eval.tokenBudget`

env 兜底变量沿用现有名字；默认值与现状一致，未覆盖时行为不变。`llm.model` 等由 env 推理默认值的项，只在 `source=db` 时覆盖，避免改变本地部署默认。

### 7. 权限与 API

`GET /admin/ai-config`、`/schema`、`/:key/versions`：VIEWER+；`PATCH`、`rollback`、`reset`：ADMIN+ 且服务层按 `minRole` 复核（危险项 SUPER_ADMIN），`requiresConfirm` 时必须 `confirm:true`。审计 module=`ai-config`，action=`config-update|config-rollback|config-reset`。

## Risks / Trade-offs

- [进程内快照导致短暂不一致] → 写入方立即更新自身；其他实例靠 pub/sub + TTL，规格已限定 15s/5s。
- [热路径同步读带来的旧值窗口] → 可接受；高风险项 TTL 5s 且写入广播。
- [25 项消费方改动面大] → 每项保留 env 兜底，未覆盖时逐字节等价；按模块分组提交/测试。
- [pub/sub 订阅连接与主连接分离] → 单独 client，失败不影响主流程。
- [JSON 值无编译期类型] → 写入前按注册表校验并归一化（number/bool/string/enum）。

## Migration Plan

1. 迁移建两表；无数据回填（空表 = 全部走 env/default）。
2. 部署后管理端可逐项覆盖；回滚 = 把 key reset 回默认。
3. 代码回退只需移除消费方读取；表数据可保留。
