# 知识库缺陷待办（来自 2026-12-10 人标校准）

> 来源：30 条人标样本（`reports/2026-12-10/report.md`），其中 5 条不准确。
> 判定：AI 无编造，5 条根因全部在知识库侧。
> 状态：更新于 2026-12-10 —— 第 1、2 项已在本地落地（见各项「进展」）。

## 1. VIP 文档入库截断 ✅ 本地已修复

- **证据**：`knowledge_documents` 中 `vip-benefits` 的 `raw_content` 2444 字，但 `content` 只剩 377 字，断在 Silver 行中间；v4 只有 1 个 chunk（376 字）。
- **影响**：问「VIP 有什么权益」答不出，AI 如实说文档不完整（rz47，unsolved）。
- **修法**：排查入库截断路径，重新入库；确认全文入库。
- **验证**：
  ```sql
  select length(content), length(raw_content) from knowledge_documents
  where doc_id='vip-benefits' and is_active;
  ```
  两者应接近；重问该题，答案应覆盖等级表 + 权益表。
- **进展（本地，2026-12-10）**：
  - 根因不是入库管线，而是**管理端内容更新写入了截断文本**：v4 由同一次 `update` 写入，`content` 是「开头 150 字 + `...` + 结尾段」的折叠预览形态（如 `| **Silver** | 5+ ord...## Notes`），与 `raw_content` 前段逐字相同。
  - 同一秒（相隔 9 秒）还有 **Contact Support** 文档被同样截断（239 / 2224），已一并核对，全库只此两篇命中「中间省略号截断」特征。
  - 修复：从 `raw_content` 去掉 frontmatter 取全文，写新版本 v5（`source=rollback`、`restored_from_version=3`），从 v3 复制 8 / 7 个带 embedding 的切块，`active_version=5`，`content_hash=sha256(content)` 已校验一致。
  - 结果：VIP 2228 字 / 8 块 / 8 向量；Contact Support 2032 字 / 7 块 / 7 向量；备份在 `/tmp/claude-501/repair/`。
  - **遗留**：v5 切块沿用旧切块器文本（VIP chunk 1 是 16 字纯标题、chunk 2/3 断表），需一次全库 reindex 用新切块器重建（见第 2 项）。
  - **待查**：管理端为何把折叠预览当内容提交（见第 5 项）。

## 2. 切块碎片化（标题块 / 表格跨块）✅ 代码已修复，待全库 reindex

- **证据**：
  - `report-seller` chunk 0/1/2 只有标题（28/23/21 字）
  - `shipping-policy` chunk 1 只有 `## Shipping Timeline`（20 字）
  - `platform-rules` 处罚表断在 chunk 6/7 之间，`Multiple accounts`、`Identity theft` 两行单独成 112 字尾块
- **影响**：短块挤占检索位；判官拿不到尾块，把真内容判成编造（rz25 误判的直接原因）。
- **修法**：标题合并进后续内容块；<50 字的块不单独参与检索；表格按行边界保持在同块。
- **验证**：重建索引后统计短块数量（应显著下降）；重问 rz25，判官不再报两行编造。
- **进展（本地，2026-12-10）**：
  - `rag-chunk.service.ts` 增加 `mergeChunkFragments` 后处理，`chunkText` 在截断上限之前调用：
    纯标题块 / <50 字碎片并入下一块（末块并回上一块）；表格续接用单换行拼接，上限 `MAX_TABLE_MERGE_CHARS=2000`。
  - 新增 `rag-chunk.service.spec.ts` 11 个用例（含 40 行表格真实输入：修复前 9 块含 1 个纯标题块 + 表切成 6 段，修复后 3 块）。
  - 已跑：spec 11/11、`src/admin/rag` 全量 137/137、`tsc --noEmit` 通过。
  - **遗留**：新切块器只对**新入库/重建的文档**生效；全库现有切块需一次 reindex（管理端 `reindex-all`）后短块才会消失。**该步骤需要管理端登录态，本地未执行。**
  - **已知取舍**：超过 2000 字的表格仍会在上限处断行（后续可选：续接时重复表头）。

