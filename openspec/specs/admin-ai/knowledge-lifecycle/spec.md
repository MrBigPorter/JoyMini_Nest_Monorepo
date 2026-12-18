# admin-ai/knowledge-lifecycle Specification

## Purpose
规定知识文档正文写入的版本化契约，使每次内容变化都能被识别、回滚与比对，而纯元数据操作不会伪装成语料变化。

## Requirements

### Requirement: 正文每次写入必须刷新内容哈希

系统 SHALL 在每条正文写入路径（上传、内容更新、管理端编辑）同步写入 `contentHash = sha256(规范化后正文)`；MUST NOT 只在生成候选或首次入库时写入。

#### Scenario: 上传新文档

- **WHEN** 运营上传或替换一份文档正文
- **THEN** 该文档的 `contentHash` 等于本次正文的 sha256

#### Scenario: 更新正文

- **WHEN** 运营通过内容更新接口修改正文
- **THEN** `contentHash` 随新正文刷新，旧值不再残留

#### Scenario: 只改元数据

- **WHEN** 运营只修改名称、关键词或分类
- **THEN** `contentHash` 保持不变

### Requirement: 文档业务键创建后不可变

系统 SHALL 在文档创建后拒绝修改 `docId` 与 `locale`；请求 MUST 返回可读错误并说明业务键不可变。

#### Scenario: 尝试改 docId

- **WHEN** 调用方提交不同的 `docId`
- **THEN** 请求被拒绝，已有文档与用例映射不受影响

#### Scenario: 尝试改 locale

- **WHEN** 调用方提交不同的 `locale`
- **THEN** 请求被拒绝，并提示用新文档承载另一种语言

### Requirement: 正文更新必须保留旧版本

系统 SHALL 以追加新版本的方式更新正文、重建与重新切片，并在保留期内保留旧版本分块与章节；MUST NOT 先删除旧分块再重建，MUST NOT 以 `documentId` 单条件跨版本删除。回滚 SHALL 能在保留期内恢复上一激活版本，章节与分块按同一保留期成对清理。

#### Scenario: 更新后可回滚

- **WHEN** 正文更新完成且尚未超过保留期
- **THEN** 上一版本的分块仍可读取，可执行回滚

#### Scenario: 更新不销毁回滚窗口

- **WHEN** 运营通过内容更新接口修改正文
- **THEN** 旧版本分块保留至保留期结束，不因更新被立即删除

#### Scenario: 重建不删除旧版本

- **WHEN** 运营触发重建或重新切片
- **THEN** 旧 `activeVersion` 的章节与分块保留，直到新版本激活且保留期结束

#### Scenario: 保留期结束成对清理

- **WHEN** 某版本的保留期结束
- **THEN** 该版本的章节与分块同时被清理，不出现只清分块或只清章节的残留

### Requirement: 章节结构必须随分块持久化

系统 SHALL 在每条正文写入路径（上传、创建、正文更新、重建、回滚、重新切片）于同一事务写入章节与分块；分块 MUST 带 `sectionIndex`、`headingPath`、`charStart`、`charEnd`。表格与代码块 MUST 作为原子块，MUST NOT 被分块边界切断。重建 MUST 生成新版本并保留旧版本章节与分块。

#### Scenario: Markdown 章节解析

- **WHEN** 一份含 H1–H6 标题的 Markdown 正文入库
- **THEN** 每个分块都带有非空 `headingPath`，且不存在只含标题、没有正文的纯标题分块

#### Scenario: 长表格不被切断

- **WHEN** 一张表格超过单块 token 上限
- **THEN** 分块在表格行边界切分，每个分块重复表头，单元格内容不被截断或丢失

#### Scenario: 写入路径一致

- **WHEN** 正文通过上传、创建、内容更新、重建、回滚或重新切片任一入口写入
- **THEN** 章节与分块在同一事务内完成，任一步失败时两者都不落库

#### Scenario: 重建保留旧版本

