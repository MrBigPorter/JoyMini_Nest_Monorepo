# Spec Delta

## MODIFIED Requirements

### Requirement: 检索结果必须按来源层可观测

系统 SHALL 在检索报告中记录每个候选来自哪一层（向量 / 全文）及其在该层的排名，并记录是否执行重排、重排是否超时、候选按文档归并后的分组数；报告 MUST 记录本次检索模式（`specific` / `broad`），broad 模式下 MUST 记录每篇结果文档的 `includedSections` 与 `omittedSections`；MUST NOT 只给出合并后的最终列表。

#### Scenario: 定位命中来源

- **WHEN** 某道评测题命中期望文档
- **THEN** 报告能指出该文档由向量层还是全文层召回、在该层的排名是多少

#### Scenario: 分层召回率

- **WHEN** 计算全文层召回率
- **THEN** 只统计全文层候选，不把向量层结果混入

#### Scenario: 重排超时可见

- **WHEN** 重排因超时未完成
- **THEN** 报告标记重排超时，并保留每个候选的来源层与层内排名

#### Scenario: 按文档分组可见

- **WHEN** 多个候选来自同一文档
- **THEN** 报告记录归并后的文档分组数与每组包含的候选数

#### Scenario: 泛问题记录覆盖范围

- **WHEN** 查询被路由为 broad 模式并返回文档结果
- **THEN** 报告记录 `mode=broad`，并逐文档给出 included 与 omitted 的章节标题

#### Scenario: 降级原因可见

- **WHEN** broad 模式因索引、摘要或依赖不可用而退回 specific
- **THEN** 报告记录实际检索模式与降级原因

### Requirement: RAG 结果装配必须按内容预算且不得切半张表

系统 SHALL 为每条结果先扣除固定展示开销，再按 `min(内容 token, 公平份额)` 分配内容预算；该公平份额规则 MUST 作用于 specific 路径。broad 路径 MUST 按每篇文档的独立预算装配整节内容，超预算的章节主体整节省略并记录，MUST NOT 切分章节或表格；截断 MUST 优先落在章节边界，其次落在表格行边界；MUST NOT 静默截断而不标记，MUST NOT 按结果条数均分把长文档截成固定等分。

#### Scenario: 单篇长文档

- **WHEN** 单篇 5000 token 文档在 2500 token 的 RAG 预算内
- **THEN** 内容截断到章节边界并显式标记省略，不按条数均分截成固定等分

#### Scenario: 截断点落在表格中间

- **WHEN** 预算截断点落在表格内部
- **THEN** 系统整表保留或整表省略，不输出半张表

#### Scenario: 多条短结果

- **WHEN** 三条短结果合计远小于预算
- **THEN** 每条内容完整保留，剩余预算不被强行摊空

#### Scenario: broad 文档超预算

- **WHEN** broad 模式下选中的文档章节总和超过文档预算
- **THEN** 系统按 aspect 优先级整节保留或整节省略，并在 omitted 中列出未包含章节，不输出被截断的半个章节

## ADDED Requirements

### Requirement: 泛问题必须路由到文档模式

系统 SHALL 在检索前判定查询模式：命中具体标记（订单号 / SKU / 金额 / `how much` / `magkano` / `when` / `kailan` / 步骤词等）时 MUST 判为 specific；判为 broad MUST 同时满足泛问法模式（中 / 英 / 菲）与标题或 heading 锚点、或多 section 集中度；无法确定时 MUST 默认 specific；配置开关关闭时 MUST 全部按 specific 处理。

#### Scenario: 泛问平台规则

- **WHEN** 用户输入 `ano ang rules ng platform?`
- **THEN** 路由结果为 broad，并记录命中的泛问法与锚点信号

#### Scenario: 具体金额问题

- **WHEN** 用户输入 `magkano ang shipping?`
- **THEN** 路由结果为 specific，不进入 broad

#### Scenario: 无锚点的泛问

- **WHEN** 泛问句没有标题、heading 锚点或多 section 集中度支撑
- **THEN** 路由结果为 specific

