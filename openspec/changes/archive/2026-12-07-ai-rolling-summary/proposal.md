# Proposal

## Why

长会话目前只靠「最近原文窗口」承载历史：P0/P1 已让预算可控，但超出窗口的早期事实（用户目标、已确认事实、纠正记录、待确认操作）会直接丢失，越聊越贵也越容易答偏。`AiMemorySummary` 表已存在却没有任何写入者，`/ai-ops/memory` 的摘要区永远是「暂无摘要落库」，管理员无法判断摘要到底有没有在工作。

## What Changes

- 在回答链路中真实生成滚动摘要：历史达到输入预算 75% 时后台预生成，达到 90% 时同步兜底；生成失败回退到既有结构化状态摘要，不阻塞回答。
- 为 `AiMemorySummary` 增加 `coveredMessageCount` 权威游标；摘要只按游标前进生效，同会话并发生成使用条件更新 + `pg_try_advisory_xact_lock` 保证幂等，游标越界按消息总数截断并告警。
- 摘要按固定九段模板生成（用户目标 / 已确认事实 / 已完成操作 / 未解决问题 / 纠正记录 / 偏好 / 关键实体 / 待确认操作 / 引用来源），≤1,000 字，只取 human/ai 文本，带 data-only 标记，作为独立 `SystemMessage` 注入。
- 生命周期收口：清空历史只删摘要；账号注销删除记忆 + 摘要；90 天过期 + 每日 purge；全部可审计。
- 观测：每轮记录摘要生成成功/失败计数与覆盖率滞后，指标不含摘要正文。
- 管理端 `/ai-ops/memory` 展示真实摘要的覆盖进度（覆盖条数、滞后、最近生成时间）；空态区分「从未生成 / 生成失败 / 已清理」。

## Capabilities

### New Capabilities

无。复用既有能力，不新建 capability。

### Modified Capabilities

- `ai-customer/context-management`：修改「摘要失败必须安全回退」的回退目标与降级口径；新增覆盖游标、预算临界触发、九段生成、生命周期、可观测五条行为要求。
- `admin-ai/memory-admin`：修改「摘要无数据时必须说明」的空态口径；新增「摘要必须展示覆盖进度」。

## Impact

- **api**：`ai-customer.service.ts`（回答链路触发与注入）、新增 summary 服务、`ai-memory.service.ts`（读取/生命周期）、graph state（摘要字段）、`metrics.ts`、config registry（开关与阈值）。
- **admin-next**：`/ai-ops/memory` 摘要区展示覆盖进度与空态原因；管理端接口返回补充字段。
- **db**：`AiMemorySummary` 新增 `coveredMessageCount Int @default(0)` 迁移；无破坏性变更。
- **不影响**：长期记忆 v2（P3）、Flutter、生产部署、env/CI/workflow。
