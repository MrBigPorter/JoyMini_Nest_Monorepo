# Proposal

## Why

泛问句（如 `ano ang rules ng platform?`）走 specific 路径时只能拿到零散分块：同一份平台规则文档里，违禁品与虚假举报被命中，处罚表与申诉流程却缺失，用户得到的是「答了一部分」的答案。章节级入库与 specific 检索已经在 Change 1/2 落地，section 结构足以支撑「按章节覆盖整篇文档」的回答方式，现在补上 broad 文档模式。

## What Changes

- 新增查询路由：单号 / 金额 / `how much` / `magkano` / `when` / `kailan` / 步骤词等具体标记优先判为 specific；broad 必须同时满足泛问法（中 / 英 / 菲）与标题或 heading 锚点、或多 section 集中度；无法判定时一律 specific；提供一键关闭开关。
- 入库为每个 section 生成 1–3 句摘要、关键词与 `summary_embedding`；`summaryHash` 未变则复用，重复任务不重复生成或计费；LLM 失败回退 extractive 摘要，不阻塞入库。
- Meilisearch 新增 `document_sections` 索引（只放 headingPath / title / summary / keywords，不放全文），与 `document_chunks` 索引随文档版本同步激活、回滚与清理。
- broad 取数：section BM25 + summary 向量召回 → 按文档聚合选 1–2 篇 → 按 H2 选 aspect → 展开整节 → 每文档一条结果，显式给出 `includedSections` / `omittedSections`，预算默认 2200 token，超预算整节省略、不切半张表。
- 回答 prompt 增加约束：只能使用 included 章节，不得推断或补全未包含的章节。
- 新增 AI 配置键：broad 模式开关、预算、篇数上限、领先阈值；沿用配置中心既有注册契约，不新增环境变量。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `ai-customer/rag-retrieval`: 检索可观测新增 `mode` 与按文档的 included / omitted；结果装配明确 specific 走公平份额、broad 走独立文档预算；新增「泛问题必须路由到文档模式」「章节摘要必须可复用且幂等」「章节索引必须与文档版本成对」「泛问题必须按章节覆盖装配且显式标注省略」「泛问题模式必须可降级」五条行为。

## Impact

- **api**：新增查询路由；检索服务增加 broad 链路；入库队列增加章节摘要生成与 summary 向量；Meili 服务增加 section 索引读写；编排层按 mode 装配结果；RAG prompt 增加覆盖约束；AI 配置注册表新增 broad 相关键。
- **db**：启用在 Change 1 已建的 `document_sections.summary / summary_hash / summary_embedding`，并为 `summary_embedding` 补 HNSW 索引迁移。
- **meilisearch**：新增 `document_sections` 索引；`document_chunks` 既有设置不变。
- **不做**：入库格式校验与 parse 失败落库（Change 4）、DOCX/HTML、RAPTOR/PageIndex、生产部署、Flutter、env 与生产配置。
