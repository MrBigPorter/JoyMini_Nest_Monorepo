# Design

## Context

见 `proposal.md` 的 Why。当前实现有三个与本设计直接相关的约束：

- `AiEvalCase` 已与 Langfuse `DatasetItem` 同构：`question` / `answer` / `expect` / `version` / `validFrom` / `validTo` / `isDeleted`，并有 `(datasetId, externalKey)` 唯一键（`apps/api/prisma/schema.prisma:2669`）。缺少的是「样本来自哪段会话」的溯源列。
- `AiEvalRun` 启动时已钉住 `datasetVersionId`、`judgeSpecVersion`、`judgePromptHash`、`judgeModel`、`metricFamily`（`apps/api/prisma/schema.prisma:2702`），判分复用 `startRun` / `executeRun` 即可满足可复算要求。
- 人工标注落在 `AiEvalAnnotation`，会话标注为 `targetType='conversation'`、`source='human'`，唯一键是 `(targetType, conversationId, turn, labelerId)`（`apps/api/prisma/schema.prisma:2914`）。现有两条校准口径分别读运行级 `run_case` 标注与带运行关联的会话标注，均不要求样本上存在 `expect`。

本设计只新增「会话提升为样本」与「按样本配对校准」，不改判官、不改聊天运行时、不改既有两条校准路径。所有实现与验证限制在本地。

## Goals / Non-Goals

**Goals:**

- 把一段历史对话轮次冻结成带人工 `expect` 的 `AiEvalCase`，并保留来源会话与轮次。
- 用一次显式 `STORED` 运行对样本判分，运行级别元数据可追溯。
- 在样本维度配对「判官结论」与「最新人工标注」，复用既有 n≥20 门槛与二元通过口径。
- 旧运行级 / 会话集校准接口与页面结果保持不变。
- 所有写操作走 API，幂等、冲突显式失败、留审计，迁移可回退。

**Non-Goals:**

- 不引入 Langfuse 的统一 Score 表、ClickHouse 或评分分析服务。
- 不把 `expect` 放到 `AiEvalAnnotation` 上；标注仍是「事实」，参照物只在样本上。
- 不自动触发判分、不按标注抽样、不改判官 prompt / 指标族。
- 不把 LIVE 运行关联到 `Conversation`，不回填存量无 `expect` 标注。
- 不做 Cohen's κ / 加权 F1；首版只做混淆计数与一致率。
- 不做生产部署，不修改 env / 配置 / workflow。

## Decisions

### 1. 样本沿用 `AiEvalCase`，只加两列溯源

在 `AiEvalCase` 增加可空列：

- `sourceConversationId String? @map("source_conversation_id") @db.VarChar(32)`
- `sourceTurn Int? @map("source_turn")`

并加索引 `@@index([sourceConversationId, sourceTurn])`，供校准按来源配对。

**为什么不用新表**：`AiEvalCase` 已经承载版本链、软删、内容快照与运行结果外键；新建 `CalibrationSample` 会复制同一套语义并迫使 `AiEvalResult` 增加第二种 case 引用。

**为什么不把 `expect` 放到标注行**：Langfuse 的 `expectedOutput` 属于 dataset item；人工分与判官分才是挂在同一对象上的两个 Score。标注行可撤销、可多人覆盖，不能作为稳定参照物。

**为什么放在 `AiEvalCase` 而不是 `AiEvalCaseVersion`**：溯源是样本身份，不随题面版本变化；历史版本仍通过 `caseId` 回溯到同一来源。迁移只加可空列，历史行保持 NULL。

### 2. 固定校准数据集，首次提升自动创建

新增常量 `CALIBRATION_DATASET_NAME = '标注校准样本'`。提升时按名称查数据集，不存在则创建：

- `inputSchema` / `expectedOutputSchema` 使用 `createDataset` 的默认 schema。
- 创建与查询在 `pg_advisory_xact_lock('eval-promotion:<datasetId>')` 之外先做一次查询；仍撞唯一键（并发首次创建）时捕获 P2002 后重新按名称读取，不向调用方暴露 500。

**替代方案**：让管理员每次选择目标数据集。放弃，因为会把校准样本混入业务回归集，且校准查询需要额外过滤条件。

### 3. 提升接口与幂等语义

