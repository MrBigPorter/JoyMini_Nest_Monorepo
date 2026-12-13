# Tasks

## 1. 数据结构与迁移

- [x] 1.1 在 `apps/api/prisma/schema.prisma` 新增 `DocumentSection` 模型（`documentId / documentVersion / sectionIndex / sectionKey / headingPath / headingLevel / title / content / contentHash / tokenCount / summary? / summaryHash? / summaryEmbedding?`），唯一键 `(documentId, documentVersion, sectionIndex)`，索引 `(documentId, documentVersion)` 与 `(documentId, sectionKey)`；验证：`yarn workspace @lucky/api tsc --noEmit --pretty` 通过。[Req: 章节结构必须随分块持久化]
- [x] 1.2 同上文件给 `DocumentChunk` 增加 nullable `sectionId / sectionIndex / headingPath / charStart / charEnd / contentHash`，给 `KnowledgeDocument` 增加 nullable `sourceFormat / mimeType / fileSize / pageCount / parser / sectionCount`；验证：`prisma validate` 通过、旧查询不受影响。[Req: 章节结构必须随分块持久化]
- [x] 1.3 生成并本地应用迁移（新表 + 新列全 nullable），验证：`make up-db` 后 `make migrate-local` 成功，`\d document_sections` 与 `\d document_chunks` 能看到新结构。[Req: 章节结构必须随分块持久化]

## 2. 章节解析

- [x] 2.1 新增 `apps/api/src/admin/rag/rag-section-parser.ts`：逐行扫描、维护 fenced code 状态、识别 `#{1,6}` 标题、把表格/代码块/列表标记为原子 block；验证：新增单测覆盖 H1/H2/H3 嵌套、代码块内 `#`、CRLF、重复 headingPath（`#2` 后缀）、无标题文档 fallback（`headingPath = 文档 title`）。[Req: 章节结构必须随分块持久化]
- [x] 2.2 解析结果包含 `sectionIndex / sectionKey / headingPath / headingLevel / title / content`，且 H3 及更深标题并入所属 H2 的 headingPath；验证：单测断言 platform-rules 样例的 headingPath 序列符合 H2 单元。[Req: 章节结构必须随分块持久化]

## 3. 章节切分

- [x] 3.1 改造 `rag-chunk.service.ts` 为 section 内切分：目标 300–800 token，超过 1000 token 在段落或表格行边界二次切分，section 内 10% overlap、section 之间 0 overlap；验证：单测断言 token 区间与节间无重叠。[Req: 章节结构必须随分块持久化]
- [x] 3.2 表格超过块上限时按行切分并重复表头，代码块按空行切分、不拆语义行；验证：单测断言长表格每块都以表头开头、代码行完整。[Req: 章节结构必须随分块持久化]
- [x] 3.3 chunk 输出补齐 `sectionId/sectionIndex/headingPath/charStart/charEnd/contentHash`，`charStart/charEnd` 相对 `section.content`，`content` 以 headingPath 开头；验证：单测断言偏移可回切原文且每个 chunk 都有非空 headingPath。[Req: 章节结构必须随分块持久化]

## 4. 统一持久化与 6 处写入

- [x] 4.1 新增 `document-persistence.service.ts` 的 `persistVersion(tx, document, chunks, documentVersion)`：同事务 `documentSection.createManyAndReturn` 后 `documentChunk.createMany` 回填 sectionId，返回 section/chunk 计数；验证：单测用事务 mock 断言 section 先于 chunk 写入、失败时整体回滚。[Req: 章节结构必须随分块持久化]
- [x] 4.2 切换 `rag.service.ts` 的创建/重建/processStepChunk/updateContent 四处写入到 `persistVersion`，原本无事务的三处包一层 `$transaction`；验证：grep 确认 `documentChunk.createMany` 只剩 helper 内一处，相关单测通过。[Req: 章节结构必须随分块持久化]
- [x] 4.3 切换 `rag-sync.service.ts` 上传与 `rag-document-version.service.ts` 回滚两处写入到 `persistVersion`；验证：上传与回滚单测断言新版本 section 与 chunk 同时存在。[Req: 章节结构必须随分块持久化]
- [x] 4.4 增加 AI 配置键 `ingest.sectionIndex.enabled`（默认 true）；关闭时 `persistVersion` 只写 chunk（sectionId 为空）；验证：配置为 false 时单测/接口写入不产生 section 行。[Req: 章节结构必须随分块持久化]

## 5. build-first 重建与 staging 版本

