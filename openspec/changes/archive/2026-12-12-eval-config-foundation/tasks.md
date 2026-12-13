# Tasks

## 1. 数据模型与迁移

- [x] 1.1 在 Prisma schema 新增 `EvalEvaluator`、`EvalEvaluatorVersion`、`EvalRule`、`EvalRuleEvaluatorAssignment`、`EvalScore`、`AiEvalCaseVersion`，并为 `AiEvalDataset`/`AiEvalCase` 增加 schema、版本、软删、`externalKey`、`expectedAnswer` 字段与唯一/查询索引（[Req: 评测配置对象必须版本化且不可原地修改]）；验证：`yarn workspace @lucky/api prisma validate` 通过，`prisma generate` 无类型错误
- [x] 1.2 编写 expand 迁移与 `down.sql`，所有新列可空或有默认值（[Req: 评测配置对象必须版本化且不可原地修改]）；验证：本地库正向执行成功，`down.sql` 在临时库执行成功，再正向执行一次仍成功
- [x] 1.3 回填既有 `AiEvalCase` 的 `version=1`、`validFrom=created_at`、`isDeleted=false`、`externalKey=metadata->>'e2eCaseId'`，并为每条既有用例写一条 v1 历史行（[Req: 用例必须行级版本化并可软删恢复]）；验证：回填后 `ai_eval_cases` 无空 version，`ai_eval_case_versions` 条数等于回填前用例数
- [x] 1.4 用 SQL 验证唯一约束：重复 `(evaluatorId, version)`、重复 `(datasetId, externalKey)`、重复 `(runId, caseId, evaluatorVersionId)` 均被拒绝（[Req: 判官分数记录必须唯一且幂等]）；验证：三条插入语句分别返回唯一键冲突

## 2. Prompt 单一来源与内置判官种子

- [x] 2.1 把 strict-v2 与 correctness-v1 的 prompt 文本、版本与模型参数抽到纯模块，现有判官服务改为 re-export，文本逐字不变（[Req: 内置判官必须以可追踪的内置版本预置]）；验证：现有 `rag-faithfulness.service.spec.ts`、`judge-input-spec.spec.ts` 全绿，`JUDGE_PROMPT_HASH` 值不变
- [x] 2.2 实现种子服务：按 `(key, version)` upsert 两个内置 evaluator 与各一条 v1，P2002 时回读，内置来源与配置内容齐全（[Req: 内置判官必须以可追踪的内置版本预置]）；验证：单测覆盖空库首次、重复执行、两实例并发，三种情况都只有两个 evaluator、各一条 v1
- [x] 2.3 在应用启动与一个管理端修复入口调用种子；失败只记 ERROR 不阻塞启动（[Req: 内置判官必须以可追踪的内置版本预置]）；验证：启动日志与修复入口单测通过，删除激活版本后调用修复入口可恢复
- [x] 2.4 增加契约测试：种子写入的 strict-v2/correctness-v1 prompt hash 等于运行时常量复算值（[Req: 内置判官必须以可追踪的内置版本预置]）；验证：`node --test` 或 Jest 契约测试通过
- [x] 2.5 验证内置版本的不可删与停用：删除返回可读原因，停用后历史可查且新运行不再选用（[Req: 内置判官必须以可追踪的内置版本预置]）；验证：服务层单测覆盖删除拒绝、停用后 `activeVersionId` 为空或指向其他版本

## 3. 判官、规则与分数配置读写

- [x] 3.1 实现 evaluator 版本服务：创建新版本、切换激活指针、软删/恢复草案、列出版本；已激活版本内容不可改（[Req: 评测配置对象必须版本化且不可原地修改]）；验证：单测覆盖编辑出新版、回滚切指针、旧版内容不变
- [x] 3.2 被运行或分数引用的版本禁止删除，草案可软删恢复且不产生重复版本（[Req: 评测配置对象必须版本化且不可原地修改]）；验证：单测覆盖引用删除拒绝、草案删除恢复后 `(evaluatorId, version)` 仍唯一
- [x] 3.3 实现规则按 key 追加版本、指派按生效区间启停；本轮只做配置读写，不执行采样（[Req: 评测配置对象必须版本化且不可原地修改]）；验证：单测覆盖同 key 两个版本、停用后旧版本仍可查、指派区间可关闭
- [x] 3.4 实现分数幂等写入：同一 `(runId, caseId, evaluatorVersionId)` 只一条，重复写入返回已有行，内容不同拒绝覆盖（[Req: 判官分数记录必须唯一且幂等]）；验证：单测覆盖重复写入与不同判官版本两条记录
- [x] 3.5 新增 evaluator/规则/分数控制器与 DTO：读 VIEWER+、写 ADMIN+，写操作带审计（[Req: 评测配置对象必须版本化且不可原地修改]）；验证：控制器单测覆盖角色 403、写操作触发审计、响应含版本号与来源

## 4. 数据集 schema 与用例版本化

