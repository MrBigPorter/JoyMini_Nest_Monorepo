# 治理审计接入说明

管理端 AI 写操作统一走 `AuditLogService`，模块/动作常量来自 `@lucky/shared`。
只读接口不要接审计。

## 两种写入方式

| 方式 | 失败语义 | 适用 |
|---|---|---|
| `record` | fail-open：失败只记 ERROR + 指标 | 普通 CRUD、既有 spec 要求不阻塞的操作 |
| `recordTx(tx, ...)` | fail-closed：失败抛出，业务事务回滚 | 知识回滚/永久删除、Prompt 激活/回滚、安全处置、候选批量批准 |

既有 spec 明确 fail-open 的模块（Flow 切换/回滚、簇/告警、评测 promote/cancel、问题分析）
必须继续使用 `record`，不要改成 `recordTx`。

## 装饰器

```ts
@Audit({
  module: AUDIT_MODULE.KNOWLEDGE,
  action: AUDIT_ACTION.KNOWLEDGE_DELETE,
  targetParam: 'id',
  reasonParam: 'reason',
})
@Delete(':id')
remove(@Param('id') id: string) { ... }
```

- `targetParam / reasonParam / fromParam / toParam` 依次从 route params、body、query 取值。
- 服务层显式调用 `record/recordTx` 后，拦截器不再补基线记录；显式写入优先。
- `risk: 'high'` 表示必须显式写；若只走到基线，会记录 WARN 并计入 `ai_audit_baseline_total`。

## 操作者字段

操作者只来自 `request.user`（JWT），由全局 `AuditContextInterceptor` 写入
`AsyncLocalStorage`。不要在 body 里接收 `actorId`，也不要在 service 里手工拼身份。