- **WHEN** 重建完成新版本的章节与分块写入
- **THEN** 旧版本的章节与分块仍可读取，直到保留期结束

### Requirement: 章节清单必须可查询

管理端 SHALL 按 `activeVersion` 返回有序章节清单（`sectionIndex`、`headingPath`、`title`、`tokenCount`），默认排除 `deletedAt` 非空文档；MUST NOT 返回其他版本或未激活的 staging 版本。

#### Scenario: 查询章节清单

- **WHEN** 管理员查询一份已激活文档的章节清单
- **THEN** 清单按 `sectionIndex` 连续升序返回，字段完整

#### Scenario: 多版本只返回激活版本

- **WHEN** 文档同时存在 staging 版本与旧 activeVersion
- **THEN** 章节清单只包含 `activeVersion` 的章节

#### Scenario: 已删文档

- **WHEN** 文档已软删，且请求未显式要求包含已删文档
- **THEN** 请求返回未找到，不返回章节清单

### Requirement: 元数据编辑不得产生新内容版本

系统 SHALL 将名称、关键词、分类等元数据编辑与正文版本分离；只改元数据 MUST NOT 递增正文版本、重建分块或改变语料指纹。

#### Scenario: 编辑关键词

- **WHEN** 运营只修改文档关键词
- **THEN** 正文版本与语料指纹均保持不变

#### Scenario: 编辑名称

- **WHEN** 运营只修改文档名称
- **THEN** 不触发重新切片或重新嵌入

### Requirement: 删除必须写删除标记并保留关联数据

系统 SHALL 以写入 `deletedAt` 的方式删除知识文档，MUST NOT 物理删除文档、分块、生成候选、运行记录或黄金数据；同一文档重复删除 MUST 幂等。

#### Scenario: 删除文档

- **WHEN** 管理员删除一份未删除的知识文档
- **THEN** 该文档写入 `deletedAt`，其分块、候选、运行与黄金数据数量保持不变

#### Scenario: 重复删除

- **WHEN** 管理员再次删除一份已软删的文档
- **THEN** 请求成功返回，`deletedAt` 不被改写，关联数据仍保留

### Requirement: 默认读取必须排除已删除文档

系统 SHALL 让文档列表、详情、质量统计、域列表与全量重建默认排除 `deletedAt` 非空的文档；列表 MUST 支持 `status=active|deleted|all` 且默认 `active`；`isActive` MUST 继续只表示启停。

#### Scenario: 默认列表

- **WHEN** 管理员不传状态筛选请求文档列表
- **THEN** 响应不包含任何已软删文档

#### Scenario: 查看回收站

- **WHEN** 管理员以 `status=deleted` 请求列表
- **THEN** 响应只包含已软删文档，并带有删除时间

#### Scenario: 禁用但未删除

- **WHEN** 一份文档 `isActive=false` 且 `deletedAt` 为空
- **THEN** 它仍出现在默认列表中，只是显示为已禁用

#### Scenario: 读取已删详情

- **WHEN** 管理员按标识读取一份已软删文档且未显式要求包含已删
- **THEN** 请求返回未找到

### Requirement: 恢复必须清除删除标记并按已激活版本重建索引

系统 SHALL 在恢复时清除 `deletedAt`、清空失败字段并把处理状态置为 `chunked`，以最后已激活版本（无激活版本时用最新版本）重建索引；入队失败 MUST 持久化失败并返回可重试状态，MUST NOT 返回 500。

#### Scenario: 有激活版本时恢复

- **WHEN** 一份已软删文档存在已激活版本，管理员执行恢复
- **THEN** 文档恢复可见，重建索引的目标版本为该已激活版本，状态在重建完成前保持 `chunked`

#### Scenario: 无激活版本时恢复

- **WHEN** 一份已软删文档从未成功激活任何版本，管理员执行恢复
- **THEN** 系统以最新版本重建索引

#### Scenario: 恢复时入队失败

- **WHEN** 恢复流程清除删除标记后写入队列失败
- **THEN** 文档保持已恢复并显示可重试的失败状态，接口不返回 500