- [x] 4.1 实现声明式 schema 校验器与默认 schema，返回字段级错误（[Req: 数据集必须声明输入与期望输出 schema]）；验证：单测覆盖缺必填、类型错误、超长、可选字段缺省、旧用例仍可读
- [x] 4.2 数据集创建/更新接受 `inputSchema`/`expectedOutputSchema` 并按 schema 校验用例写入（[Req: 数据集必须声明输入与期望输出 schema]）；验证：服务/控制器单测覆盖非法 schema 与非法用例均被拒绝且不落库
- [x] 4.3 用例编辑改为「新版本 + 历史表 + 当前行」事务；删除改为软删；恢复重开最近版本（[Req: 用例必须行级版本化并可软删恢复]）；验证：单测覆盖编辑后旧版可查、软删后新运行不读、恢复后重新读取
- [x] 4.4 被运行引用的用例禁止硬删；列表、数据集详情与运行读取统一过滤 `isDeleted=false`（[Req: 用例必须行级版本化并可软删恢复]）；验证：单测覆盖删除拒绝与历史运行仍可读，既有 ai-eval 用例测试全绿
- [x] 4.5 `expectedAnswer` 作为独立字段读写，导入/编辑校验 4000 字符上限，`expect` 不被覆盖（[Req: 预期答案必须是用例的一等字段]）；验证：单测覆盖导入查询、编辑产生新版本、两字段并存互不覆盖
- [x] 4.6 新增用例版本历史读取接口，返回按版本倒序的不可变内容（[Req: 用例必须行级版本化并可软删恢复]）；验证：控制器单测覆盖分页、越权 403、版本内容与编辑记录一致

## 5. 幂等导入

- [x] 5.1 实现导入服务：数据集级咨询锁、`externalKey` 去重、内容 hash 比较、逐条失败原因、新增/跳过/失败计数（[Req: 数据集导入必须幂等且可整体回退]）；验证：单测覆盖首导、重导、单条非法、内容变更走新版本而非覆盖
- [x] 5.2 并发导入安全：两个事务同时导入同一数据集不产生重复，计数不叠加（[Req: 数据集导入必须幂等且可整体回退]）；验证：本地库并发测试或两连接集成测试通过
- [x] 5.3 导入接口加 ADMIN+ 权限与审计，批次上限沿用现有分档（[Req: 数据集导入必须幂等且可整体回退]）；验证：控制器单测覆盖 403、审计调用、超批拒绝
- [x] 5.4 编写 harness 导入 CLI，读取两份 golden、映射 `externalKey/expectedAnswer/expectedDocIds/metadata` 并分批提交（[Req: 预期答案必须是用例的一等字段]）；验证：本地 API 上首导返回 195 新增（163 正 / 32 负），重导返回 0 新增 / 195 跳过

## 6. Harness 双读与降级

- [x] 6.1 实现 `EVAL_DATASET_SOURCE=jsonl|db` 解析与 DB 读取客户端，映射回现有用例形状（[Req: 配置读取必须显式降级]）；验证：单测覆盖默认 jsonl、db 模式映射字段完整、未知值回落 jsonl
- [x] 6.2 DB/API 超时或失败时回退本地 JSONL 并标记 `source=jsonl, degraded=true`；JSONL 也失败时返回明确错误（[Req: 配置读取必须显式降级]）；验证：单测覆盖超时、5xx、JSONL 解析失败三条路径，均不返回空数据集
- [x] 6.3 外部运行创建与基线登记拒绝 `degraded=true`，降级报告仍可产出（[Req: 配置读取必须显式降级]）；验证：服务端单测覆盖创建拒绝与 promote 拒绝，错误信息含降级原因
- [x] 6.4 双读一致性验收：同一 195 条用例在 db 与 jsonl 两种来源下逐条内容一致，抽样 `judgeInputHash` 与现状一致（[Req: 数据集导入必须幂等且可整体回退]）；验证：harness 契约测试输出 195/195 一致、hash 不变
- [x] 6.5 回退演练：关闭 DB 读后完整装配一次，DB 数据未被删改；重新打开后结果与关闭前一致（[Req: 数据集导入必须幂等且可整体回退]）；验证：演练脚本输出前后 hash 一致、DB 行数不变

## 7. 集成验证与文档

- [x] 7.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty`，确认 0 错误（[Req: 评测配置对象必须版本化且不可原地修改]）；验证：命令退出码 0
- [x] 7.2 运行 `jest src/admin/ai-eval src/admin/rag`，确认新增与既有套件全绿（[Req: 评测配置对象必须版本化且不可原地修改]）；验证：测试汇总无失败
- [x] 7.3 运行 `cd tools/eval/e2e && node --test`，确认双读、导入、降级与既有指标测试全绿（[Req: 配置读取必须显式降级]）；验证：测试汇总无失败
- [x] 7.4 本地完成一次「迁移 → 种子 → 导入 195 → 双读比对 → 切回 JSONL」全流程，记录迁移条数、正负样本数、hash 与回退结果（[Req: 数据集导入必须幂等且可整体回退]）；验证：将输出写入 change 的验收记录并在 living doc 回填
- [x] 7.5 运行 `openspec validate "eval-config-foundation" --strict`，确认通过（[Req: 评测配置对象必须版本化且不可原地修改]）；验证：命令退出码 0
- [x] 7.6 回填 `docs/AI-joymini/132-AI模块配置面全景对齐与迭代.md` 的 I1 状态、决策台账与风险（[Req: 评测配置对象必须版本化且不可原地修改]）；验证：文档含 I1 完成证据与回滚演练结论

## Workflow follow-up

- 实现与验证通过后运行 `openspec archive eval-config-foundation`，同步 delta 到 `openspec/specs/admin-ai/quality-loop/spec.md`。
- 归档后确认主 spec 无 delta 头、`openspec validate --specs` 通过。
