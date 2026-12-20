# ai-customer/rag-retrieval Specification

## Purpose

规定 RAG 检索如何理解中文与中英混排问题、关键词层如何把问题匹配到文档，以及检索质量必须如何分层报告。它保证中文问题不会在分词阶段被丢弃，也不依赖单一向量通道。

## Requirements

### Requirement: 中文与中英混排必须产生可检索的词项

系统 SHALL 从中文文本中提取长度不少于 2 的连续片段（二元组），并在中英混排输入中同时保留 Latin 词项；MUST NOT 因非 ASCII 字符而把整段中文丢弃。词项 MUST 去重并受数量上限约束。

#### Scenario: 纯中文问题

- **WHEN** 用户输入「怎么退货？」
- **THEN** 分词结果非空，且包含「退货」这一可匹配词项

#### Scenario: 中英混排问题

- **WHEN** 用户输入「退货 refund 怎么申请」
- **THEN** 分词结果同时包含中文二元组与 `refund`

#### Scenario: 单字与标点

- **WHEN** 输入只含单字中文或纯标点
- **THEN** 系统不产生无意义词项，且不因空词项报错

### Requirement: 全文索引必须覆盖文档关键词

系统 SHALL 把文档关键词纳入全文检索的可搜索字段，使中文关键词与英文正文之间可以互相命中。

#### Scenario: 中文问题命中双语关键词

- **WHEN** 用户用中文提问，而目标文档正文为英文、关键词含对应中文
- **THEN** 全文检索层返回该文档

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

### Requirement: 英文检索行为不得退化

系统 SHALL 保持 Latin 文本现有的分词、停用词与长度过滤行为；非英文查询的归一化 MUST NOT 删除数字、单号、SKU、金额与产品名；纯英文查询 MUST NOT 触发非英文改写或非英文归一化。

#### Scenario: 纯英文问题

- **WHEN** 用户输入「Where is my refund?」
- **THEN** 召回使用的词项与变更前一致，全文层仍可命中

#### Scenario: 查询含编号

- **WHEN** 非英文查询包含订单号、SKU 或金额
- **THEN** 归一化后的查询仍保留这些词项

#### Scenario: 纯英文不归一化

- **WHEN** 用户输入纯英文问题
- **THEN** 系统不生成非英文归一化查询，也不触发查询改写

### Requirement: 无关问题必须拒答

系统 SHALL 以按文档归并后的最高分判断是否拒答，最高分低于配置阈值时返回空结果，不得把低相关文档交给回答模型；阈值 MUST 可配置，默认值 MUST 由正负样本校准得出；重排超时 MUST NOT 被直接当成拒答或放行，MUST 按 RRF 排序后的最高分继续判定。

#### Scenario: 域外问题

- **WHEN** 用户询问与知识库无关的问题
- **THEN** 归并后的最高分低于阈值，系统返回空结果

#### Scenario: 关键词命中

- **WHEN** 问题命中知识库关键词
- **THEN** 即使重排分数偏低，该文档仍可保留

#### Scenario: reranker 不可用

- **WHEN** reranker 未启用或返回空
- **THEN** 系统不套用重排阈值，继续使用 RRF 降级排序

#### Scenario: 重排超时且分数低于阈值

- **WHEN** 重排超时，且 RRF 排序后的最高分低于阈值
- **THEN** 系统返回空结果，并记录拒答原因为重排超时后的阈值判定

#### Scenario: 重排超时且分数达到阈值

- **WHEN** 重排超时，且 RRF 排序后的最高分达到阈值
- **THEN** 系统按 RRF 排序结果继续回答，不因超时拒答

### Requirement: 信息类问题必须触发知识库检索

系统 SHALL 在 consultable 意图（order、wallet、coupon、user、product、lucky-draw、kyc、rag）下，每轮生成回答前并行预取一次知识库，不得以问句是否命中信息题词表作为前置条件。`pendingConfirm` 与 `general` 除外。检索结果为空 MUST NOT 成为跳过检索的理由；MUST NOT 只凭域工具结果或模型自带知识回答政策类断言。同一轮最多预取一次，重试 MUST 幂等。

#### Scenario: 订单意图问发货时效

- **WHEN** 用户问「多久发货」，意图落在订单域且属于信息类问题
- **THEN** 系统在生成回答前执行知识库检索，命中的文档随回复下发

#### Scenario: 工具事实问题

- **WHEN** 用户问「我的余额还有多少」，问题只依赖账户数据
- **THEN** 系统仍调用工具作答，同时允许已预取的知识库结果作为政策补充，二者并存

#### Scenario: 检索无结果

