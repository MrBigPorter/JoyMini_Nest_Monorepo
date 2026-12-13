# Tasks

## 1. 配置与查询路由

- [x] 1.1 在 AI 配置注册表新增 `retrieval.broadMode.enabled`、`retrieval.broadBudgetTokens`、`retrieval.broadMaxDocuments`、`retrieval.broadLeadThreshold`，并验证注册表单测通过、`yarn workspace @lucky/api tsc --noEmit --pretty` 无类型错误 [Req: 泛问题必须路由到文档模式]
- [x] 1.2 新增 `knowledge/rag-query-router.service.ts` 纯函数 `classifyQuery(query, catalog)`，按「具体标记 → specific；泛问法 + 锚点 / 多 section 集中度 → broad；不确定 → specific」实现，并验证单测覆盖 15+ 输入（含 `ano ang rules ng platform?`、`magkano ang shipping?`、无锚点泛问、纯英文、中文）[Req: 泛问题必须路由到文档模式]
- [x] 1.3 在 `retrieveDetailed` 开头接入路由与 `retrieval.broadMode.enabled` 开关，输出 `mode` 到 debug；验证单测：开关开时泛问进 broad、关时全部 specific、具体问题始终 specific [Req: 泛问题必须路由到文档模式]

## 2. 章节摘要生成

- [x] 2.1 新增 extractive 摘要工具（headingPath + 首段 + 表格首行 / 列表首项），并验证单测覆盖空正文、纯表格、纯列表、超长段落 [Req: 章节摘要必须可复用且幂等]
- [x] 2.2 在入库 job 中实现每文档一次批量摘要调用、`summaryHash = sha256(headingPath + contentHash)` 复用、条件更新写入、LLM 失败回退 extractive；验证单测：hash 未变不调模型、重复投递只写一次、模型失败仍写 extractive [Req: 章节摘要必须可复用且幂等]
- [x] 2.3 为摘要生成 `summary_embedding`（输入 `${headingPath}\n${summary}`），hash 未变且向量已存在时跳过；验证单测覆盖复用与重建两条路径 [Req: 章节摘要必须可复用且幂等]

## 3. 章节全文索引

- [x] 3.1 在 `meilisearch.service` 抽出通用索引配置方法，新增 `document_sections` 索引（searchable 仅 `headingPath / title / summary / keywords`，filterable 含版本与 domain 字段），并验证单测：启动配置幂等、重复调用不产生重复索引 [Req: 章节索引必须与文档版本成对]
- [x] 3.2 入库时把 section 摘要写为 `isActiveVersion=false` 的 section 文档；验证单测断言写入字段与 id 为 sectionId [Req: 章节索引必须与文档版本成对]
- [x] 3.3 `switchTo` 同时翻 chunk 与 section 两侧 active flags，CAS 失败或任一侧写入失败时两侧一起补偿；`purgeStaleVersions` 增加 section 索引按版本删除；验证单测：激活后两侧只返回新版本、回滚后两侧一致、purge 两侧都清理 [Req: 章节索引必须与文档版本成对]

## 4. broad 取数

- [x] 4.1 实现 section 召回（全文 + summary 向量各取上限、按 sectionId 合并）与短文本重排，rerank 超时回退 RRF；验证单测覆盖两层合并、超时回退、空候选 [Req: 泛问题必须按章节覆盖装配且显式标注省略]
- [x] 4.2 实现按文档聚合选 1–2 篇（领先阈值 0.15）、按 H2 分组选 aspect、按 `sectionIndex` 整节装配、超预算整节省略并记录 omitted；验证单测：平台规则覆盖禁售 / 封禁 / 申诉、超预算省略、最多两篇、不输出半个章节 [Req: 泛问题必须按章节覆盖装配且显式标注省略]
- [x] 4.3 把 broad 结果接入 `retrieveDetailed`，返回每文档一条 `resultKind='document'` 结果，并在 `RetrievalDebug` 记录 `mode`、`includedSections`、`omittedSections`；验证单测断言 debug 字段与结果数量 [Req: 检索结果必须按来源层可观测]

## 5. 预算装配与回答 prompt

- [x] 5.1 `buildRagDocuments` 识别 `resultKind='document'` 结果并直通（只扣 manifest 开销），specific 结果维持公平份额；验证单测：broad 结果不被二次均分、specific 行为不变、空结果仍返回空串 [Req: RAG 结果装配必须按内容预算且不得切半张表]
- [x] 5.2 在 `RAG_PROMPT` 增加「出现 `[omitted: ...]` 时不得推断未包含章节」的约束；验证 prompt 单测或快照断言该句存在 [Req: 泛问题必须按章节覆盖装配且显式标注省略]

## 6. 降级

- [x] 6.1 为 section 索引不可用、摘要缺失、重排超时实现降级路径并写入 `degradedReason`；验证单测：索引抛错退回 specific、摘要为空仍参与召回、重排超时仍返回 RRF 结果、本轮不返回空且不拒答 [Req: 泛问题模式必须可降级]

## 7. 集成验证

- [x] 7.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与相关单测套件，确认全部通过 [Req: 泛问题必须路由到文档模式]
- [x] 7.2 本地执行一次 build-first `reindex-all`，用 SQL 验证 `summary` 非空比例、`summary_embedding` 非空比例与 HNSW 索引存在 [Req: 章节摘要必须可复用且幂等]
- [x] 7.3 用管理端 `POST /api/v1/admin/rag/documents/search`（debug=true）验证：`ano ang rules ng platform?` 返回 `mode=broad` 且 included 含禁售 / 封禁（含理由表）/ 申诉；`ano ang rules ng coupon?` 命中 coupon-rules；`magkano ang shipping?` 保持 specific；`ano ang weather bukas?` 不路由 broad [Req: 泛问题必须按章节覆盖装配且显式标注省略]
- [x] 7.4 运行 129 题 golden replay 与 6 题 e2e（含负样本），确认 Hit@1 不低于 Change 2 基线且无新负样本误报 [Req: 检索结果必须按来源层可观测]

## Workflow follow-up

- 实现与验证通过后执行 `openspec archive rag-broad-question-mode`，同步主 spec。
- 按项目约定补编号文档 `docs/AI-joymini/129-泛问题文档模式-SDD.md` 并在 `docs/current-task.md` 加索引行。
