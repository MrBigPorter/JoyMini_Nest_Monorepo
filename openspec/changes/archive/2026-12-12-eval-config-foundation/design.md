# Design

## Context

现状见 proposal.md 的 Why。设计只约束本轮底座，判官运行时仍读现有常量，因此必须保证「表结构与种子先落地、判分行为零变化」。

关键现状：

- `AiEvalCase` 是单行可变表，`AiEvalResult.caseId` 直接外键到它；跑批、差异、快照都用这个 id 做身份。
- 外部运行已有 `e2e:<fingerprint>` 数据集物化逻辑与 `createExternalRun` 快照结构。
- 判官 prompt、版本与模型常量在 `admin/rag/rag-faithfulness.service.ts` 与 `admin/ai-eval/judge-spec.ts`，改动会直接影响 `judgeInputHash`。
- 配置中心注册表已支持 `eval.*` 键，但 harness 在 API 不可用时也必须能读开关。

## Goals / Non-Goals

**Goals:**

- 配置对象（evaluator / rule / assignment / score）有不可变版本与稳定身份，历史运行永远能按钉住的版本解释。
- 195 条 golden 可幂等导入，重复或并发导入不产生重复，不覆盖历史版本。
- 双读开关可整体回退，DB 故障时明确降级且不允许继续跑或登记基线。
- 判官输入 hash、指标数值、现有运行记录零变化。

**Non-Goals:**

- 判官运行时改为读 DB evaluator（I3）。
- 多判官落分、规则采样执行、code/decision 判官（I3）。
- 管理端配置页面（I4）、DB 成为默认数据集主源（I2）、JSONL 导出（I2）。
- 修改判官 prompt 文本或指标口径。

## Decisions

### D1. 版本模型：evaluator 用「实体 + 不可变版本 + 激活指针」

- `EvalEvaluator`：稳定实体，`key` 唯一，`activeVersionId` 指向当前版本，`source` 标记 `BUILTIN|CUSTOM`。
- `EvalEvaluatorVersion`：`(evaluatorId, version)` 唯一；内容含 `promptTemplate`、`promptHash`、`model`、`vendor`、`modelParams`、`outputDefinition`、`variableMapping`；`isDeleted` 只用于草案软删。
- 编辑 = 插入新版本 + 更新 `activeVersionId`；回滚 = 只改指针。被 `EvalScore` 或运行引用的版本不可删。
- 备选：版本表加 `isActive` 布尔 + 部分唯一索引。Prisma 对部分索引支持弱，指针方案在一个事务里只改一行，避免多激活版本。

### D2. 规则用「按 key 追加版本行」，指派用生效区间

- `EvalRule` 每行就是一个不可变规则版本：`(ruleKey, version)` 唯一，含 `targetObject`、`filter`、`sampling`、`delayMs`；当前版本 = 同 key 下未删除的最大 version。
- `EvalRuleEvaluatorAssignment` 用 `enabledAt/disabledAt` 表示生效区间；停用 = 关闭区间，不删行。
- 本轮只实现配置读写与审计；采样、过滤、延迟的执行在 I3。备选是单独 `EvalRuleVersion` 表，多一张表且与计划表数不符，不采用。

### D3. 分数记录用确定性唯一键，而不是覆盖写

- `EvalScore`：`runId`、`caseId`、`evaluatorVersionId`、可空 `ruleId`、`scoreType`、`value/booleanValue/category`、`reason`、`rawOutput`。
- 唯一键 `(runId, caseId, evaluatorVersionId)`；写入走 `upsert`，重复写入返回已有行，内容不同则拒绝而不是覆盖。
- 本轮不接运行写入链路（I3 接），但服务方法与唯一约束先落地并用单测验证。

### D4. 用例版本：当前行 + 不可变历史表，保持 `AiEvalCase.id` 稳定

Langfuse 用 `(id, validFrom)` 复合主键。我们不能照搬：`AiEvalResult.caseId`、运行快照与差异都以外键/单 id 做身份，复合主键会波及全部历史数据。

- `AiEvalCase` 仍是稳定身份与当前有效版本：新增 `version`、`validFrom`、`validTo`、`isDeleted`、`deletedAt`、`externalKey`、`expectedAnswer`。
- 新增 `AiEvalCaseVersion` 保存每次编辑的不可变内容快照，`(caseId, version)` 唯一。
- 编辑事务：锁当前行 → 关闭上一历史版本区间 → 插入新历史版本 → 更新当前行；删除 = 软删当前行并关闭区间；恢复 = 重新打开最近历史版本区间。
- 备选：同表多行 + `rootCaseId`。会改变结果外键语义与全部历史读取路径，风险高于收益。

### D5. 数据集 schema 用轻量声明式校验，不引入 JSON Schema 依赖

- `AiEvalDataset` 新增 `inputSchema`、`expectedOutputSchema`，形如 `{fields:{question:{type:'string',required:true,maxLength:2000}, expectedAnswer:{type:'string',maxLength:4000}}}`。
- 纯函数校验器返回字段级错误；默认 schema 内置，缺省时按默认校验。备选 `ajv`：多一个依赖与一套错误语义，本轮字段集合很小，不值。