### Requirement: 已删除文档必须在保留期后清理且与恢复互斥

删除超过 30 天的文档 MUST 被物理清理；清理 MUST 幂等、分批执行，并 MUST 通过条件删除避免删除已恢复文档；Meili 不可用时 MUST 跳过该文档并保留待下次重试。

#### Scenario: 清理与恢复并发

- **WHEN** 清理任务与恢复操作同时命中同一份文档
- **THEN** 只有仍保持软删状态的文档被清理，恢复成功的文档及其关联数据保留

#### Scenario: 清理任务重跑

- **WHEN** 同一批超期文档被清理任务执行两次
- **THEN** 第二次不产生重复删除或错误，结果与执行一次一致

#### Scenario: Meili 不可用

- **WHEN** 清理时 Meili 不可用
- **THEN** 该文档本轮不被物理删除，留待下次清理重试

### Requirement: 上传与创建必须正确处理已删除业务键

上传命中同 `docId+locale` 的软删文档 MUST 复活该文档并清空失败字段；手工创建撞同业务键 MUST 返回 409 并提示恢复或上传覆盖，MUST NOT 返回 500。

#### Scenario: 上传复活软删文档

- **WHEN** 管理员上传的 `docId+locale` 与一份已软删文档相同
- **THEN** 该文档被更新为新正文并清除 `deletedAt`，不新建重复文档

#### Scenario: 手工创建撞已删业务键

- **WHEN** 管理员手工创建文档，其 `docId+locale` 与一份已软删文档相同
- **THEN** 请求返回 409，响应说明可恢复该文档或改用上传覆盖

### Requirement: 处理失败必须持久化且完成状态不得提前写入

系统 MUST 为入队、向量化、激活失败记录失败阶段、原因、时间与次数；MUST NOT 在向量化完成前写 `embedded`，MUST NOT 在激活成功前写 `indexed`；已删除文档的异步任务 MUST no-op。入队依赖不可用时 MUST 在有限时间内返回可解释错误并记录失败，MUST NOT 挂起到请求超时，MUST NOT 返回 200 表示已入队。

#### Scenario: 激活失败

- **WHEN** 向量化完成但版本激活失败
- **THEN** 文档状态保持 `embedded`，并记录激活阶段的失败原因、时间与次数

#### Scenario: 最后一次重试失败

- **WHEN** 队列任务在最后一次尝试中失败
- **THEN** 失败信息被持久化到文档，供管理端展示与重试

#### Scenario: 已删文档的任务

- **WHEN** 异步任务开始处理一份已软删文档
- **THEN** 任务直接结束，不写状态、不调用激活

#### Scenario: 处理成功

- **WHEN** 向量化与激活均成功
- **THEN** 文档状态为 `indexed`，失败字段与失败次数被清空

#### Scenario: 入队依赖不可用

- **WHEN** Redis 或队列服务不可用，上传或重建尝试入队
- **THEN** 请求 MUST 在有限时间内返回非 200 错误，文档 MUST 记录失败阶段与原因，MUST NOT 挂起

### Requirement: 删除与恢复必须受角色保护并写操作日志

删除与恢复 MUST 仅对 ADMIN 与 SUPER_ADMIN 开放，VIEWER MUST 返回 403；两者 MUST 写操作日志，记录操作人、动作与目标文档。

#### Scenario: 无权限调用

- **WHEN** VIEWER 调用删除或恢复接口
- **THEN** 请求返回 403，文档状态不变

#### Scenario: 管理员操作留痕

- **WHEN** 管理员执行删除或恢复
- **THEN** 操作日志新增一条记录，包含操作人、动作与目标文档

### Requirement: 文档创建必须自动进入处理流水线

新建文档 SHALL 在创建成功后自动进入切片、向量化与索引流程，MUST NOT 要求运营再手动触发一次重建才可用。创建响应 MUST 反映文档处于处理中而非已完成。

#### Scenario: 新建文档

