# Design

## Context

当前实现（见 `proposal.md` 的 Why）：

- `RagChunkService.chunkText` 使用 `MarkdownTextSplitter(500, overlap 50)`，分隔符不包含 `\n# `，H1 不参与切分；`mergeChunkFragments` 只做标题/短块合并与表格续接。
- 分块只写 `document_chunks`（`documentId`、`chunkIndex`、`content`、`embedding`、`tokenCount`、`documentVersion`），没有 heading/section 字段。
- 6 处 `documentChunk.createMany`：`rag.service.ts:179/779/891/1150`、`rag-sync.service.ts:547`、`rag-document-version.service.ts:170`，各自拼字段。
- `reindex` 先删 Meili 与 PG 的 `doc.version`，再按同一版本重建；`processStepChunk` 用 `deleteMany({ documentId })` 删除全部版本。
- 激活由 `KbVersionService` 完成：先翻 Meili `isActiveVersion`，再 CAS `activeVersion`；保留期清理只删 `document_chunks`。
- Prisma 6.18，PostgreSQL；`embedding` 是 `Unsupported("vector(1024)")`，Prisma 不能直接写向量，但本章节不复制向量。

## Goals / Non-Goals

**Goals:**

- 每篇文档按 Markdown 标题解析出 section，chunk 携带 `sectionId`、`sectionIndex`、`headingPath`、`charStart/charEnd`。
- 6 处写入统一，section 与 chunk 同事务；写失败不留下半份结构。
- 重建改为 build-first（staging 版本），旧 `activeVersion` 在激活前继续服务；并发重建只有一个成功。
- 版本保留期清理与回滚同时覆盖 section 与 chunk。
- 管理端可查询 active 版本的章节清单，chunk 列表能展示 heading path。

**Non-Goals:**

- 不改检索层数、RRF、rerank、broad/specific 路由（后续 change）。
- 不生成 section 摘要与摘要向量（列预留，后续 change 填充）。
- 不做文件格式校验、parse 失败落库、DOCX/HTML（后续 change）。
- 不改生产部署与 env。

## Decisions

### 1. 新增 `document_sections`，chunk 冗余 section 字段

**选择**：新建 `document_sections` 作为章节真源；`document_chunks` 冗余 `sectionId/sectionIndex/headingPath/charStart/charEnd/contentHash`。

**理由**：

- 后续 broad 检索需要「按文档列 section manifest」，查 section 表是一行 SQL；从 chunk 聚合要 `GROUP BY` 并猜边界。
- 摘要与摘要向量按 section 存一份，不随 chunk 重复。
- chunk 冗余字段让 specific 检索不需要 join，返回结果直接带 heading path。

**备选**：

- 只给 `document_chunks` 加字段：省一张表，但无法表达空 section、section 级摘要与稳定身份。
- 在 `knowledge_documents` 存 `toc JSON`：无版本化、无外键，无法参与 7 天保留与清理。

### 2. section 单元 = H2（H3 归属 H2），短小节不强行合并

**选择**：按 ATX 标题（H1–H6）解析；以 H2 作为 section 单元，H3 及更深标题并入所属 H2 的 `headingPath`。H2 前的内容归入一个 H1 intro section；无任何标题时整篇作为 1 个 section，`headingPath = 文档 title`。短 section（80–300 token）保留独立，只有纯标题/空 section 才并入下一节。

**理由**：实测语料 H1 27 / H2 171 / H3 148；`Platform Rules` 的 `How to Appeal`、`Reporting Violations` 等小节本身只有几百字，强行合并会让这些必须独立可选的方面重新被稀释。

**备选**：按固定 token 切 section（会跨标题）；只按 H1（Platform Rules 只有一个 H1，等于整篇一个 section，broad 无法选 aspect）。

### 3. 章节解析与切分算法

**选择**：