### D6. 导入幂等：数据集级咨询锁 + 业务键去重

- 外部标识 `externalKey`（golden id）在数据集内唯一；`@@unique([datasetId, externalKey])`。
- 导入事务先取 `pg_advisory_xact_lock(hashtext(datasetId))`，串行化同数据集导入；再按 `externalKey` 比对内容 hash：相同跳过，新增插入，不同则走「编辑出新版本」而不是覆盖。
- 返回 `{created, skipped, failed, failures:[{externalKey, field, reason}]}`；单条失败不阻断整批。
- 备选 `createMany skipDuplicates`：拿不到逐条跳过原因，且无法区分「同内容跳过」与「并发抢先」。

### D7. 双读开关放在 harness，服务端只提供 DB 读取

- harness `EVAL_DATASET_SOURCE=jsonl|db`，默认 `jsonl`；`db` 时走 `GET /admin/ai-eval/datasets/by-name/:name` + 用例分页接口。
- API/DB 失败 → 回退本地 JSONL，结果标记 `{source:'jsonl', degraded:true}`；JSONL 也失败 → 抛明确错误。
- 创建外部运行时把 `source/degraded` 写入 `datasetSnapshot`；服务端拒绝 `degraded=true` 的创建与登记。降级报告仍可产出，但不产生可比较的 run。
- 备选：服务端读仓库文件做回退。生产镜像不保证包含 `tools/`，且会让服务端依赖仓库布局，不采用。

### D8. 内置判官种子在启动时幂等执行

- 抽出纯 prompt 模块 `judge-prompts.ts`（strict-v2 与 correctness-v1 原文迁入，现有服务 re-export，文本逐字不变），种子与运行时共用同一来源。
- `EvalConfigSeedService` 在 `OnApplicationBootstrap` 与一个管理端修复入口调用；按 `(key, version)` upsert，捕获 P2002 后回读；多实例并发安全。
- 种子失败只记 ERROR，不阻塞应用启动；下次启动或修复入口重试。
- 备选：写进 Prisma migration。prompt 文本会与 TS 常量重复，必然漂移，不采用。

### D9. 写操作审计与权限

- 读接口 VIEWER/ADMIN/SUPER_ADMIN；写接口 ADMIN/SUPER_ADMIN。
- 新增审计动作：evaluator 版本创建/激活/停用、规则写入、数据集导入；沿用既有 `@Audit` 装饰器与 module `EVAL`。
- 审计写失败不阻塞业务，按现有约定 ERROR 告警。

## Risks / Trade-offs

- [用例版本拆表后，历史查询需要 union 当前行与历史表] → 提供单一读取方法并补测试，管理端只调该方法，不各自拼 SQL。
- [启动时种子写库可能遇到 DB 未就绪] → 失败不阻塞启动并记 ERROR；提供管理端修复入口；测试覆盖 P2002 并发。
- [导入与人工编辑同时发生] → 评论锁串行化导入；人工编辑锁当前用例行；两者都在事务内，冲突时后到者按最新版本继续。
- [双读期间 DB 与 JSONL 内容漂移] → I1 导入契约测试逐条比较内容 hash；I2 切主源前再做一次全量比对。
- [删除语义从硬删改为软删，可能影响既有页面/测试] → 列表与运行读取统一过滤 `isDeleted=false`；补回归测试，I4 页面再展示恢复入口。
- [evaluator 表暂未被运行时消费，可能「建了不用」] → 种子契约测试锁住 prompt hash 与运行时一致；I3 接入时无需改内容。

## Migration Plan

1. **Expand**：一次 Prisma migration 新建 `eval_evaluators`、`eval_evaluator_versions`、`eval_rules`、`eval_rule_evaluator_assignments`、`eval_scores`、`ai_eval_case_versions`；给 `ai_eval_datasets` 加两个 schema 列；给 `ai_eval_cases` 加版本/软删/`externalKey`/`expectedAnswer` 列。全部新列可空或有默认值，旧代码可继续运行。
2. **Backfill**：SQL 回填既有用例 `version=1`、`validFrom=created_at`、`isDeleted=false`、`externalKey=metadata->>'e2eCaseId'`；同一事务为每条既有用例写一条 v1 历史行。
3. **Seed**：应用启动幂等写入两个内置 evaluator 与 v1；测试环境可直接调用种子方法。
4. **Import**：运行 `node tools/eval/e2e/dataset-import.mjs` 导入 195 条，校验计数 195/163/32。
5. **Switch drill**：`EVAL_DATASET_SOURCE=db` 跑一次知识子集/全量装配，比较内容与 judgeInputHash；再切回 `jsonl` 验证回退。
6. **Rollback**：关 `EVAL_DATASET_SOURCE` 即回读 JSONL；DB 数据保留。代码回滚前先执行 migration 目录内的 `down.sql`（删除新表与新列，配置数据丢弃），历史 run/result 不受影响。迁移与导入均可重复执行。

## Open Questions

（无。I1 不改变判分行为，未决项均可留到 I2/I3 而不影响本轮契约。）