- **WHEN** 运营创建一份新文档
- **THEN** 系统自动排队处理，文档状态从「处理中」走到 `indexed`，无需手动重建

#### Scenario: 创建后查询

- **WHEN** 创建成功后立即查看文档
- **THEN** 页面 MUST 显示处理中状态，MUST NOT 显示「已完成」或 0 分块作为终态

### Requirement: 重建必须返回排队结果且状态如实回落

重建 SHALL 返回本次重建是否成功入队及分块数量；未入队时 MUST 返回失败原因，MUST NOT 返回成功提示。重建 SHALL 以 CAS 创建版本 +1 的 staging 版本，旧 `activeVersion` 在激活前继续服务；并发重建 MUST 只有一个成功。重建开始后文档状态 MUST 回落为处理中，完成前 MUST NOT 显示 `indexed`。

#### Scenario: 重建成功

- **WHEN** 运营点击重建且入队成功
- **THEN** 响应包含分块数与排队状态，页面提示可读的成功结果，MUST NOT 出现 `undefined`

#### Scenario: 重建失败

- **WHEN** 重建入队失败
- **THEN** 响应返回失败原因，页面显示失败并可重试

#### Scenario: 并发重建

- **WHEN** 两次重建请求同时提交
- **THEN** 只有一个进入排队，另一个返回冲突且不产生第二份 staging 版本

#### Scenario: 激活前继续服务

- **WHEN** staging 版本尚未完成向量化与激活
- **THEN** 检索与文档详情继续使用旧 `activeVersion`

#### Scenario: 向量化未完成不激活

- **WHEN** 新版本的向量化尚未完成
- **THEN** 新版本 MUST NOT 被激活，文档状态 MUST NOT 显示 `indexed`

### Requirement: 文档列表必须报告真实总量

知识文档列表 SHALL 返回服务端总量并按页取数；页面 MUST 显示真实总量与分页控件，MUST NOT 把当前页条数当作总量。

#### Scenario: 文档超过一页

- **WHEN** 文档总数超过单页上限
- **THEN** 页面 MUST 显示真实总量并允许翻页，MUST NOT 静默截断

### Requirement: 知识写入口必须与角色一致

知识库的上传、新建、编辑、重建、删除与恢复入口 SHALL 按当前角色渲染；无权限角色 MUST NOT 看到可点击的写入口，MUST NOT 出现点击后必然 403 的按钮。

#### Scenario: VIEWER 查看知识库

- **WHEN** VIEWER 打开知识库列表
- **THEN** 上传、新建、编辑、重建、删除入口 MUST NOT 渲染，或渲染为禁用并说明无权限

#### Scenario: 管理员查看知识库

- **WHEN** ADMIN 打开知识库列表
- **THEN** 写入口可见，操作结果有成功或失败反馈

### Requirement: 知识正文版本必须可快照恢复

系统 SHALL 在每次正文写入（上传、创建、正文更新、回滚）时于同一事务保存一条不可变正文快照，包含正文、哈希、标题、域、语言、关键词、内容类型、优先级、来源、恢复来源、操作者与时间；快照 MUST NOT 因分块保留期清理而删除。回滚 SHALL 创建新版本并恢复目标快照正文，重新切分与向量化后再切换对外版本；MUST NOT 直接指回旧分块。

#### Scenario: 回滚恢复旧正文

- **WHEN** 文档 v1 正文为 A，v2 被改为 B，运营回滚到 v1
- **THEN** 系统创建 v3，正文为 A，分块按 A 重建并完成向量化后 activeVersion 为 3
- **AND** v1、v2 快照仍可查询

#### Scenario: 版本不匹配时拒绝回滚

- **WHEN** 请求携带的 expectedVersion 与当前 version 不一致
- **THEN** 返回 409，正文、分块与 activeVersion 均不变化

### Requirement: 候选决策必须可撤销

