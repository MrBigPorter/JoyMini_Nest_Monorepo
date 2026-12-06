# Design

## 1. 知识文档快照式回滚

### Schema

```prisma
model KnowledgeDocumentVersion {
  id          String   @id @default(cuid()) @db.VarChar(32)
  documentId  String   @map("document_id") @db.VarChar(32)
  version     Int
  content     String   @db.Text
  contentHash String   @map("content_hash") @db.VarChar(64)
  title       String   @db.VarChar(255)
  domain      String   @db.VarChar(50)
  locale      String   @db.VarChar(10)
  keywords    String[] @db.VarChar(100)
  contentType String   @map("content_type") @db.VarChar(30)
  priority    String   @db.VarChar(5)
  source      String   @db.VarChar(20) // upload / update / rollback
  restoredFromVersion Int? @map("restored_from_version")
  createdBy   String?  @map("created_by") @db.VarChar(32)
  createdAt   DateTime @default(now()) @map("created_at")
  @@unique([documentId, version])
  @@index([documentId, createdAt])
  @@map("knowledge_document_versions")
}
```

### 写入点

- `create` / 上传：文档与快照同事务。
- `updateContent`：更新文档、写新快照、写 chunks 同事务；投递向量化保持在事务外。
- `rollbackToVersion`：读快照 → 以 `expectedVersion` 做 CAS 更新正文与 version+1 → 写快照 → 写 chunks → 投递向量化 → 版本就绪后由 `KbVersionService.activate` 切 activeVersion。CAS 失败 409。

### API

- `GET /admin/rag/documents/:id/versions?cursor&pageSize`
- `GET /admin/rag/documents/:id/versions/:version`
- `GET /admin/rag/documents/:id/versions/:version/diff`
- `POST /admin/rag/documents/:id/versions/:version/rollback` body `{ expectedVersion, reason }`

## 2. few-shot 版本快照

```prisma
model IntentExampleVersion {
  id        String   @id @default(cuid()) @db.VarChar(32)
  domain    String   @db.VarChar(32)
  version   Int
  sentences String   @db.Text
  configHash String  @map("config_hash") @db.VarChar(64)
  mode      String   @db.VarChar(16) // replace / append / reindex / rollback
  source    String?  @db.VarChar(32)
  candidateId String? @map("candidate_id")
  actorId   String?  @map("actor_id")
  createdAt DateTime @default(now())
  @@unique([domain, version])
  @@map("intent_example_versions")
}
```

`IntentExampleConfig` 增加 `version Int @default(1)`。所有写路径在事务中用 `version` 做 CAS；写后提交向量化任务。回滚按快照覆盖句子、写新版本、重建向量。

API：`GET /admin/intent-examples/:domain/versions`、`GET .../versions/:version`、`POST .../versions/:version/rollback` body `{ expectedVersion, reason }`。

## 3. 候选撤销

- `POST /admin/kb-candidates/:id/undo-approve` → 按 `candidateType` 分支：
  - KEYWORD：30 天内撤销自动关键词；
  - INTENT_EXAMPLE：删除 `source=KB_CANDIDATE` 且 `candidateId` 命中的句子，调用 intent-examples 写新快照；
  - GOLDEN_QUERY：`enabled=false`，保留记录。
- `POST /admin/kb-candidates/:id/reopen`：REJECTED → PENDING。
- 全部路径写审计，risk=high。

## 4. 客服重开与撤回原文

- `PATCH /admin/chat/conversations/:id/reopen`：仅 CLOSED → NORMAL，系统消息 + 审计。
- `ChatMessage` 增 `recalledContent Text?`、`recalledBy VarChar(32)?`、`recalledAt DateTime?`；撤回时写入；用户侧 DTO 不返回；管理端接口返回。

## 5. 标注/安全历史

不建新表。标注与安全处置沿用 W2 审计装饰器与 `AuditLogService`：审计记录 `module/action/target/from/to/reason`。新增只读端点复用 `operation-log` 查询：`GET /admin/operation-logs/by-target?target=...`，前端在标注/安全详情抽屉展示时间线。

## 6. 前端

- 知识详情/审核页：版本历史抽屉（列表、查看、diff、回滚确认 + reason + 409 提示）。
- 意图例句：域行「版本历史」入口。
- 候选页：已批准候选显示「撤销」；已拒绝显示「回到待审」。
- 客服：已关闭会话显示「重开」；撤回消息显示原文（仅管理端）。
- 标注/安全详情：历史抽屉。

## 7. 风险

- 回滚重切期间旧版本继续服务；页面显示「重建中」。
- 快照保留策略：知识保留最近 50 版或 180 天；few-shot 保留最近 50 版。清理任务后续迭代实现，本轮只提供查询与回滚。