接口：`POST /v1/admin/ai-eval/annotations/promote`，角色 `SUPER_ADMIN | ADMIN`，写 `AUDIT_MODULE.EVAL` 审计。

入参：`{ conversationId: string, turn: number, expect: string | Record<string, any> }`。

处理顺序：

1. `findProductionTurn(conversationId, turn)` 重派生该轮问答；不存在或该轮不可标注 → 404，不读前端旧快照。
2. `expect` 归一化：字符串 `trim()` 后非空 → `{ mustMention: [text] }`；对象必须至少有一个键；空串 / 空对象 / 缺省 → 400。其余沿用 `IsEvalExpectation` 的字节与条数上限。
3. `externalKey = conv:<conversationId>:turn:<turn>`；`source = 'promotion'`（`source` 列为 `VarChar(16)`，不能写 `conversation_promotion`）。
4. 在事务内按 `(datasetId, externalKey)` 查已有样本：
   - 不存在：创建 `AiEvalCase` 与首条 `AiEvalCaseVersion`，`question/answer` 取步骤 1 的冻结值，`metadata.sourceTurn` 不重复存。
   - 已存在且 `isDeleted=true`：409，提示样本已下架，不自动恢复。
   - 已存在且 `expect` 规范化 JSON 相同（键排序后比较）：返回已有样本，`created=false`。
   - 已存在且 `expect` 不同：409，返回既有样本 id 与 externalKey，不覆盖。
5. 并发提升同一（会话, 轮次）：唯一键兜底；P2002 后重新读取并按步骤 4 比较，最终仍只有一个样本。

接口统一返回 `{ created: boolean, datasetId, caseId, externalKey, sourceConversationId, sourceTurn, expect, version }`。不修改 `Conversation`、`ChatMessage` 或任何 `AiEvalAnnotation` 行。

**替代方案**：每次提升都生成新样本并以时间戳区分。放弃，因为会让同一样本重复计入校准，且页面无法回答「这条会话提升过没有」。

### 4. 判分复用 `STORED` 运行，不新增触发器

管理员在评测面板点击「运行校准判分」时，前端调用既有 `POST /v1/admin/ai-eval/datasets/:id/runs`，body `{ mode: 'STORED' }`。`datasetId` 来自样本校准读取接口。

- `startRun` 已校验每条用例有 expectation，提升接口保证这一点。
- `executeRun` 直接使用 `AiEvalCase.answer` + `expect` 判分，不调用聊天 AI。
- 同一数据集「至多一条 RUNNING」由既有预检查与部分唯一索引保证，不新增锁。
- 保存标注、提升样本都不触发运行。

**替代方案**：提升后自动排队判分。放弃，因为会产生管理员看不见的模型调用与费用，并让「显式触发」不可审计。

### 5. 样本级校准查询

新增 `AiEvalDatasetService.getSampleCalibration(options: { runId?: string })`：

1. 按名称读取校准数据集（不存在 → `status='noDataset'`，n=0）。
2. 解析运行：
   - 传 `runId`：必须是该校准数据集下的 `STORED` 运行，否则 404 / 400。
   - 不传：取该数据集最近一条 `status='COMPLETED' AND mode='STORED'` 的运行；没有 → `status='noRun'`。
3. 读取该运行的 `AiEvalResult`，只保留 `case.sourceConversationId` 与 `case.sourceTurn` 均非空的样本；判官族由 `metricFamilyOf(run)` 决定，内部读 `verdict`，外部读 `answerVerdict`，`judgeErrorKind` / 无结论计入 `unavailable`。
4. 按 `(conversationId, turn)` 批量读取 `targetType='conversation'` 标注：
   - 只取 `source='human'`、非 `prelabel`、`correctness` 在 `HUMAN_CORRECTNESS_VALUES` 内；
   - 同一对（会话, 轮次）多人标注只保留最新一条，复用 `isLaterHumanAnnotation`；
   - 没有对应判官结果的标注计入 `unmatched`；有标注但未提升为样本的计入 `unlinked`，并在 note 中写明「未提升的标注不参与样本校准」。
5. 用现有 `summarizeCalibration(pairs, counts)` 生成 n、`humanPassRate`、`judgePassRate`、`agreements`、`agreementRate`、`disagreements`；`n < 20` 时沿用 `insufficientSample` 且不返回 `agreementRate`。
6. 在结果上追加 `scope='sample'`、`datasetId`、`runId`、`datasetVersionId`、`judgeSpecVersion`、`judgePromptHash`、`judgeModel`、`metricFamily`、`unlinked`、`unmatched`。

