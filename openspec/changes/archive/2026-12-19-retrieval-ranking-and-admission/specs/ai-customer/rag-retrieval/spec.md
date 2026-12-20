# Spec Delta

## MODIFIED Requirements

### Requirement: 检索结果必须按来源层可观测

系统 SHALL 在检索报告中记录每个候选来自哪一层（向量 / 全文）及其在该层的排名，并记录是否执行重排、重排是否超时、候选按文档归并后的分组数；报告 MUST 记录本次检索模式（`specific` / `broad`），broad 模式下 MUST 记录每篇结果文档的 `includedSections` 与 `omittedSections`；检索 debug 与 trace 的 `retrieval` stage MUST 记录本次最终入选的 `selection`（`topK`、门卫后候选数、保底入选文档的 docId / 命中词项 / 来源、`dropped`）；MUST NOT 只给出合并后的最终列表。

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

#### Scenario: 最终入选原因可见

- **WHEN** 某文档在 topK 之外通过关键词/标题保底入选
- **THEN** `selection.guaranteed` 记录该文档的 docId、命中词项与来源（keyword / title），并记录门卫后候选数与未入选数

### Requirement: 检索候选必须按文档归并后截断

重排后系统 SHALL 按文档分组，组内按章节顺序排列；组内被选中的分块覆盖所在章节不少于 60% token 时 SHALL 取章节全文，否则 SHALL 按字符区间拼接并显式标记缺口；组分数 MUST 取组内最高分；系统 SHALL 先按组分数取前 `topK` 个文档作为保底，当 rerank 成功、门卫接受且 `retrieval.lexicalGuarantee.enabled` 未关闭时，SHALL 从门卫后未入选文档中按原问句与改写变体词项匹配文档 `title` / `keywords`，按词项在候选池中的区分度加权（泛词权重低于罕见词）且关键词命中优先于标题命中排序，最多补入 `retrieval.lexicalGuarantee.maxExtra`（默认 1，范围 0–2）篇文档；门卫整体拒绝、无候选或 rerank 不可用时 MUST NOT 产生保底结果；最终结果 MUST 受现有上下文 token 预算约束，MUST NOT 让同一文档占据多个结果位。对已入选文档，系统 SHALL 在单文档补充上限与该文档内容预算内，纳入同文档中与问题相关但未被召回的章节；章节匹配 SHALL 使用原问句与改写变体分词之后的并集，对英文词项做轻量词形归一，并同时检查章节标题、标题路径、摘要与正文，标题/路径/摘要命中的权重 MUST 高于正文命中；章节区分 MUST NOT 依赖 `headingPath` 首段的文档标题，命中只在文档标题中出现的单个主题词、或只命中单个摘要/正文词项时 MUST NOT 触发整节扩展，必须命中非文档标题的章节标题/子路径或至少命中 2 个不同词项；补充与省略 MUST 在检索调试信息中可观察；无相关未命中章节、章节摘要缺失或章节读取失败时 MUST 保持仅还原命中章节的行为，MUST NOT 报错、MUST NOT 丢文档、MUST NOT 切断章节或表格。

#### Scenario: 同文档多段合并

- **WHEN** 同一文档有 3 个分块进入候选
- **THEN** 最终结果只返回 1 条该文档，且内容按章节顺序排列

#### Scenario: 覆盖不足标记缺口

- **WHEN** 选中分块覆盖所在章节不足 60% token
- **THEN** 内容按字符区间拼接，并在缺口处显式标记省略

#### Scenario: 按文档截断

- **WHEN** 两个文档共命中 5 个分块且 topK 为 3
- **THEN** 返回 2 条文档级结果，不出现同一文档的重复结果

#### Scenario: 正确文档排在第 k+1 名但关键词命中

- **WHEN** `shipping-policy` 在候选池中但 rerank 排名在 `topK` 之外，文档 `keywords` 含查询词项（如 `发货`）
- **THEN** 该文档通过关键词保底入选，并在 `selection.guaranteed` 中记录命中词与来源

#### Scenario: 门卫拒绝时不保底

- **WHEN** 相关性门卫整体拒绝本轮检索
- **THEN** 返回空结果，不产生任何保底文档

#### Scenario: 关闭保底回退旧行为

- **WHEN** `retrieval.lexicalGuarantee.enabled` 为 `false`
- **THEN** 最终入选恢复为纯 `topK` 截断

#### Scenario: 长文档补充未命中章节

- **WHEN** 已入选的长文档只命中 1 个章节，同文档另有与问题相关但未被召回的章节
- **THEN** 结果在该文档预算内包含这些章节，检索调试信息记录补充与省略的章节清单

#### Scenario: 变体与词形归一回补章节

- **WHEN** 问句含 `When will this order be shipped?` 或 `Can it be delivered to Cebu? About how many days?`
- **THEN** `Shipping Timeline` 等未命中的相关章节可被章节扩展补入，标题/路径/摘要命中优先于正文命中

#### Scenario: 文档主题词或单个泛化词不触发扩展

- **WHEN** 查询词只命中文档标题重复词（如 `Withdrawal`），或只在某个无关章节摘要中命中 1 个泛化词（如 `准备`）
- **THEN** 该章节不被整节追加，`sectionExpansion` 不记录噪声章节

#### Scenario: 补充超预算整节省略

- **WHEN** 相关未命中章节的补充量超过单文档补充上限或该文档内容预算
- **THEN** 放不下的章节整体省略并记录，不切断章节或表格

#### Scenario: 章节读取失败保持原行为

- **WHEN** 章节正文读取失败或章节摘要缺失
- **THEN** 结果与仅还原命中章节时一致，不报错，也不丢弃已入选文档

#### Scenario: 无需补充时不增加内容

- **WHEN** 文档全部章节均已命中，或同文档没有相关未命中章节
- **THEN** 结果不产生额外内容

### Requirement: 检索重排必须覆盖完整候选池且可超时回退

向量层与全文层 MUST 各取 30–40 条候选（`max(topK*8, 30)` 夹取区间内），去重后对完整候选池执行重排；重排输入 MUST 包含标题、章节路径、文档关键词与正文，关键词为空时不增加空行；重排超时 MUST 默认 1800 毫秒，超时后 MUST 按 RRF 排序继续，并在报告中记录输入条数与超时标记；MUST NOT 只重排 topK 条候选，MUST NOT 因超时返回空结果。

#### Scenario: 候选池大于 topK

- **WHEN** topK 为 3 且两层可用候选超过 30 条
- **THEN** 重排输入包含不少于 30 条去重后的候选

#### Scenario: 关键词参与重排

- **WHEN** 文档关键词含 `shipping` / `发货`，`.rerank` 对候选文档打分
- **THEN** 送入 reranker 的文档文本包含这些关键词

#### Scenario: 重排超时回退

- **WHEN** 重排超过配置的超时时间
- **THEN** 系统按 RRF 排序继续回答，并在报告中标记重排超时

#### Scenario: 候选不足

- **WHEN** 两层合计只有 12 条去重候选
- **THEN** 重排输入使用实际 12 条候选，不报错也不补空