系统 SHALL 允许在撤销窗口内撤销已批准的候选：KEYWORD 在 30 天内；INTENT_EXAMPLE 删除来源为该候选的例句并生成新的 few-shot 快照；GOLDEN_QUERY 置为禁用并保留溯源。已拒绝的候选 SHALL 可直接回到待审状态。每次撤销 MUST 写审计。

#### Scenario: 撤销误批准的意图例句

- **WHEN** 运营撤销一条已批准且来源为 KB 候选的意图例句
- **THEN** 该候选来源的例句被移除，few-shot 生成新版本，候选回到待审
- **AND** 审计记录撤销前的候选状态与操作者

#### Scenario: 超出窗口拒绝撤销

- **WHEN** 运营尝试撤销超过 30 天的关键词候选
- **THEN** 返回 409 或 400，候选与关键词保持不变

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

### Requirement: 政策类知识文档必须声明治理元数据
所有内置知识文档（政策、FAQ、操作指南、参考与排障）SHALL 在 YAML frontmatter 中声明 `owner`（非空负责人标识）、`effectiveDate`（YYYY-MM-DD）与 `truthType`（`policy` 或 `faq`）。解析器 MUST 保留并忽略未识别的扩展字段，MUST NOT 因新增字段导致正文解析失败。治理检查 MUST 覆盖知识目录下全部 `.md` 文档；任一缺失或非法元数据 MUST 报告违规。

#### Scenario: 政策文档带治理元数据
- **WHEN** 读取政策或 FAQ 类知识文档
- **THEN** frontmatter 含非空 `owner`、合法日期 `effectiveDate` 与 `truthType` 值（`policy` 或 `faq`）

#### Scenario: 全部内置文档覆盖治理元数据
- **WHEN** 治理检查扫描知识目录下全部 `.md` 文档
- **THEN** 每篇文档都声明非空 `owner`、合法 `effectiveDate` 与合法 `truthType`，无遗漏

#### Scenario: 缺失或非法元数据被拦截
- **WHEN** 任意内置文档缺少 `owner`/`effectiveDate`/`truthType`，或日期格式非法、`truthType` 不在允许值内
- **THEN** 治理检查报告该文档的违规项，测试或检查命令失败

### Requirement: 优惠叠加口径必须由唯一 canonical 文档定义
优惠叠加政策 SHALL 只在 `coupon-rules` 的 Stacking Rules 章节完整定义。`promotion-rules` 及其他文档 MUST 链接引用该章节，MUST NOT 维护第二套叠加矩阵或使用与执行策略冲突的「多数 / 默认 / 永不」措辞。canonical 中的规则文本 MUST 与可执行策略摘要逐条一致，一致性测试 MUST 从策略模块生成期望而不是写死旧文案。

#### Scenario: canonical 与可执行策略一致
- **WHEN** 运行知识库一致性测试
- **THEN** `coupon-rules` 包含策略模块输出的每条规则；`promotion-rules` 包含指向 canonical 章节的链接且不含重复叠加矩阵

#### Scenario: 冲突旧文案被拦截
- **WHEN** 文档中出现「Most coupons」「Usually not」「Flash Sale + Coupon ❌ Never」或「unless explicitly stated」等旧口径
- **THEN** 一致性测试失败并指出冲突文档

### Requirement: 知识文档不得承诺代码未实现的行为
政策与 FAQ 文档 SHALL 只陈述已由代码、配置或只读接口支持的行为；MUST NOT 承诺不存在的券类型、商品排除、退券/返券、激活步骤、地区限制、固定到账时效或价格保护。具体资格、余额、库存与最终金额 MUST 引导用户查看结算页、结算预览或实时账户信息。

#### Scenario: 禁止未实现承诺
- **WHEN** 检查 `coupon-rules`、`coupon-faq`、`promotion-rules` 与 `product-faq`
- **THEN** 不包含未实现承诺或旧冲突表述，且涉及实时资格与金额的说明指向结算页或结算预览