一次查询只读一条运行，不跨运行合并。旧 `getRunCalibration` / `getConversationCalibration` 不改。

接口：`GET /v1/admin/ai-eval/annotations/calibration/samples?runId=`，角色 `SUPER_ADMIN | ADMIN | VIEWER`，敏感字段按既有方式 `redactSensitiveFields`（`disagreements.question` / `judgeReason` / `humanComment`）。

**替代方案**：在 `AiEvalAnnotation` 上保存 `caseId` 并在提升时回填。放弃，因为历史会话标注是多人的、可变的，回填会改写标注事实，且无法表达「未提升」。

### 6. 前端状态与入口

- 标注页：选中样本后显示「期望要点」文本域（每行一条 → `{ mustMention: [...] }`）与「提升为校准样本」按钮；保存标注与提升是两个独立动作。提升成功后展示样本 id 与「已提升」状态。队列行通过一次批量查询 `externalKey IN (...)` 得到 `sample` 字段，用于展示「未提升 / 已提升」，不新增逐行请求。
- 评测面板：新增「样本校准」卡片，读取 `getSampleCalibration`。显示运行 id、n、人工/判官通过率、一致率、混淆计数、分歧与不可用原因；`n < 20` 只显示「样本不足（n/20）」，不渲染百分比。卡片内提供「运行校准判分」按钮，调用既有 `startRun(datasetId, { mode: 'STORED' })`，运行中禁用并轮询已有运行详情接口。
- `noDataset` / `noRun` 状态显示引导文案，不显示 0% 或空图表。

### 7. 迁移与失败处理

- 迁移只新增两列与一个索引，不重写历史行。
- `getSampleCalibration` 捕获数据库异常并抛 `ServiceUnavailableException`（503），与既有校准口径一致。
- 提升事务内写 `AiEvalCase`、`AiEvalCaseVersion` 与审计；任一步失败整体回滚，不留下半提升样本。
- 判官失败由 `executeRun` 落 `judgeErrorKind`，样本仍存在但校准中计入 `unavailable`，不记为通过或不通过。

## Risks / Trade-offs

- **同一样本被多次运行判分** → 校准只读指定 run 或最近一条 COMPLETED STORED 运行，响应带 `runId` / `judgeSpecVersion`；页面明确显示本次口径，不跨运行合并。
- **判分后人工改标签** → 标签在查询时取最新一条，样本内容保持提升时快照；响应 note 说明「人工标签取查询时最新值」。
- **提升后原会话继续变化** → 样本已冻结 `question/answer`，溯源列只用于配对与跳转；不会自动同步，也不会改写会话。
- **并发首次创建校准数据集 / 并发提升** → 唯一键 + P2002 重读；提升事务再加 `pg_advisory_xact_lock`，避免「先查后写」竞态。
- **`source` 列长度** → 使用 `'promotion'`，避免为 22 字符的 `conversation_promotion` 扩大列宽。
- **旧口径回归** → 不修改既有校准方法与页面卡片；新增接口独立，测试覆盖外部运行 `cmxknagyh004drr3zrfziu716` 的旧结果。
- **软删样本** → 不自动恢复；提升返回 409，校准只读非删除样本，保持「提升幂等」与「不静默改写」的边界。
- **审计体积** → 审计只记录 caseId / externalKey / conversationId / turn，不记录完整问答或 expect 正文。

## Migration Plan

1. 本地 `make up-db` 后执行 `npx prisma migrate dev --name add_eval_case_source_provenance`，确认只生成 `ALTER TABLE ... ADD COLUMN` 与 `CREATE INDEX`。
2. 本地重启后端容器（`docker restart lucky-backend-dev`）使 Prisma Client 生效；迁移先于后端代码上线。
3. admin-next 随后发布；新接口对旧前端无影响，旧接口响应不变。
4. 回滚：先回滚 admin-next 与后端代码；新增列与索引保留（可空、无写入依赖），已提升样本仍可读；如需彻底清理，仅软删校准数据集，不执行破坏性迁移。
5. 不操作生产；本变更的部署留待单独授权。

## Open Questions

无。首版范围、旧口径保留、存量标注不回填均已在 proposal 与 delta spec 中确定。
