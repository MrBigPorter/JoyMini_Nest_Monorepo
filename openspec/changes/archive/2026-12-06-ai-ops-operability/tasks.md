# Tasks

## 1. 知识库（迭代 1）

- [x] 1.1 队列连接关闭离线缓冲并加 3s 超时，入队失败写失败字段并返回 503 — 验证：停 Redis 后 `POST /documents/:id/reindex` 5s 内返回非 200，DB `process_error` 非空 [Req: 处理失败必须持久化且完成状态不得提前写入]
- [x] 1.2 重建接口改为返回 `{queued, chunksCreated, documentVersion, error?}`，状态回落处理中 — 验证：接口响应字段齐全，页面提示无 `undefined` [Req: 重建必须返回排队结果且状态如实回落]
- [x] 1.3 抽取 `enqueueDocumentProcessing` 并让 `create()` 自动入队，jobId 按文档+版本去重 — 验证：新建文档不手动重建即走到 `indexed`；重复调用只产生一个任务 [Req: 文档创建必须自动进入处理流水线]
- [x] 1.4 知识列表使用服务端 `total` 与分页，去掉硬编码 `pageSize=100`/本页长度当总数 — 验证：构造 >100 篇时总量正确、可翻页 [Req: 文档列表必须报告真实总量]
- [x] 1.5 质量列只显示解析评分；`parse_checks` 为空显示「未采集」，移除 `critical/nums` 英文摘要 — 验证：22 篇无 checks 文档全部显示「未采集」；单测覆盖三档 [Req: 知识质量分必须区分解析质量与有效性]
- [x] 1.6 审核结果写入 `documentVersion`/`auditedAt`；列表与校对视图在版本落后时标「已过期」 — 验证：跑 diff 后改正文，列表不再用旧 WER 当当前质量 [Req: 知识质量分必须区分解析质量与有效性]
- [x] 1.7 文档列表/详情 DTO 暴露 `processError/processFailedAt/processFailedStage/processAttempts`，前端显示阶段+原因+重试 — 验证：失败文档详情可见原因并可重试 [Req: 处理失败必须持久化且完成状态不得提前写入]
- [x] 1.8 知识库按角色渲染上传/新建/编辑/重建/删除入口 — 验证：VIEWER 不出现写按钮；ADMIN 正常 [Req: 知识写入口必须与角色一致]
- [x] 1.9 候选列表与会话列表请求失败显示失败态与重试，不再伪装空态 — 验证：mock 500 时显示「加载失败」而非「暂无候选」 [Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 1.10 迭代 1 回归：`yarn workspace @lucky/api tsc --noEmit --pretty`、`yarn workspace @lucky/admin-next check-types`、相关单测全绿 — 验证：命令退出码 0 [Req: 知识质量分必须区分解析质量与有效性]

## 2. 质量运营（迭代 2）

- [x] 2.1 质量待办默认落在 `queue=TODO`，KPI 与默认列表同口径 — 验证：打开页面 KPI 数与列表总数一致 [Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 2.2 「待处理」统一改为「待分诊」，系统信号单独标注口径 — 验证：页面不再出现两种「待处理」含义 [Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 2.3 评测基线下拉显示时间·模式·用例数·通过率并标记当前基线 — 验证：选择器可区分两次运行，无需查 runId [Req: 质检证据必须可追溯]
- [x] 2.4 评测开关关闭时移除写入口与「加入回归」等按钮，或禁用并说明原因 — 验证：关闭 `AI_EVAL_ENABLED` 后无必 403 按钮 [Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 2.5 迭代 2 回归：类型检查与质量页单测全绿 — 验证：命令退出码 0 [Req: 管理端页面必须如实呈现失败、禁用与未知]

## 3. 客服值班（迭代 3）

- [x] 3.1 `handleSend`/`handleFileUpload`/`handleClose` 增加错误处理：toast + 失败消息可重试，失败时保留输入 — 验证：mock 失败后界面有错误提示与重试，输入不清空 [Req: 工作台写操作必须反馈结果]
- [x] 3.2 会话列表接入 `error` 状态，失败时显示失败面板与重试，不显示「暂无会话」 — 验证：mock 500 显示失败态 [Req: 会话列表加载失败必须可见]
- [x] 3.3 工作台用 `waitingSeconds` + SLA 阈值显示等待倒计时与「超 SLA」标识 — 验证：构造超阈值会话显示 breach [Req: 人工响应 SLA 必须可见]
- [x] 3.4 认领 409 提示与列表刷新保持；补充组件测试 — 验证：并发认领时后到者看到「已被其他客服认领」 [Req: 人工响应 SLA 必须可见]
- [x] 3.5 迭代 3 回归：类型检查与客服组件测试全绿 — 验证：命令退出码 0 [Req: 工作台写操作必须反馈结果]

## 4. 平台值班（迭代 4）

- [x] 4.1 队列/Outbox 在 Redis 断开时显示「未知/连接失败」与重试，不显示 0 — 验证：停 Redis 打开 `/ai-ops/runtime` 显示未知 [Req: 队列状态必须可视化]
- [x] 4.2 Outbox 接口返回 `{items, limit}`，页面标注「最多 N 条」 — 验证：超过上限时页面有提示 [Req: Outbox 必须可查询与重放]
- [x] 4.3 新增 `resolveInjectionMode()` 供 detector 与 summary 共用，页面展示生效值并提示不一致 — 验证：两处默认一致；单测覆盖 off/enforce [Req: 未启用必须明确]
- [x] 4.4 总览与 runtime 的英文 hint/枚举改中文（`active/failed`、`N requests`、`MODEL_ERROR`、outbox `status`） — 验证：页面搜索不到这些原始英文 [Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 4.5 traces/context/audit 的 span 类型、状态、门禁 mode 与 `Loading...` 中文化 — 验证：页面无原始枚举与英文加载态 [Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 4.6 迭代 4 回归：类型检查与相关单测全绿 — 验证：命令退出码 0 [Req: 队列状态必须可视化]

## 5. 分析与管理（迭代 5）

- [x] 5.1 `formatRate` 在分母为 0 时显示「暂无样本」，不显示 0% — 验证：空数据页面无 0.0% [Req: 指标必须说明口径]
- [x] 5.2 analysis 的 severity/status 与 Loading 中文化 — 验证：事件表与问题簇表无英文枚举 [Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 5.3 ai-prompt 的 category/status 与英文 tab 中文化 — 验证：列表与详情无原始枚举 [Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 5.4 intent-examples 的英文标签（Primary Intent/Top-k 等）中文化 — 验证：页面无英文标签 [Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 5.5 标注队列验证默认 pending、保存失败与冲突提示可见 — 验证：本地构造保存冲突显示错误 [Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 5.6 迭代 5 回归：类型检查与相关单测全绿 — 验证：命令退出码 0 [Req: 指标必须说明口径]

## 6. 最终收口（Phase D）

- [x] 6.1 用 #123 的 A1/A2 脚本重跑 23 个界面，记录 before/after 到 `docs/AI-joymini/123-AI运营可用性审计-2026-12-06.md` — 验证：验收数字 1–8 全部达标 [Req: 知识质量分必须区分解析质量与有效性]
- [x] 6.2 汇总 P0/P1 清零证据：未采集满分=0、失败可见率 100%、VIEWER 必 403 按钮=0、reindex undefined=0、陈旧审核=0、Redis 断开假 0=0 — 验证：逐项有命令或截图/DB 查询 [Req: 管理端页面必须如实呈现失败、禁用与未知]
- [x] 6.3 `yarn workspace @lucky/api tsc --noEmit --pretty` 与 `yarn workspace @lucky/admin-next check-types` 全绿 — 验证：退出码 0 [Req: 管理端页面必须如实呈现失败、禁用与未知]

## Workflow follow-up

- 评审通过后用 `openspec archive ai-ops-operability` 归档，delta 同步主 spec。
- 生产部署与 `AI_FEEDBACK_UI_ENABLED`/`AI_EVAL_ENABLED` 开关另起一次明确批准的操作，本 change 不包含。