- **WHEN** 信息类问题检索后没有任何候选
- **THEN** 系统按无依据规则降级，而不是编造一段政策说明

#### Scenario: 问句未命中信息题词表

- **WHEN** 用户以不含「怎么、规则、多久」等标记的说法提出可回答的政策问题，意图仍为 consultable
- **THEN** 系统照常预取知识库，不因词表未命中而跳过

#### Scenario: 同一轮重试

- **WHEN** 同一轮因超时或重试再次进入编排
- **THEN** 知识库只预取一次，不产生重复检索或重复模型调用

### Requirement: 中文问句必须能命中英文知识库

系统 SHALL 在检索前把含非英文标记（中文或菲语）的问句改写为知识库主要语言（英文）的短查询，改写 MUST 保留原问句的意图、对象、疑问词、数字与专有名词；改写超时 MUST 默认 1.2 秒；改写不可用时 MUST 退回只用原问句检索，MUST NOT 因改写失败中止整轮回答。检索 MUST 同时用原问句与改写问句召回候选。重排时系统 SHALL 先评估原问句：原问句重排成功、最高分达到语义可信线，且问句不是拉丁字母书写的非英文问句时，MUST 采用原问句分数与排序；否则（原问句低于可信线、重排失败/超时，或问句为拉丁字母非英文）SHALL 对原问句与每个改写问句重排。融合各问句分数时，同一分块 MUST 以原问句分为基准：仅当原问句未返回该分块、原分不可用/非正，或变体分不低于原分的 1.2 倍时，才 SHALL 采用各变体中的最高分并标记来源为变体；否则 MUST 保留原问句分与排序，微弱变体优势 MUST NOT 改写原问句已排定的中段顺序。相关性门卫 MUST 使用上述融合后的分数与原问句词项锚点判定；纯英文问句 MUST NOT 触发改写或使用改写变体。

#### Scenario: 中文问英文文档

- **WHEN** 用户用中文问「抽奖券怎么获得」，知识库中对应文档为英文 `Lucky Draw Rules`
- **THEN** 该文档出现在检索候选中，并按 Hit@3 计为命中

#### Scenario: 改写失败

- **WHEN** 查询改写服务超时或返回空
- **THEN** 系统用原问句继续检索，且不向用户暴露改写失败

#### Scenario: 菲语问句触发改写

- **WHEN** 用户以菲语提问，问句包含菲语助词或疑问词
- **THEN** 系统触发一次英文改写，并同时用原问句与改写问句召回

#### Scenario: 纯英文不触发改写

- **WHEN** 用户输入纯英文问题
- **THEN** 系统不调用查询改写

#### Scenario: 原问句已可信时不改变排序

- **WHEN** 非拉丁非英文问句的原问句重排最高分达到语义可信线
- **THEN** 系统只采用原问句重排分数与排序，不调用改写变体重排，避免变体高分把无关文档排到前面

#### Scenario: 原问句低分时改写变体须达到提升门槛

- **WHEN** 原问句重排失败、低于可信线，或原问句重排最高分低于门卫要求
- **THEN** 系统同时重排原问句与改写问句；分块的变体分只有达到原分 1.2 倍（或原分不可用/非正）才改写该分块分数与排序，否则保留原分，并按融合分数通过相关性门卫

#### Scenario: 变体微弱优势不改写原问句中段排序（r16）

- **WHEN** 原问句重排将正确文档排在第 3，变体分仅为另一分块原分的约 1.1 倍且会跨过第 3 名边界
- **THEN** 系统保留原问句分数与排序，第 3 名文档不被挤出 topK，且该分块来源仍记为原问句

#### Scenario: 变体优势达到门槛时提升来源

- **WHEN** 变体分不低于某分块原问句分的 1.2 倍，或原问句未返回该分块
- **THEN** 系统采用变体最高分并标记该分块来源为变体，按融合分数排序

#### Scenario: 拉丁字母非英文问句始终参与变体融合

- **WHEN** 用户以他加禄语或 Taglish 等拉丁字母非英文问句提问，且存在英文改写变体
- **THEN** 系统即使原问句重排分达到可信线，仍重排改写变体并按同一 1.2 倍门槛提升分块，避免不可靠的原问句分数压制正确文档，同时微弱变体优势不改写排序

### Requirement: 检索跳过必须可观测

系统 SHALL 为每一轮记录是否预取知识库，以及未执行时的真实原因码（`pending_confirm`、`general_chat`、`service_unavailable`、`service_error` 等）；MUST NOT 出现原因缺失或未知占位。执行了检索但结果为空时，MUST 记为已检索且候选数为 0，使「未检索」与「检索了但没命中」可区分。