### Requirement: 知识库治理漂移检查必须可执行并拦截违规
系统 SHALL 提供确定性的知识库治理漂移检查（可在单元测试与 CI 中运行），扫描知识目录下全部内置 `.md` 文档并报告违规。检查 MUST 至少覆盖：治理元数据缺失或非法、`docId + locale` 业务键重复、新增写死货币金额或百分比费率、回流未接地旧口径（如 `KYC Level`、`24/7`）、在 canonical 文档之外重复关键规则矩阵。已知未清理的历史文档 MUST 只能通过显式豁免登记（文件路径 + 规则 + 原因）跳过对应规则，MUST NOT 通过通配范围或隐式忽略绕过；未登记的新文件 MUST 默认受检且违规 MUST 导致检查失败。

#### Scenario: 元数据缺失的示例文档失败
- **WHEN** 治理检查收到一篇缺少 `owner`/`effectiveDate`/`truthType` 的示例文档
- **THEN** 检查返回元数据违规并使校验失败

#### Scenario: 写死动态数值被拦截
- **WHEN** 未被显式豁免的文档出现货币金额或百分比费率
- **THEN** 治理检查报告硬编码动态值违规

#### Scenario: 旧未接地口径回流被拦截
- **WHEN** 未被显式豁免的文档重新出现 `KYC Level` 或 `24/7` 等旧未接地表述
- **THEN** 治理检查报告旧口径违规

#### Scenario: 重复 canonical 规则被拦截
- **WHEN** 非 canonical 文档重复维护优惠叠加矩阵或平台处罚阶梯等 canonical 规则
- **THEN** 治理检查报告主题重复违规

#### Scenario: 历史豁免必须显式且可审计
- **WHEN** 某历史文档因尚未清理而豁免某项检查
- **THEN** 豁免登记包含文件路径、规则名与非空原因；登记项必须指向真实存在的内置文档，且未登记与已登记文档的其他违规仍会被拦截

### Requirement: 知识文档必须生成结构化事实集

知识文档每个激活版本 SHALL 生成结构化事实集，事实包含标识、适用条件/范围、结论或数值；事实集 MUST 随文档版本不可变，版本回滚 MUST 切换到对应版本的事实集。抽取失败 MUST NOT 激活不完整的事实集；同一版本重复或并发入库 MUST 幂等，不产生重复事实集。

#### Scenario: 文档版本生成事实集

- **WHEN** 知识文档版本完成解析并激活
- **THEN** 该版本存在结构化事实集，其中每条事实包含适用条件/范围与结论或数值

#### Scenario: 事实抽取失败

- **WHEN** 某文档版本的事实抽取失败或只产出部分事实
- **THEN** 该版本 MUST NOT 以不完整事实集对外生效，且失败原因可观察

#### Scenario: 版本回滚切换事实集

- **WHEN** 文档激活版本回滚到旧版本
- **THEN** 运行时读取到的事实集与新激活版本一致，旧版本事实集保持不变

#### Scenario: 并发或重复入库

- **WHEN** 同一文档版本被并发或重复处理
- **THEN** 只存在一份事实集，MUST NOT 产生重复事实或重复记录

### Requirement: 结构化事实必须可追溯且标识稳定

每条结构化事实 SHALL 追溯到来源 chunk 与文档版本，事实标识在同一文档版本内 MUST 稳定且唯一；重新生成同一版本事实集 MUST 得到相同标识映射，MUST NOT 因执行顺序或实例不同而变化。事实标识一旦发布 MUST NOT 被其他内容复用。

#### Scenario: 事实追溯到来源 chunk

- **WHEN** 查看任一结构化事实
- **THEN** 可定位到其来源文档版本与 chunk 标识

#### Scenario: 重复生成标识稳定

- **WHEN** 同一文档版本在相同内容上重复生成事实集
- **THEN** 每条事实的标识保持一致，MUST NOT 漂移或重复

#### Scenario: 版本间不复用标识

- **WHEN** 文档发布新版本并生成新的结构化事实
- **THEN** 新事实标识 MUST NOT 与旧版本中不同内容的事实标识冲突或复用
