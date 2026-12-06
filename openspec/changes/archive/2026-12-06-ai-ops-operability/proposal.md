# Proposal

## Why

2026-12-06 的本地全量审计（`docs/AI-joymini/123-AI运营可用性审计-2026-12-06.md`）证明：23 个管理端 AI 界面中 17 个「有条件可用」、1 个「不可用」。运营仍不能独立值班，因为数字会说谎（未采集显示 100 分、陈旧审核值当当前值、失败显示为 0）、失败会静默（Redis 断开接口挂起、客服发送/关闭无提示）、权限与 UI 脱节（VIEWER 看得到点不了）。其中多处是既有主 spec 已要求、实现未做到（SPEC-DRIFT）。

## What Changes

- **知识库（迭代 1）**：质量列只用解析评分，未采集显示「未采集」；双源相似度移入校对视图并带版本/时间；依赖失败限时返回错误并持久化；重建返回队列结果；新建文档自动进入 chunk→embed→index 流水线；列表报告真实总量并分页；候选与列表失败不再伪装成空；VIEWER 不渲染写入口。
- **质量运营（迭代 2）**：默认落在待分诊队列；KPI 与表格同口径；系统信号单独口径；评测基线改为「时间·模式·用例数·通过率」并可标记。
- **客服值班（迭代 3）**：新增工作台契约——发送/上传/关闭失败可见可重试；列表失败显示失败而非空；人工响应倒计时与超 SLA 标识；认领冲突可读。
- **平台值班（迭代 4）**：Redis/Meili 断开显示「未知」而非 0；队列与 Outbox 上限标注；安全页 mode 与 detector 生效值一致；总览与 runtime 去英文枚举。
- **分析与管理（迭代 5）**：0/0 显示「暂无样本」；analysis/traces/context/prompt/intent 枚举中文化；写动作有明确结果。
- **不包含**：生产部署、schema 迁移、env/config 变更、Flutter、LLM 回答质量评测。

## Capabilities

### New Capabilities

- `admin-ai/support-workbench`: 客服工作台的写入结果、队列失败态、人工 SLA 倒计时与超时标识。

### Modified Capabilities

- `admin-ai/quality-console`: 同一页面的汇总与列表必须同源；开关关闭/无权限时不得渲染写入口。
- `admin-ai/quality-loop`: 知识质量分单行只呈现一个口径；审核结果必须带版本，正文变更后不得沿用。
- `admin-ai/knowledge-lifecycle`: 依赖失败必须限时返回错误；重建必须返回队列结果；新建必须自动进入流水线；列表必须报告真实总量；写入口必须与角色一致。
- `admin-ai/runtime-console`: 依赖断开必须显示未知；查询上限必须标注。
- `admin-ai/security-events`: 展示的 mode 必须与 detector 实际生效 mode 一致。
- `admin-ai/insights`: 无样本必须显示「暂无样本」，不得显示 0%。

## Impact

- 前端：`apps/admin-next/src/components/knowledge/*`、`components/customer-service/*`、`app/(dashboard)/ai-ops/{page,quality,support,runtime,security,analysis,traces,context,insights}/*`、`components/ai-prompt/*`、`components/intent-examples/*`。
- 后端：`apps/api/src/admin/rag/{rag.service.ts,rag-sync.service.ts,rag.controller.ts}`、`apps/api/src/admin/queue/*`、`apps/api/src/common/ai/ai-feedback.service.ts`、`apps/api/src/admin/ai-security/*`、`apps/api/src/common/meilisearch/meilisearch.service.ts`。
- 不改 Prisma schema（失败字段与 `activeVersion` 已存在）；不改环境变量与部署配置；不写生产。