#### Scenario: 未检索

- **WHEN** 某轮没有执行知识库检索
- **THEN** 观测记录中能读到未检索的具体原因码

#### Scenario: 检索了但没命中

- **WHEN** 某轮执行了检索但结果为空
- **THEN** 观测记录区分于未检索，并记录候选数量为 0

#### Scenario: 跳过原因不得为空

- **WHEN** 任一提前返回路径跳过知识库预取
- **THEN** 该轮记录包含非空原因码，不出现缺失或 `?`

#### Scenario: 服务不可用

- **WHEN** 检索服务不可用或超时
- **THEN** 该轮记录 `service_unavailable` 或超时标记，回答继续走工具或澄清，不阻塞

### Requirement: 检索必须排除已删除文档

向量检索与全文检索 MUST 排除 `deletedAt` 非空的文档；全文命中 MUST 按文档标识校验其仍存在、未删除且启用，校验查询失败时 MUST 丢弃全部全文命中；两层候选 MUST 只包含文档 active 版本的分块。

#### Scenario: 删除后检索不命中

- **WHEN** 一份文档被软删后用户提出相关问题
- **THEN** 向量层与全文层都不返回该文档

#### Scenario: Meili 残留命中被过滤

- **WHEN** 全文索引仍保留已软删文档的分块并被检索命中
- **THEN** 系统按文档标识校验后丢弃该命中，不把文档交给回答模型

#### Scenario: 存活校验失败

- **WHEN** 校验全文命中对应文档是否存活时查询失败
- **THEN** 系统丢弃全部全文命中，只用向量层结果继续，MUST NOT 返回未校验的全文命中

### Requirement: 非英文查询必须经归一化召回

系统 SHALL 对含非英文标记（中文或菲语）的查询生成归一化查询：移除疑问词、助词与客套词，保留实词、数字、编号、金额与产品名；先以归一化查询执行全文检索，0 命中时再以原查询检索，按分块标识合并取较高分；同义词与短语匹配策略 MUST 可配置；旧子串关键词层 MUST 默认停用，仅可通过配置开关临时恢复。

#### Scenario: 菲语问句归一化命中

- **WHEN** 用户输入 `ano ang rules ng platform`
- **THEN** 归一化查询必含 `rules` 与 `platform`，且全文层命中数大于 0

#### Scenario: 归一化查询无命中

- **WHEN** 归一化查询返回 0 条命中
- **THEN** 系统用原查询再检索一次，并按分块标识合并两次结果取较高分

#### Scenario: 纯英文不归一化

- **WHEN** 用户输入纯英文查询
- **THEN** 系统只执行一次原查询检索，不生成归一化查询

#### Scenario: 旧关键词层回滚开关

- **WHEN** 旧关键词层开关被打开
- **THEN** 旧子串关键词层恢复工作；开关关闭时关键词召回只走全文索引

### Requirement: 检索候选必须按文档归并后截断

