# Design

## Context

见 proposal.md（Why）与 delta spec（行为契约）。实现现状约束：

- `ai_eval_annotations` 用 `runId` 兼作作用域（`worksheet:<文件名>` / `conversation:<id>`），唯一键是 `(runId, caseId, turn, labelerId)`；工作表标注与运行标注共用一张表但语义不同。
- 标注队列默认解析本地工作表目录，解析到就优先读文件；生产镜像不打包工具目录时才回退数据库会话。
- `Conversation.ai_metadata` 只有 `trafficSource`，没有运行/用例标识；e2e 报告 `detail.json` 里有 `conversationId`，但外部运行登记 DTO 不接收它。
- 判官结论在 `AiEvalResult`（运行级，按 caseId）与 `AiScore`（会话/轨迹级，带 conversationId）两处；校准接口只读运行级。
- 既有 30 条 `worksheet:` 标注不迁移、不删除。

## Goals / Non-Goals

**Goals:**

- 标注目标成为一等概念：会话标注与运行用例标注可区分、可配对，旧的 worksheet 作用域自然退出。
- 会话与运行/用例的关联落库，校准不再依赖本地报告文件。
- 队列与校准只读数据库；工作表只剩导出能力。
- 数据迁移保持 expand-only，不改写历史行。

**Non-Goals:**

- 不改判官判定逻辑、分数口径与指标定义。
- 不重算既有 30 条标注，不为其补运行关联。
- 不做生产部署与配置变更。

## Decisions

### D1 标注目标用「目标类型 + 可空外键」，不新建表

在 `ai_eval_annotations` 上增加 `targetType`（`conversation` | `run_case`，可空）与 `conversationId`（可空），原有 `runId` / `caseId` 对会话标注置空。新增两个部分唯一索引：`(conversationId, turn, labelerId)` 仅 `targetType='conversation'`；原有 `(runId, caseId, turn, labelerId)` 继续服务运行标注。历史行 `targetType IS NULL`，所有新查询显式排除——满足「不迁移、不消费」。

备选：新建 `ai_annotation_targets` 表（多一层 join，收益不足）；复用 `AiScore`（缺指南版本、预标注来源与撤销语义）。均放弃。

### D2 会话与运行/用例的关联落到 `Conversation` 专用列

增加可空列 `eval_run_id`、`eval_case_id` 并建索引；由评测链路写入：外部运行登记时按用例接收可选 `conversationId`，内部运行在会话存在时写入；历史会话留空。备选：写 `ai_metadata` JSON——无法建索引、易被后续元数据覆盖，放弃。

### D3 队列统一走数据库，流量默认按环境区分

删除「解析到本地工作表就优先读文件」的分支；`EVAL_ANNOTATION_DIR` 与文件名约定不再是入口。流量筛选变为显式参数：生产环境默认 `real`，本地/验收环境默认 `all` 但页面必须展示来源标签并允许选择。导出接口保留，作为只读视图。

### D4 校准按「运行」或「会话集」两种口径计算，共用一套配对逻辑

配对键统一为：标注目标 → 会话/用例 → 判官结论。运行口径读 `AiEvalResult`；会话集口径只采用有运行关联（`Conversation.evalRunId/evalCaseId`）且能配对到有效判官结论的会话标注，不回退到 `AiScore`；缺运行关联或判官失败的标注计入 `unavailable` 并在结果中明示不可校准。两种口径共用样本量门槛、一致率与分歧明细的返回结构；样本 <20 返回 `insufficientSample`。旧 `worksheet:` 行不参与。

### D5 并发与撤销沿用现有写路径

保存仍走 upsert + 唯一键冲突回退 update；新增的部分唯一索引保证会话标注幂等。清空标签改为删除该标注行（撤销），不保留空行。

## 闭环运行

本变更把标注接到判官校准上。闭环指下面六步，缺任何一步，校准结果都无法转化为行动：

| 步 | 动作 | 谁 | 落在哪 | 产物 |
|---|---|---|---|---|
| ① 产出 | 评测运行或线上对话生成会话与回答，判官给出 verdict | 系统 | `Conversation` / `ChatMessage` / `AiEvalResult` | 会话 + 判官结论 |
| ② 取样 | 按时间窗口与流量来源从数据库抽样入队 | 运营 | 标注队列 | 待标样本 |
| ③ 标注 | 人工选 `solved/partial/unsolved`（另有 `unsafe/abstain`）并写备注 | 标注管理员 | `ai_eval_annotations` | 带会话/运行/用例关联的人工标签 |
| ④ 对账 | 人工标签与判官 verdict 逐条配对 | 质量负责人 | 校准接口 / 运行详情校准卡 | n、一致率、分歧明细 |
| ⑤ 决策 | 看分歧归因：判官漏判 / prompt 歧义 / 规则错 | 质量负责人 + 工程 | 分歧明细 | 改动项（prompt / 规则 / 模型，升版本） |
| ⑥ 复校 | 跑新运行，用同一批会话再标注或复用标注，重算一致率并与上轮比较 | 质量负责人 | 新一轮校准 | 一致率趋势 |

门禁与边界：

- 可比样本 < 20：只返回「样本不足」，不得下结论，不得据此改判官。
- 一致率只用于评估判官：判官结论只能作参考，不得作为发布门槛或发布证据（本变更不定义通过阈值）。
- 预标注、判官失败、`unsafe/abstain` 不计入校准分母。
- 无运行关联的会话标注只能做运营复核，不得静默进入校准。
- 人工标注与校准结果不进入任何质量指标或发布证据；闭环产出的是「判官可信度」，判官可信后，其全量结论才允许参与发布判定。
- 单轮一致率不作为改进结论，只有两轮一致率对比才算验证。

本变更关闭 ①④⑤⑥ 的断点：① 由 `Conversation.eval_run_id/eval_case_id` 接上，④ 由数据库配对接上，⑤⑥ 由「校准按运行/会话集可见 + 升版本重跑」接上；③ 已存在，② 从文件改为数据库。

## Risks / Trade-offs

- [历史会话无运行关联] → 这些会话只能做会话集口径且可能无判官结论；页面明示不可校准，不静默计入。
- [生产默认 real 后本地队列为空] → 本地/验收环境默认 `all` 并在页面标注来源；生产显式选择才出现验收样本。
- [会话级 `AiScore` 稀疏] → 优先用运行结果配对；回退到 `AiScore` 时在报告注明数据来源。
- [外部运行登记当前被版本校验拒绝（400）] → 会话关联写入依赖登记成功；先修登记口径或让关联写入独立于基线登记，避免本 change 被阻塞。
- [部分唯一索引与旧唯一键并存] → 迁移需确认 Prisma 支持；若不支持，退化为应用层校验 + 普通索引，并补并发测试。

## Migration Plan

1. expand：新增可空列与索引，不设默认值、不回填；旧行保持原样。
2. 切换读取：队列与校准只查 `targetType` 非空的新口径；旧 `worksheet:` 行自然排除。
3. 写入切换：新标注写 `targetType` 与对应外键；旧写入路径保留一个版本后移除。
4. 回滚：停用新读取路径即可回到旧流程；新增列与索引对旧代码无影响，无需 down migration。

## Open Questions

无。
