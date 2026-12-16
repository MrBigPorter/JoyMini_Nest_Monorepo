# Design

## Context

见 `proposal.md` 了解动机，行为契约见 `specs/admin-ai/quality-loop/spec.md`。当前实现中：

- 数据集版本列表由 `EvalDatasetVersionService.listVersions` 直接返回 `EvalDatasetVersion` 原始行；版本行只有 `version/contentHash/cases(JSON 快照)/createdBy/createdAt`。
- 发布 `publish()` 已接收 `reason`，但只传给审计（`AdminOperationLog.details` 中 `target=datasetId`、`to=vN:versionId`、`reason`），没有落在版本行。
- 草稿差异 `AiEvalDatasetService.getDatasetDraftDiff` 已实现「活跃用例 vs 激活版本快照」的字段级比较；可抽出公共比较逻辑复用。
- `AiEvalRun` 通过 `datasetVersionId` 关联版本，记录判官/指标/代码 provenance 与 `summary`；外部运行 `summary.accuracy`，内部运行 `summary.passRate`。
- 回滚接口 `POST .../versions/:versionId/activate` 只切换 `activeVersionId`；控制器已有 `@Audit`，但未接收原因参数。
- 前端 `DatasetPublishPanel` 的版本历史只渲染版本号/标签/hash/时间/回滚按钮。

## Goals / Non-Goals

**Goals:**

- 版本历史列表一次返回每个版本的变更计数、发布信息与关联运行摘要，避免前端逐版本二次请求。
- 变更明细按需加载，支持展开查看具体题目与修改字段。
- 回滚确认使用已有版本上下文，不再额外请求全量明细。
- 所有新增字段向后兼容，历史版本与运行不改写。

**Non-Goals:**

- 不改变版本快照、`contentHash`、发布幂等与激活指针语义。
- 不新增运行或重算历史指标，不改指标定义。
- 不为旧运行补造数据集版本关联。
- 不对版本明细做持久化缓存或预计算表。

## Decisions

### 1. 列表接口增量扩展 + 变更明细独立接口

- `GET /v1/admin/ai-eval/config/datasets/:datasetId/versions` 保持现有路径与倒序，在每条版本对象上追加：
  - `publishReason: string | null`（持久化原因优先；缺失时回查审计；仍无则为 `null`，前端显示「未填写」）。
  - `createdByName: string | null`（`createdBy` 批量解析管理员名，找不到为 `null`，前端显示「未记录」）。
  - `changeSummary: { baseVersion: number | null; isFirstVersion: boolean; total: number; added: number; modified: number; removed: number; unchanged: number }`。
  - `latestRun: EvalDatasetVersionRunSummary | null`。
- 新增 `GET .../versions/:versionId/changes` 返回 `{ versionId, version, baseVersion, isFirstVersion, summary, added, modified, removed, unchanged }`；`added/modified/removed` 条目含 `caseId/externalKey/question`，修改项含 `changedFields/fromVersion/toVersion`。首版把全部用例放入 `added` 以便展开浏览。
- 理由：`changeSummary` 只需比较相邻版本快照中的 `{caseId, caseVersion}` 引用（同 caseId 不同 caseVersion 即 modified），可在内存完成，无需读取用例历史；展开明细才需要 `readPinnedCases` 读取两版内容并做字段级比较。备选方案「列表直接返回所有变更明细」会随版本数与题量放大响应，排除。
- 草稿差异与版本差异共用字段比较工具（比较字段固定为 `question/answer/expect/expected/expectedAnswer/metadata/tags`，对象对比前稳定排序），避免两处口径漂移。

### 2. 关联运行选择与指标归一

- 查询所有 `datasetVersionId in versionIds` 且 `status=COMPLETED` 的运行；每个版本按以下优先级选一条：`isBaseline=true` 优先；否则取 `scope` 为 `full` 或为空（历史运行无 scope 视作全量）的最新完成运行；显式 `subset` 运行不参与。都没有时 `latestRun=null`。
- 返回运行摘要字段：`id/mode/scope/metricFamily/isBaseline/startedAt/finishedAt/judgeModel/judgeVendor/judgeSpecVersion/judgePromptHash/metricSpecVersion/codeVersion/variableMappingVersionId/knowledgeFingerprint`，以及归一后的 `metrics`：
  - 外部族（`answer_accuracy*` 或 `mode=EXTERNAL`）：`rateKind='accuracy'`、`rate=summary.accuracy`、`judgedCases/coverage/correct/incorrect/judgeError/judgeAgreement/judgeAgreementMeasured`。
  - 内部族（`verdict3` 等）：`rateKind='passRate'`、`rate=summary.passRate`、`validPassRate/judged/total/judgeErrorRate/executionErrorRate`。