1. 逐行扫描，维护 fenced code 状态；代码围栏内的 `#` 不当标题。
2. 识别 `^#{1,6}\s+` 标题行，生成 section；表格（连续 `|...|` 行）、代码块、列表作为原子 block，不跨 block 切。
3. `section.content` 保存不含标题行的正文；`title`、`headingPath`、`headingLevel` 单独存。
4. section 目标 300–800 token；超过 1000 token 时在段落或表格行边界二次切分，section 内 10% overlap，section 之间 0 overlap。
5. 表格超过单块上限时按行切分，每块重复表头；代码块超过上限时按空行切分，不拆语义行。
6. 每个 chunk 的 `content` 以 `headingPath` 一行开头，再接正文片段，保证单块可读；`charStart/charEnd` 相对 `section.content`。
7. `sectionKey = normalize(headingPath)`；同一 headingPath 重复出现时追加 `#2`、`#3`，保证跨版本稳定。
8. token 估算复用现有 `estimateTokens`（ASCII/4 + 非 ASCII/2）。

**理由**：block 解析避免把代码里的 `#` 当标题、把表格从中间切断；section 内 overlap 只为长节续接，节间不重叠避免同文档重复内容。

**备选**：继续用 `MarkdownTextSplitter` 后处理 heading：无法稳定得到 section 边界与 char offsets，且 H1 不参与切分的问题仍在。

### 4. 统一持久化入口

**选择**：新增 `DocumentPersistenceService.persistVersion(tx, document, chunks, documentVersion)`：

- 入参是 `RagChunkService` 产出的结构化 chunk（含 section 元数据）。
- 在传入的 Prisma 事务内先 `documentSection.createManyAndReturn` 拿 section id，再 `documentChunk.createMany` 填 `sectionId`。
- 返回 `{ sectionCount, chunkCount }`；调用方负责快照、状态与入队。
- 6 处调用点改为：先算 chunk（纯函数），再在同一事务内调用 helper。原本不在事务内的三处（`rag-sync`、`rag.service:179`、`rag.service:779`）包一层 `$transaction`。

**理由**：字段映射只写一次；新增 section 字段不会漏改某个入口；失败时 section 与 chunk 一起回滚。

**备选**：保留 6 处手写 `createMany`，各自补字段——容易漂移，测试也只能逐点覆盖。

### 5. staging 版本与 build-first 重建

**选择**：新增 `ensureStagingVersion(documentId)`：

- 若 `version > activeVersion`，复用该 staging 版本（先删该版本的旧 section/chunk）。
- 否则以 CAS `updateMany({ where: { id, version }, data: { version: version + 1, processStatus: 'chunked' } })` 创建新 staging 版本；`count !== 1` 返回 409。
- `reindex` 与 `processStepChunk` 都走它；写入新 version 的 section/chunk；不删除任何 `<= activeVersion` 的版本。
- 入队仍使用 `targetVersion = 新 version`；`KbVersionService.activate` 的门（目标版本 chunk 全部有向量）保持不变，激活前旧 `activeVersion` 继续服务。
- `reindexAll` 串行调用 `reindex`，行为不变。

**理由**：现有激活门与 Meili `isActiveVersion` 机制已经支持「新版本暂存、旧版本服务」，只需把重建从「同版本先删后建」改成「新版本先建后切」。

**备选**：同版本先建后切——需要同版本双写/去重，且回滚只能靠备份；不采用。

### 6. 保留期与回滚成对处理

**选择**：

- `purgeStaleVersions` 在同一轮里删除 `document_sections` 与 `document_chunks`（均 `documentVersion < activeVersion`），再删 Meili 旧 chunk 版本；任何一侧失败只记日志，下一轮重试。
- `rollback` 仍写新版本（现有 CAS + 快照），但切片与持久化改为走 `persistVersion`，section 与 chunk 一起生成。
- `getChunksDiff` 继续只比对 chunk；section diff 后续再加，不阻塞。

**理由**：section 与 chunk 是同一版本的两层投影，只清一层会在回滚或重建后出现空章节。

### 7. embedding 输入与 Meili 字段

**选择**：