- [x] 5.1 新增 `ensureStagingVersion(documentId)`：已有 `version > activeVersion` 则复用并只清该 staging 版本的 section/chunk，否则 CAS `version → version+1`，冲突返回 409；验证：单测覆盖复用与 CAS 冲突两条路径。[Req: 重建必须返回排队结果且状态如实回落]
- [x] 5.2 `reindex` 改为写 staging 版本、不再删除 Meili/PG 当前版本；返回 `documentVersion` 为新 version；验证：单测断言旧 `activeVersion` 数据在重建后仍存在。[Req: 正文更新必须保留旧版本]
- [x] 5.3 `processStepChunk` 改为写 staging 版本，移除 `deleteMany({ where: { documentId } })`；验证：单测断言其他版本 chunk 数量不变。[Req: 正文更新必须保留旧版本]
- [x] 5.4 复核激活门保持不变：`KbVersionService.activate` 只在目标版本 chunk 全部有向量时切换，激活前检索继续使用旧 activeVersion；验证：现有 `kb-version` 单测全绿，新增「向量未完成不激活」断言。[Req: 重建必须返回排队结果且状态如实回落]

## 6. 保留期清理与回滚

- [x] 6.1 `purgeStaleVersions` 同时删除 `document_sections` 与 `document_chunks`（均 `documentVersion < activeVersion`），失败只记日志供下轮重试；验证：单测断言两侧行数同步归零、`activeVersion` 与 staging 不受影响。[Req: 正文更新必须保留旧版本]
- [x] 6.2 回滚路径确认走 `persistVersion` 生成新版本 section+chunk，保留期内旧版本可检索；验证：单测断言回滚后新旧版本 section/chunk 均可查询。[Req: 正文更新必须保留旧版本]

## 7. 向量输入与 Meili

- [x] 7.1 embedding 输入改为 `${headingPath}\n${content}`（不含文档 title）；验证：单测断言输入字符串与 embedding 服务调用参数。[Req: 章节结构必须随分块持久化]
- [x] 7.2 Meili `document_chunks` 增加 `sectionId / sectionIndex / headingPath`，searchable 顺序改为 `title → keywords → headingPath → content`，filterable 增加 `sectionId / sectionIndex`，`indexChunk` 写入新字段；验证：启动后 `GET /indexes/document_chunks/settings` 与索引文档包含新字段。[Req: 章节结构必须随分块持久化]

## 8. 管理端

- [x] 8.1 `GET /admin/rag/:id/chunks` 默认按 `activeVersion > 0 ? activeVersion : version` 过滤，响应增加 `documentVersion / sectionIndex / headingPath / charStart / charEnd`，支持可选 `version` 查询参数；验证：接口单测覆盖 active、处理中、指定版本三种情况。[Req: 章节清单必须可查询]
- [x] 8.2 新增 `GET /admin/rag/:id/sections`：只返回 activeVersion 的有序 manifest（sectionIndex、headingPath、title、tokenCount），`activeVersion = 0` 返回空清单与原因，软删文档返回未找到；验证：接口单测覆盖有 active、无 active、软删三种情况。[Req: 章节清单必须可查询]
- [x] 8.3 admin-next 增加类型与详情页「章节」视图、chunk 列表展示 heading path；验证：`yarn workspace @lucky/admin-next tsc --noEmit` 通过，本地页面能打开章节清单。[Req: 章节清单必须可查询]

## 9. 集成验证

- [x] 9.1 本地全量 `reindex-all` 后执行 SQL 校验：active chunk 的 `section_id` 与 `heading_path` 全部非空、纯标题 chunk 为 0、section 计数在 160–200、platform-rules manifest 含 Prohibited Items / Account Suspension / Grounds / Suspension Process / How to Appeal；验证：校验脚本输出全部为通过。[Req: 章节结构必须随分块持久化]
- [x] 9.2 重建与 processStepChunk 期间发起检索，确认仍返回旧 activeVersion 结果；验证：本地请求日志显示 `documentVersion` 未跳变、结果非空。[Req: 重建必须返回排队结果且状态如实回落]
- [x] 9.3 回滚一篇文档并查询 section 与 chunk，确认两侧均可见；随后模拟保留期结束执行 purge，确认两侧成对删除；验证：SQL 前后计数对比符合预期。[Req: 正文更新必须保留旧版本]
- [x] 9.4 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与相关单测，确认全绿；验证：命令退出码为 0。[Req: 章节结构必须随分块持久化]

## Workflow follow-up

- 实现与验证通过后，按项目要求归档本 change（`openspec archive`），并同步主 spec。
- 归档后把本次入库结构整理进编号的 `docs/AI-joymini/` 文档，并在 `docs/current-task.md` 增加索引行。