- 理由：指标族以运行记录/摘要中的 `metricFamily` 为主真源，避免前端用 `accuracy` 去读内部运行的同名/缺失 key；后端归一后前端只按 `rateKind` 渲染标签与分母说明。备选方案「前端直接读原始 summary」会把口径判断散落到 UI，排除。

### 3. 发布原因持久化与历史回查

- `EvalDatasetVersion` 增加可空列 `reason VarChar(500)`（迁移仅加列，不回填）。
- `publish()` 创建新版本时写入去掉首尾空白后的原因（空串存 `null`）；命中同 hash 已有版本时保持既有版本及原因不变（版本不可变），审计仍记录本次发布尝试。
- 历史版本无 `reason` 时，从 `AdminOperationLog` 查询 `module=eval`、`action=dataset-version-publish`、且 details 包含 `datasetId` 的记录，解析 `details` 后匹配 `target === datasetId` 且 `to` 以 `:${versionId}` 结尾，取最早一条非空 `reason`。查询异常不吞掉，接口显式失败。
- 理由：新列保证后续原因随版本稳定可读，不依赖审计保留期；回查只服务历史版本，无需一次性数据迁移。备选方案「只查审计不回填列」会让版本详情长期依赖审计日志，排除。

### 4. 回滚确认与原因审计

- 激活接口接受可选 body `{ reason?: string }`（最长 500 字，DTO 校验），控制器 `@Audit` 增加 `reasonParam: 'reason'`；服务继续只切激活指针，不因审计失败回滚切换。
- 管理端点击「回滚到此版本」先打开确认区/弹窗，直接使用版本历史列表中已有条目展示目标版本与当前激活版本的变更摘要、运行配置与指标；确认时提交原因并调用激活接口，成功后刷新列表/激活状态；取消不发请求。
- 理由：摘要已经在列表数据里，无需额外接口；确认与审计由前端传 reason + 既有审计拦截器完成，避免服务层重复写审计。备选方案「确认框再请求一次详情」增加延迟与失败面，排除。

### 5. 前端呈现

- 版本历史每条除版本号/hash/时间/回滚按钮外，展示：
  - 变更行：`相对 v{base}：+新增 ~修改 -删除`，首版显示「首版 · N 条用例」；可展开触发 `changes` 接口展示题目与字段列表。
  - 发布行：「发布原因 / 发布人 / 时间」；原因缺失显示「未填写」，发布人缺失显示「未记录」。
  - 运行行：无运行显示「未评测」；有运行显示 headline（准确率或通过率，带分母/覆盖率说明）、运行时间、判官模型/供应商、判官规范版本、prompt 指纹前 8 位、指标规范版本、代码版本、方式与范围；缺失字段显示「未记录」并可展开查看完整配置。
- 回滚按钮保持现有可访问名称「回滚到此版本」；确认控件提供明确「确认回滚」与「取消」名称，保留只读用户不可见回滚按钮的现状。

## Risks / Trade-offs

- [版本历史请求变慢] → 列表只做 4 次批量查询（版本、管理员名、审计记录、运行）并内存比较快照；变更明细仅在展开时按两版读取用例。若单数据集版本/审计记录很多，审计查询按 `action+createdAt` 索引并限制必要字段。
- [历史原因回查匹配错误] → 解析 details 后严格校验 `target` 与 `to` 的版本 id 后缀；解析失败跳过该条而不是猜测；无匹配返回「未填写」。
- [指标口径误读] → 后端按 `metricFamily` 归一 `rateKind` 与计数，前端不直接读裸 summary key；无运行不显示 0%。
- [回滚审计失败导致误解] → 沿用既有 fail-open 审计口径并告警，激活切换不回退；确认接口返回成功不代表审计已落库，符合既有发布/取消等写操作约定。
- [旧测试依赖点击即回滚] → 更新 `DatasetPublishPanel` 测试，先点击回滚、断言未发请求，再确认并断言带 reason 调用与状态刷新。

## Migration Plan

1. 新增 Prisma 迁移：`EvalDatasetVersion` 增加 `reason VARCHAR(500) NULL`。
2. 后端发布时写入 reason；列表聚合与变更明细接口上线；激活接口接受可选 reason。
3. 前端类型、API 客户端、版本历史 UI、回滚确认与测试同步上线。
4. 回滚策略：新字段与接口均为增量；如回退代码，`reason` 列保留不影响旧代码（旧 Prisma 模型未映射该列时需按既有迁移规范处理，应用回退不删列）。

## Open Questions

无。