## 3. 检索漏召回

- **证据**：
  - rz01「订单多久到」：top-3 只召回到运费表 + Product FAQ 预售/补货，配送时间表没进
  - rz32「假卖家去哪举报」：top-3 只召回到 29 字标题块，How to Report 正文没进
- **影响**：2 条 unsolved，用户拿不到答案。
- **修法**：调 top-k / 混合检索；表格型内容单独处理；与第 2 项联动。
- **验证**：用同两句原问重跑，sources 里应出现时间表块 / How to Report 块。
- **进展（2026-12-10）**：全库 reindex 已完成（30/30），标题块与断表的诱因已消除（第 2 项），但这两句是否召回成功尚未重跑验证——需要 harness（`E2E_ADMIN_TOKEN`）或真实 App 对话。


## 4. 缺失文档：账号锁定解锁流程

- **证据**：`account-troubleshooting` 的 "Account locked" 只有 3 行原因表，两条终点是「联系客服 / 查邮件」，无解锁/申诉步骤。
- **影响**：r31、multi:r102 判 partial——忠实但用户拿不到可执行方案。
- **修法（二选一）**：
  - 补一节「账号锁定怎么解锁 / 申诉」（入口、所需材料、处理时长）
  - 或产品拍板「走客服就是标准流程」，接受现状
- **验证**：重问该题，答案应包含可执行步骤；若拍板现状，则同步把这两条改判 solved。

## 5. 管理端内容更新会写入截断预览（新发现，待复现）

- **证据**：VIP 与 Contact Support 的 v4 都是 `source=update`、同一次操作（14:33:20 / 14:33:29），`content` 都是「开头 + `...` + 结尾」的折叠形态，而 `raw_content` 完整。
- **影响**：管理员只要在编辑器里保存一次，文档正文就可能被替换成预览折叠文本，且质量检查仍显示 100 分（parse_checks 只看字符数/编码，看不出内容被换掉）。
- **修法**：定位内容编辑页保存时提交的字段（是否把折叠预览 DOM 的文本当 markdown 提交）；保存前比对「提交内容 vs 原内容」的相似度，异常时拒绝写入。
- **验证**：在管理端打开 VIP 文档、编辑并保存一个无关字段，确认 `content` 长度不下跌；用当日两条 v4 作为回归用例。

## 6. Meilisearch 与数据库的版本标记会漂移（2026-12-10 reindex 时发现）

- **证据**：全库 reindex 后，DB 活跃切块 260 条，Meili 索引却有 625 条、其中 545 条带 `isActiveVersion=true`；VIP 文档的 v4 截断块（376 字）在 DB 已删除，Meili 里仍标 active，与 v5 的 6 条新块并存。
- **根因**：`KbVersionService.switchTo` 的 `setChunkActiveFlags` 只按 **DB 里现存的 chunk** 构造标记；凡是「DB 行已删、Meili 行还在」的块（例如此次 SQL 修复删掉的 v4，或 Meili 不可用时失败的 delete），永远不会被翻成 false，也不会被删。`deleteChunkVersion` 同样按 DB 查 id，查不到就留孤儿。
- **影响**：BM25 层会返回过期的旧内容块，与 pgvector 结果不一致；同一文档的新旧版本可能同时被召回。
- **修法**：reindex / 版本切换后做一次对账——以「当前 active_version 的 chunk id 集合」为准，删除 Meili 中不在集合内的条目（`deleteChunkVersionsBelow` 只按版本号删，补不上孤儿）。
- **本次处置**：本地按该集合对账，删除 365 条孤儿，Meili 归为 260 条、全部 active，与 DB 一致。
- **验证**：对账后 `numberOfDocuments` = DB 活跃切块数；再跑一次 reindex 应保持相等（若不等说明清理路径仍漏）。

## 复验方式

修完后用现有 harness 重跑，再盲标一次：
- 这 5 题全部转为 solved；
- 判官误报（rz25 类）消失；
- kappa 重新计算。