#### Scenario: 开关关闭

- **WHEN** broad 模式开关为关闭
- **THEN** 所有查询按 specific 处理，行为与未引入路由前一致

### Requirement: 章节摘要必须可复用且幂等

系统 SHALL 为每个文档版本的每个 section 生成 1–3 句摘要、关键词与 `summary_embedding`；`summaryHash` 与既有值相同时 MUST 复用既有摘要与向量，不重复调用模型；同一 section 的重复任务 MUST 只产生一次生成与一次计费；摘要模型失败或超时 MUST 回退 extractive 摘要（headingPath + 首段 + 表格首行 / 列表首项）并继续入库，MUST NOT 阻塞或回滚入库。

#### Scenario: 摘要未变复用

- **WHEN** section 内容与 `summaryHash` 未变化
- **THEN** 系统复用既有摘要与 summary_embedding，不调用摘要模型

#### Scenario: 重复入队

- **WHEN** 同一 section 的摘要任务被重复投递
- **THEN** 只生成一次摘要并只计一次模型用量

#### Scenario: 摘要模型失败

- **WHEN** 摘要模型超时或返回不可用结果
- **THEN** 该 section 使用 extractive 摘要完成入库，摘要状态可观测

### Requirement: 章节索引必须与文档版本成对

系统 SHALL 让 `document_chunks` 与 `document_sections` 两个全文索引随同一文档版本同时激活、回滚与清理；版本激活前 MUST NOT 让任一索引出现「新版本可检索、旧版本已清理」的中间态；purge 与 rollback MUST 同时处理两侧，MUST NOT 只处理其中一侧。

#### Scenario: 新版本激活

- **WHEN** 文档新版本完成向量化并激活
- **THEN** chunk 索引与 section 索引都只返回新版本内容

#### Scenario: 回滚

- **WHEN** 文档回滚到上一版本
- **THEN** 两个索引同时切回上一版本，检索不出现跨版本混合结果

#### Scenario: 一侧写入失败

- **WHEN** 其中一侧索引在激活前写入失败
- **THEN** 不执行激活，旧版本继续服务，失败可观测

### Requirement: 泛问题必须按章节覆盖装配且显式标注省略

系统 SHALL 在 broad 模式下返回每篇文档一条结果：按 H2 分组选取 aspect 代表章节，组内按 `sectionIndex` 排序展开整节；默认最多返回 2 篇文档、文档预算默认 2200 token；放不下的整节 MUST 省略并写入 `omittedSections`；结果 MUST 携带文档标题、章节路径与 included / omitted 清单；回答 prompt MUST 约束只能使用 included 章节，MUST NOT 推断或补全未包含章节。

#### Scenario: 平台规则泛问

- **WHEN** 用户询问平台规则
- **THEN** included 至少覆盖禁售品、账号封禁（含理由表）与申诉流程章节

#### Scenario: 超预算省略

- **WHEN** 候选文档的章节总量超过文档预算
- **THEN** 超出部分整节省略且出现在 omitted 清单中

#### Scenario: 最多两篇

- **WHEN** 候选文档超过两篇
- **THEN** 只返回分数最高的两篇，每篇一条结果

### Requirement: 泛问题模式必须可降级

系统 SHALL 在 section 索引不可用、摘要缺失、重排超时或依赖调用失败时退回 specific 检索或按 RRF 排序继续回答；MUST NOT 因 broad 链路失败返回空结果、拒答或中止本轮；降级 MUST 记录原因与最终使用的模式。

#### Scenario: section 索引不可用

- **WHEN** `document_sections` 索引不可用或查询失败
- **THEN** 本轮按 specific 路径回答，trace 记录降级原因

#### Scenario: 重排超时

- **WHEN** broad 的 section 重排超时
- **THEN** 使用 RRF 排序装配结果并继续回答

#### Scenario: 摘要缺失

- **WHEN** 某 section 没有摘要或 summary_embedding
- **THEN** 该 section 仍可通过 headingPath 与正文进入候选，不被整体丢弃