重排后系统 SHALL 按文档分组，组内按章节顺序排列；组内被选中的分块覆盖所在章节不少于 60% token 时 SHALL 取章节全文，否则 SHALL 按字符区间拼接并显式标记缺口；组分数 MUST 取组内最高分；系统 SHALL 先按组分数取前 `topK` 个文档作为保底，当 rerank 成功、门卫接受且 `retrieval.lexicalGuarantee.enabled` 未关闭时，SHALL 从门卫后未入选文档中按原问句与改写变体词项匹配文档 `title` / `keywords`，按词项在候选池中的区分度加权（泛词权重低于罕见词）且关键词命中优先于标题命中排序，最多补入 `retrieval.lexicalGuarantee.maxExtra`（默认 1，范围 0–2）篇文档；词面保底未占满名额且紧随第 `topK` 名的未入选文档组分数不低于第 `topK` 名分数的 90% 时，SHALL 按候选顺序补入近似同分文档并记录 `selection.nearTie`（含 `docId`、`score`、`boundaryScore`）；近似同分保底 MUST 与词面保底共享同一开关、`maxExtra` 名额与 `topK + maxExtra` 总条数上限，且词面保底优先；门卫整体拒绝、无候选或 rerank 不可用时 MUST NOT 产生保底结果；最终结果 MUST 受现有上下文 token 预算约束，MUST NOT 让同一文档占据多个结果位。对已入选文档，系统 SHALL 在章节开启（`retrieval.sectionExpansion.enabled` 未关闭）时纳入同文档中与问题相关但未被召回的章节：默认（`retrieval.sectionExpansion.semanticEnabled` 未关闭）使用查询向量与当前对外版本章节摘要向量的余弦相似度选择未命中章节，相似度不低于 `retrieval.sectionExpansion.semanticThreshold`（默认 0.45）且单节估算不超过 `retrieval.sectionExpansion.semanticSectionMaxTokens`（默认 700）的章节按相似度降序、按文档顺序贪心装入，单文档装配后不超过 `retrieval.sectionExpansion.semanticDocMaxTokens`（默认 2000），整轮新增补充章节合计不超过 `retrieval.sectionExpansion.semanticTotalMaxTokens`（默认 2500，原文档内容不计入该上限、仍受上下文装配预算约束），超限章节 MUST 整节省略并记录 `omitted`，输出章节 MUST 按 `sectionIndex` 排序；语义扩选成功时 MUST NOT 再混入词面扩展噪声，且扩选结果 MUST 标记为已装配并携带章节单元，在上下文装配层与其他结果共用统一预算、按章节整节装入或省略，MUST NOT 被静默截断。语义扩选关闭、查询向量不可用、相似度查询失败或目标文档没有摘要向量时 SHALL 回退到词面章节扩展：使用原问句与改写变体分词之后的并集，对英文词项做轻量词形归一，并同时检查章节标题、标题路径、摘要与正文，标题/路径/摘要命中的权重 MUST 高于正文命中；章节区分 MUST NOT 依赖 `headingPath` 首段的文档标题，命中只在文档标题中出现的单个主题词、或只命中单个摘要/正文词项时 MUST NOT 触发整节扩展，必须命中非文档标题的章节标题/子路径或至少命中 2 个不同词项。补充与省略 MUST 在检索调试信息中可观察，语义扩选记录 `strategy=semantic`；无相关未命中章节、章节摘要缺失或章节读取失败时 MUST 保持仅还原命中章节的行为，MUST NOT 报错、MUST NOT 丢文档、MUST NOT 切断章节或表格。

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

#### Scenario: 正确文档排在第 k+1 名且近似同分
- **WHEN** 候选文档 rerank 排名第 `topK + 1` 名，其组分数不低于第 `topK` 名分数的 90%，且 topK 已有词面锚点
- **THEN** 该文档通过近似同分保底入选，并在 `selection.nearTie` 中记录 `docId`、`score`、`boundaryScore`

#### Scenario: 门卫拒绝时不保底

- **WHEN** 相关性门卫整体拒绝本轮检索
- **THEN** 返回空结果，不产生任何保底文档

#### Scenario: 关闭保底回退旧行为

- **WHEN** `retrieval.lexicalGuarantee.enabled` 为 `false`
- **THEN** 最终入选恢复为纯 `topK` 截断

#### Scenario: 长文档补充未命中章节

- **WHEN** 已入选的长文档只命中 1 个章节，同文档另有与问题相关但未被召回的章节
- **THEN** 结果在该文档预算内包含这些章节，检索调试信息记录补充与省略的章节清单

#### Scenario: 语义章节扩选按摘要向量补回未命中章节

- **WHEN** 语义扩选开启且当前对外版本的未命中章节摘要向量与查询向量余弦相似度不低于阈值
- **THEN** 结果按相似度降序、按文档顺序贪心纳入章节，输出按 `sectionIndex` 排序，调试信息记录 `strategy=semantic` 的补充与省略清单，结果携带已装配标记

#### Scenario: 语义章节低于阈值不混入词面噪声

- **WHEN** 未命中章节的查询相似度低于阈值，即使正文含查询词
- **THEN** 该章节不被追加，且不回退词面扩展补入噪声章节

#### Scenario: 语义章节扩选关闭或不可用时回退词面扩展

- **WHEN** `retrieval.sectionExpansion.semanticEnabled` 为 `false`，或查询向量不可用、相似度查询失败、目标文档没有摘要向量
- **THEN** 回退到词面章节扩展，结果与关闭语义扩选前的行为一致

#### Scenario: 语义扩选超预算整节省略

- **WHEN** 语义候选章节超过单节上限、单文档上限或整轮总预算
- **THEN** 放不下的章节整体省略并记录，不切断章节或表格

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

### Requirement: 检索结果必须暴露实际装配的章节与分块范围

检索结果 SHALL 暴露本轮实际装入结果内容的完整章节 `includedSections` 与组内命中分块 `matchedChunkIds`；分组还原时仅当分块覆盖所在章节不少于 60% 而取章节全文时，才将该章节计入 `includedSections`，部分还原章节只通过 `matchedChunkIds` 暴露命中分块；语义或词面扩选整节追加的章节 MUST 并入 `includedSections`，被预算省略的章节 MUST NOT 计入；broad 模式保持既有 `includedSections` / `omittedSections` 语义。

