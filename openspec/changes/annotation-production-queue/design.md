# Design

## Context

见 `proposal.md` 的 Why。当前约束：

- 标注样本由 `AnnotationQueueService` 从 `tools/eval/conversation/annotations/worksheet-*.jsonl` 读取；生产镜像不含 `tools/`。
- 标签已落 `AiEvalAnnotation`，唯一键 `(runId, caseId, turn, labelerId)`；`runId` 是作用域字符串。
- 本地 `scripts/sample-conversations.ts` 与 `scripts/export-annotation-worksheet.ts` 已实现完整的会话抽样、分层、`pairTurns` 问答配对与确认卡合并，但只在命令行可用。
- 前端 `apps/admin-next/.../ai-ops/annotations/page.tsx` 只调用现有三个端点，`worksheet` 参数可选；不改前端意味着后端必须在缺省参数下自行回退。
- 生产流量包含模拟器会话（`aiMetadata.trafficSource='simulation_support_v1'`），本项目当前视为真实业务流量。

## Goals / Non-Goals

**Goals:**

- 在没有本地工作表时，用一次请求从生产库派生确定、可复现的标注样本。
- 复用现有抽样与配对口径，脚本与服务共用一份逻辑，避免双份实现漂移。
- 标签继续落既有表，作用域与唯一键语义清晰，且永不进入指标/校准。
- 空白、数据库失败、跨天窗口移动都有可解释行为。

**Non-Goals:**

- 不做 run 级标注入口（评测运行详情 → 标注），不接入判官校准。
- 不新增快照表/快照文件，不做历史样本不可变存档。
- 不改前端、不改 schema、不改模拟器、e2e harness、指标与校准。
- 不实现「反馈标错 → 待标注池」的自动回灌（属于 `ai-customer/quality-loop`）。

## Decisions

### 1. 派生查询而非快照（B1）

请求时从 `Conversation / ChatMessage / AiTrace / AiAnswerFeedback` 派生，不落快照表/文件。

- 理由：数据模型已覆盖全部字段；本地脚本已验证查询与配对；零迁移、零 PII 复制、零保留策略。
- 备选：JSONL 快照落持久卷（仍依赖文件与运维）、新表快照（迁移+回填+保留+PII 复制），均不选。

### 2. 自动回退 + 可选显式参数

`source` 缺省为 `auto`：先解析工作表，解析不到才走生产派生；显式 `source=worksheet|production` 仅用于排障。`traffic` 缺省 `all`，可选 `real|sim`。

- 理由：页面零改动即可工作；显式参数保留可测试性与运营手动兜底。
- 备选：只加显式参数（页面必须改）、只做隐式回退（无法强制生产路径），均不选。

### 3. 作用域按会话，不按日期

`runId = conversation:<conversationId>`，`caseId = conversationId`，`turn = 用户消息轮次`。

- 理由：窗口按天滑动时，同一会话不会因跨天产生新作用域而重复标注；唯一键天然稳定；多实例写入同一作用域同一行。
- 备选：`conversation:<date>`（跨天重复标注）、复用 `worksheet:` 前缀（语义混淆），均不选。

### 4. 确定性抽样

窗口 `[UTC 今天-7天, UTC 今天)`（默认 7 天、上限 30 天），以窗口结束日派生 `mulberry32` seed；候选按固定排序（会话 `createdAt asc, id asc`，消息 `seqId asc`，trace `createdAt desc, id desc`），分组 key 排序后轮转。默认最多 30 个会话、每会话最多 2 轮。

- 理由：同一天窗口不移动，同一 DB 状态下多实例结果一致；截止到昨天避免当天数据持续变化。
- 备选：包含今天（结果日间漂移）、随机抽样（不可复现），均不选。

### 5. 查询计划与复用

一次队列请求固定 5 条查询：会话（窗口 + SUPPORT + 流量条件）、消息（窗口内会话一次取回）、反馈计数 `groupBy`、最近意图 `findMany`、标注 `findMany`。流量条件复用 `apps/api/src/common/ai/handoff-rate.ts` 的 `SIMULATION_TRAFFIC` / `NOT_SIMULATION_TRAFFIC`。

抽样与配对逻辑抽到 `apps/api/src/admin/ai-eval/production-sampling.ts`：`mulberry32`、`seedForDate`、`utcDayRange`、`normalizeIntent`、`trafficOf`、`outcomeOf`、`stratifiedSelect`、`toTurnSamples`（复用 `evaluators/deterministic.ts` 的 `pairTurns` / `roleOf`，过滤系统消息、`isRecalled`，合并确认卡并截断）。两个 CLI 改为引用同一模块，参数与输出格式不变。

- 理由：固定查询次数、避免 N+1；单份口径避免脚本与服务漂移。
- 备选：服务内复制脚本逻辑（漂移风险），不选。

### 6. 保存校验与导出

生产模式保存时，按 `conversationId` 重新查消息并 `pairTurns`，校验 `turn` 存在且有 AI 回复，否则 404；通过后写 `conversationScope`。继续复用 `writeAnnotation` 的 `upsert + P2002 回退 update`。导出使用完整已标注集（`status=done`），不套分页。

- 理由：保存不依赖队列窗口，跨天仍可写；避免伪造 caseId/turn 写错作用域；导出不被静默截断。
- 备选：相信前端传参（可伪造）、按窗口重新抽样校验（跨天失败），均不选。

### 7. 失败语义

数据库查询失败 → 记日志并抛 `ServiceUnavailableException`（503，中文可读消息）；空白窗口 → 200 空集 + `meta.reason`。控制器保持 `SUPER_ADMIN / ADMIN`，不放开 VIEWER。

## Risks / Trade-offs

- [窗口内消息量增长导致查询变慢] → 7 天窗口 + 30 会话上限 + 既有索引 `idx_conv_created`、`(conversationId, seqId)`；实测超 2s 再评估两阶段查询。
- [轮次序号依赖消息 append-only] → 撤回只过滤不删除；若未来硬删用户消息，改以 userMessageId 为键（需另立 change）。
- [默认纳入测试流量可能混入运营判断] → 行上保留 `real/sim` 来源；未来需要分离时加筛选，不改存储。
- [跨天窗口移动导致旧样本从队列消失] → 保存按会话重派生，不依赖窗口；标注记录保留在库。
- [CLI 改共享模块引入回归] → 改动前后用同一本地库、同参数跑 diff，确认输出一致（新增的撤回/系统消息过滤为预期差异）。
- [会话问答含 PII] → 接口仅 SUPER_ADMIN/ADMIN；未放开 VIEWER，导出亦同权限。

## Migration Plan

- 只部署后端，无需数据库迁移；无配置项新增。
- 回滚：回退本次提交即可；已产生的 `conversation:` 标注行不影响任何指标与校准，可保留或按需删除。
- 上线后只读验证：生产 `GET /v1/admin/ai-eval/annotations/queue?traffic=all` 返回样本，`meta.source=production`。