- chunk embedding 输入改为 `${headingPath}\n${content}`，不含文档 title，避免改标题导致全库重嵌。
- Meili `document_chunks` 增加 `sectionId`、`sectionIndex`、`headingPath`；`searchableAttributes` 改为 `['title', 'keywords', 'headingPath', 'content']`；`filterableAttributes` 增加 `sectionId`、`sectionIndex`。
- 本章节不建 `document_sections` Meili 索引（broad 检索在后续 change 引入）。

**理由**：标题与章节路径进入 BM25 与 embedding，能提高章节级命中；不引入尚未使用的 section 索引，避免空转。

### 8. 管理端读取

**选择**：

- `GET /admin/rag/:id/chunks` 默认返回 `activeVersion > 0 ? activeVersion : version` 的分块，响应带 `documentVersion`、`sectionIndex`、`headingPath`、`charStart`、`charEnd`；新增可选 `version` 查询参数用于诊断。
- 新增 `GET /admin/rag/:id/sections`：只返回 `activeVersion` 的 section manifest（`sectionIndex`、`headingPath`、`title`、`tokenCount`），`activeVersion = 0` 时返回空清单与原因；软删文档返回未找到。
- admin-next 详情页增加「章节」视图；chunk 列表展示 heading path。

**理由**：处理中（`activeVersion = 0`）仍能看到最新版本分块，符合现有处理流水线页面；章节清单严格绑定对外版本，避免把 staging 内容当成已发布。

### 9. 向后兼容

**选择**：新表与新列全部 nullable/带默认；历史 chunk 的 `sectionId` 为 null，检索层不依赖这些字段，仍可正常服务。重建后新版本全部带章节字段；旧版本在保留期结束后由 purge 清理。保留 `ingest.sectionIndex.enabled` 配置键（默认 true）：关闭时 `persistVersion` 只写 chunk（`sectionId` 为空），用于紧急回退。

**理由**：迁移可以先行，重建可分批；不阻塞线上读取。

## Risks / Trade-offs

- **chunker 回归** → 单测覆盖 H1/H2/H3、代码块含 `#`、表格、CRLF、重复标题、空 section；保留 `ingest.sectionIndex.enabled` 开关。
- **section 过多或过碎** → H2 单元 + 短节保留；验收检查 section 数在 160–200，异常时先看 parser 是否把代码块里的 `#` 当标题。
- **重建版本 +1 让管理端版本号跳变** → 响应与页面明确展示 `documentVersion`；旧版本保留 7 天，可回滚。
- **staging 版本残留**（文档被弃用、不再激活）→ `processStepChunk`/`reindex` 优先复用 `version > activeVersion` 的 staging 版本，不重复递增；purge 只清 `< activeVersion`，残留 staging 由后续单独任务处理（本 change 不改语义）。
- **Meili settings 变更触发一次重建索引** → 260 chunk，秒级；启动时 `ensureIndex` 自动重写。
- **PDF 无 Markdown 标题** → 整篇作为 1 个 section，`headingPath` 使用文档 title；后续多格式解析再增强。
- **迁移不可逆风险** → 新列 nullable、新表独立；回滚代码即可，必要时 drop 新表与新列。

## Migration Plan

1. 本地 `make migrate-local`（或 `yarn workspace @lucky/api prisma migrate dev`）应用迁移：建 `document_sections`、加 chunk/document 字段与索引。
2. 启动后端，`ensureIndex` 重写 Meili `document_chunks` settings（触发索引重建）。
3. 管理端执行 `reindex-all`：逐篇创建 staging 版本、写 section/chunk、入队向量化、完成后激活。
4. 校验：active chunk 的 `section_id` 非空、`heading_path` 非空、无纯标题块；section 数与 platform-rules manifest 符合验收；Meili 与 PG active 版本数量一致。
5. 回滚：代码层可关闭 `ingest.sectionIndex.enabled` 只写 chunk；数据层旧版本仍在 7 天保留期内；schema 新列 nullable，不影响旧代码读取。

## Open Questions

无。
