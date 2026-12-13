# Tasks

## 1. Schema 与迁移

- [x] 1.1 新增 `KnowledgeDocumentVersion`、`IntentExampleVersion`，给 `IntentExampleConfig` 加 `version`，给 `ChatMessage` 加 `recalledContent/recalledBy/recalledAt`，生成迁移 [Req: 知识正文版本必须可快照恢复]
- [x] 1.2 本地执行迁移并确认三张表/新列存在 [Req: 知识正文版本必须可快照恢复]

## 2. 知识版本快照

- [x] 2.1 创建/上传/正文更新同事务写快照 [Req: 知识正文版本必须可快照恢复]
- [x] 2.2 新增版本列表、单版本、diff API [Req: 知识正文版本必须可快照恢复]
- [x] 2.3 新增回滚 API：expectedVersion CAS、恢复正文、重切、重向量化、切换 activeVersion [Req: 知识正文版本必须可快照恢复]
- [x] 2.4 单测：v1→v2→回滚→v3 正文/chunks/activeVersion 一致；并发回滚只有一条成功 [Req: 知识正文版本必须可快照恢复]

## 3. few-shot 版本快照

- [x] 3.1 创建/追加/替换/重建/回滚写快照并递增 config.version [Req: 意图例句配置必须版本化且可回滚]
- [x] 3.2 新增版本列表、单版本、回滚 API，回滚后重建向量 [Req: 意图例句配置必须版本化且可回滚]
- [x] 3.3 单测：replace→rollback round-trip；同 expectedVersion 并发写返回 409 [Req: 意图例句配置必须版本化且可回滚]

## 4. 候选撤销

- [x] 4.1 新增 undo-approve 与 reopen API，覆盖 KEYWORD/INTENT_EXAMPLE/GOLDEN_QUERY [Req: 候选决策必须可撤销]
- [x] 4.2 单测：三类撤销反向副作用正确；超窗拒绝；审计写一条 [Req: 候选决策必须可撤销]

## 5. 客服重开与撤回原文

- [x] 5.1 新增会话重开 API（仅 CLOSED）+ 系统消息 + 审计 [Req: 已关闭会话必须可重开]
- [x] 5.2 撤回写入原文/撤回人/时间；用户侧不返回，管理端返回 [Req: 撤回消息必须保留原文供管理端追溯]
- [x] 5.3 单测：重开状态机、非 CLOSED 409、撤回原文可见范围 [Req: 已关闭会话必须可重开]

## 6. 历史查询

- [x] 6.1 新增按目标查询审计的只读端点 [Req: 标注变更历史必须可按目标追溯]
- [x] 6.2 标注与安全处置路径确认写审计 from/to [Req: 安全处置历史必须可按事件追溯]
- [x] 6.3 单测：按目标返回时间倒序、字段完整 [Req: 标注变更历史必须可按目标追溯]

## 7. 前端

- [x] 7.1 知识版本历史抽屉：列表、查看、diff、回滚（reason + 409） [Req: 知识正文版本必须可快照恢复]
- [x] 7.2 意图例句版本历史与回滚入口 [Req: 意图例句配置必须版本化且可回滚]
- [x] 7.3 候选撤销/回到待审按钮 [Req: 候选决策必须可撤销]
- [x] 7.4 会话重开按钮与撤回原文展示 [Req: 已关闭会话必须可重开]
- [x] 7.5 标注/安全历史抽屉 [Req: 标注变更历史必须可按目标追溯]

## 8. 验证

- [x] 8.1 `yarn workspace @lucky/api tsc --noEmit --pretty` 与 admin-next `tsc --noEmit` 退出码 0 [Req: 知识正文版本必须可快照恢复]
- [x] 8.2 相关单测与本地 e2e 通过 [Req: 知识正文版本必须可快照恢复]