#### Scenario: 分组命中多个完整章节

- **WHEN** 同一文档命中多个章节且每个章节都按全文还原
- **THEN** 结果同时携带组内全部命中 `matchedChunkIds` 与全部完整章节 `includedSections`

#### Scenario: 部分还原章节不冒充整节

- **WHEN** 命中的分块覆盖所在章节不足 60% 而按字符区间拼接
- **THEN** 该章节不加入 `includedSections`，命中分块仍全部出现在 `matchedChunkIds`

#### Scenario: 语义扩选追加章节可观察

- **WHEN** 语义章节扩选将未命中章节整节追加到结果内容
- **THEN** 该章节必须出现在结果的 `includedSections` 中，且因预算被省略的章节不得出现

#### Scenario: 上下文预算截断后不伪造交付

- **WHEN** 结果在上下文装配阶段被截断或无法确定其内容完整进入提示词
- **THEN** 该结果 MUST NOT 作为完整交付范围提供给必答事实计划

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

### Requirement: RAG 结果装配必须按内容预算且不得切半张表

系统 SHALL 为每条结果先扣除固定展示开销；仅含普通分块的 specific 路径 SHALL 按 `min(内容 token, 公平份额)` 分配内容预算。broad 路径 MUST 按每篇文档的独立预算装配整节内容，超预算的章节主体整节省略并记录，MUST NOT 切分章节或表格。当本轮存在已装配文档（文档归并结果、broad 文档或章节扩选结果，携带章节单元 `contentSections`）时，上下文装配 SHALL 对所有结果（含普通分块）共用同一份剩余预算统一分配：主命中优先完整保留，其余结果按内容 token 从小到大完整装入；已装配文档装不下整篇时 SHALL 按章节单元整节贪心装入，放不下的章节整节省略并在正文追加 `[omitted: ...]` 标记，MUST NOT 切分章节或表格、MUST NOT 按结果条数均分、MUST NOT 因 `preassembled` 或 `resultKind=document` 标记而无条件直通绕过预算。仅当首个章节单元也无法放入时才 SHALL 按句/表格行边界兜底截断并显式标记 `…[truncated]`；截断 MUST NOT 静默发生。`deliveredHits` MUST 只反映实际完整交付的内容：整篇完整保留时保留原命中范围；按章节部分交付时 MUST 仅报告已交付章节对应的 `includedSections` 与分块 id，被省略章节 MUST NOT 计入；兜底截断或被整体省略的结果 MUST NOT 报告为已交付。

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

#### Scenario: 已装配文档与普通片段统一预算

- **WHEN** 同轮检索结果包含归并文档、语义扩选结果或 broad 文档，以及普通分块片段
- **THEN** 所有结果按统一剩余预算分配，主命中优先完整保留，其余按长度从小到大装入；已装配文档装不下时按章节整节装入或省略，不因 `preassembled`/`resultKind=document` 标记直通，也不被静默字符截断

#### Scenario: 按章节部分交付只报告已交付范围

- **WHEN** 已装配文档只装入部分章节，其余章节被省略
- **THEN** 正文仅包含已装入章节并附 `[omitted: ...]` 标记，`deliveredHits` 只列出已交付章节的 `includedSections` 与分块 id，被省略章节不出现在正文也不计入交付命中

#### Scenario: 章节整节都放不下时兜底截断并清空交付

- **WHEN** 已装配文档连首个章节单元都超出剩余预算
- **THEN** 系统按句/表格行边界截断首节正文并标记 `…[truncated]`，该结果 MUST NOT 出现在 `deliveredHits` 中

#### Scenario: 归并文档不因缺失标记而区别对待

- **WHEN** 文档归并结果未带 `preassembled=true`，但携带章节单元
- **THEN** 上下文装配层同样按统一预算与章节单元整节装入/省略，不把它当成普通分块按公平份额截断

### Requirement: 索引设置必须幂等收敛

系统 SHALL 在启动与重建时重写全文索引设置；并发重写 MUST 成功并收敛到同一份设置；MUST NOT 产生重复索引或重复文档。

#### Scenario: 并发启动

- **WHEN** 两个实例同时启动并重写同一索引设置
- **THEN** 两次写入都成功，最终设置一致，且不产生错误或重复索引

#### Scenario: 重复启动

- **WHEN** 同一实例连续启动两次
- **THEN** 索引数量与文档数量不增长，设置保持幂等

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
