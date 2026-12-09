# Proposal: ai-checkpoint-retention

## Why

LangGraph 的三张检查点表（checkpoints / checkpoint_blobs / checkpoint_writes）随对话无界增长；注销账号与最后一人退群只删除 `Conversation` 行，不清对应 thread，留下含对话内容的孤儿检查点，既是存储成本也是合规风险。

## What Changes

- 新增每日检查点保留任务：清理超过保留期且长期无消息的 AI/客服会话 thread，保留期默认 90 天、可在 7–365 天配置，配置项走现有配置中心（版本 / 审计 / 回滚）。
- 新增孤儿检查点清理：对三张表中 `Conversation` 已不存在的 thread 分批删除，并暴露待清理 backlog。
- 注销账号与群内最后一人退群时，同步解除对应会话的 checkpointer thread 绑定并删除检查点；共享会话保留，不重置其他成员上下文。
- 清理过程并发安全、可观测、可一键关闭：Redis 锁防多实例重复执行；CAS 置空 `threadId` 防止误删刚活跃会话；开关默认关闭，关闭时任务完全 no-op；内存降级 checkpointer 时同样 no-op。
- 新增指标：按 scope 统计删除数与失败数，以及孤儿 backlog gauge。

## Capabilities

### New Capabilities

- `ai-customer/checkpoint-retention`: 会话级 LangGraph 检查点的保留、孤儿清理、注销/退群联动清理，以及并发安全、可观测与开关控制。

### Modified Capabilities

无。配置项复用 `admin-ai/config-center` 的既有契约，不改变其 Requirement。

## Impact

- 代码：`apps/api` 的 AI 客服检查点运行时、登录/注销、群成员退出路径、配置注册表与指标。
- 数据：不新增迁移；读取既有 `Conversation.threadId` 与 LangGraph 检查点表。
- 运行：新增每日定时任务；开关 `switches.checkpointRetentionEnabled` 默认关闭，生产开启需另行确认。
- 不影响：Flutter、共享会话成员级上下文、按 checkpoint 粒度删除、检查点表 Prisma 映射。
