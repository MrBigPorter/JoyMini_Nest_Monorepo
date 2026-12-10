# Spec Delta

## ADDED Requirements

### Requirement: 上传必须校验真实文件格式

系统 SHALL 在上传入口校验文件真实格式：扩展名初筛（大小写不敏感）、magic bytes（PDF 必须以 `%PDF-` 开头）、文本编码（Markdown 必须为合法 UTF-8 且不含 NUL）、单文件大小上限与 PDF 页数上限；格式、编码或页数不合规 MUST 返回 422 且 MUST NOT 落库；大小超限 MUST 返回可读的 4xx。校验行为 MUST 可按配置在 reject / warn 之间切换。

#### Scenario: 伪造 PDF 扩展名

- **WHEN** 上传一个扩展名为 `.pdf` 但内容不是 PDF 的文件
- **THEN** 接口返回 422 且知识库不产生新文档

#### Scenario: PDF 超过页数上限

- **WHEN** 上传页数超过 `ingest.maxPdfPages` 的 PDF
- **THEN** 接口返回 422，并在错误信息中注明页数上限

#### Scenario: 非法编码的 Markdown

- **WHEN** 上传含 NUL 或非法 UTF-8 字节的 `.md` 文件
- **THEN** 接口返回 422 且不落库

#### Scenario: 合法文件通过

- **WHEN** 上传扩展名大小写混排的合法 `.MD` 或 `.PDF` 文件
- **THEN** 校验通过并进入后续解析流程

### Requirement: 解析失败必须持久化并可运维

系统 SHALL 为解析阶段设置可配置超时，并在解析失败（超时、异常、提取为空）时持久化 `processStatus='failed'`、`processFailedStage='parse'`、失败原因、失败时间与次数；同 `docId+locale` 的文档已存在时 MUST 只更新失败字段，MUST NOT 改动正文或版本；可以确定文档域但尚无记录时 MAY 创建不可检索的 stub（`isActive=false`、`activeVersion=0`），并在 422 响应中返回 documentId；MUST NOT 只返回 400 而不留任何可查状态。

#### Scenario: 解析超时

- **WHEN** PDF 解析超过 `ingest.parseTimeoutMs`
- **THEN** 文档状态变为 failed、阶段为 parse，失败原因与次数可查且可重试

#### Scenario: 已有文档解析失败

- **WHEN** 同一 `docId+locale` 的文档已存在，而新上传文件解析失败
- **THEN** 只更新该文档的失败字段，正文与 `activeVersion` 保持不变

#### Scenario: 可确定域的新文档解析失败

- **WHEN** 上传携带可解析的 domain 且解析失败，库中尚无对应文档
- **THEN** 系统创建不可检索的 stub，并在 422 响应中返回 documentId

#### Scenario: stub 不参与检索

- **WHEN** 检索命中路径扫描知识库
- **THEN** 失败 stub 不出现在向量层、全文层或章节索引的候选里

### Requirement: 文档必须记录解析来源与格式元数据

系统 SHALL 在每次成功解析后记录 `sourceFormat`、`mimeType`、`fileSize`、`pageCount`（仅 PDF）与 `parser`，并让文档详情接口返回这些字段；质量统计 MUST 能按格式区分 Markdown 与 PDF。

#### Scenario: PDF 元数据

- **WHEN** 成功上传一份 PDF
- **THEN** 文档详情返回页数、文件大小、格式 `pdf` 与实际解析器名称

#### Scenario: Markdown 元数据

- **WHEN** 成功上传一份 Markdown
- **THEN** 文档详情返回格式 `md`，页数为空，文件大小与实际一致

### Requirement: 章节级增量必须复用未变内容

系统 SHALL 在生成新版本时按 `sectionKey + contentHash` 与上一 active 版本比对：未变化的章节 MUST 复用其 chunk embedding、section 摘要与 `summary_embedding`，只对变化章节重新调用 embedding 与摘要模型；复用 MUST 幂等（重复任务不重复计费）；复用行 MUST 仍然写入 chunk 与 section 两个全文索引，MUST NOT 因增量标记被跳过。

#### Scenario: 十节改一节

- **WHEN** 新版本只有 1 个章节内容变化，其余 9 节未变
- **THEN** 只对 1 个变化章节重新生成 embedding 与摘要，9 节复用既有结果

#### Scenario: 全部未变

- **WHEN** 新版本所有章节的 `sectionKey + contentHash` 都与上一版本相同
- **THEN** 不产生新的 embedding 或摘要模型调用，复用行仍出现在两个索引中

#### Scenario: 重复增量任务

- **WHEN** 同一版本的增量处理任务被重复执行
- **THEN** 结果与执行一次相同，不重复计费

### Requirement: 索引必须可与数据库对账

系统 SHALL 支持按文档对账 chunk 与 section 两个全文索引：以 PG active 版本的记录为准，删除 Meili 中同文档的孤儿记录、补齐缺失记录，且 MUST NOT 改变文档的 `activeVersion` 或索引中的版本标记；对账 MUST 幂等；激活流程 MAY 在成功后 best-effort 触发对账，对账失败 MUST 可观测且 MUST NOT 回滚或阻塞激活。

#### Scenario: 删除旧版本残留

- **WHEN** Meili 中残留了文档旧版本或已删除的 chunk / section
- **THEN** 对账删除这些孤儿，两个索引的条数与 PG active 版本一致

#### Scenario: 重复对账

- **WHEN** 对同一文档连续执行两次对账
- **THEN** 第二次不产生任何删除或新增，结果与第一次相同

#### Scenario: Meili 不可用

- **WHEN** 激活后触发对账时 Meili 不可用
- **THEN** 对账失败被记录，激活结果与文档版本保持不变
