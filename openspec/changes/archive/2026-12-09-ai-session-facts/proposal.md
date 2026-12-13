# Proposal

## Why

用户在长会话中明确说过的契约事实（暗号、第三方预算、收礼人），在 100+ 轮后仍要能被正确引用；滚动摘要会丢失低显著度细节，现有槽位补丁只是未提交的实验，没有 spec 契约，随时可能被改坏或漂移。本变更把会话事实层升级为可上线契约。

## What Changes

- **ADDED 会话事实确定性抽取**：只从用户陈述句抽取白名单键 `codeword / friendBudget / recipient`；问句与纯否定不抽；「不是 A，是 B」取 B；数字归一化；收礼人只认「送给」；支持显式取消。
- **MODIFIED 结构化对话状态**：实体纠正覆盖 `activeEntity`，事实纠正只记纠正与槽位、不覆盖 `activeEntity`；槽位随 checkpoint 按 `threadId` 持久化，不跨 thread 注入、不写长期记忆、不改变记忆开关。
- **ADDED 会话事实与工具事实隔离**：固定键白名单区分两类事实，用户值不得覆盖同名工具事实，冲突计数可观测。
- **ADDED 同轮可见**：抽取后的同一轮，更新后的 `contextState` 注入 ReAct、通用闲聊、RAG、答案合成四条路径；合成使用包含本轮工具事实的最新状态。
- **ADDED 注入受限且 data-only**：对注入 slots 施加键数与字符上限、递归清洗控制字符、带 data-only 说明头；task 段仍是预算保护段但长度有界。
- **ADDED 并发安全**：同一 thread 并发更新时后写覆盖前写、不跨 thread 泄漏、不抛错。
- **ADDED 可观测且不泄值**：记录抽取键数、来源、丢弃/截断/冲突计数，不记录槽位值或用户原文。
- **ADDED admin 只读分类**：上下文调试页按「会话事实 / 工具事实 / 其他」分组展示 slots，不提供写入或触发模型入口。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `ai-customer/context-management`: 修改「结构化对话状态必须跟踪纠正」；新增会话事实抽取、与工具事实隔离、同轮可见、注入受限、并发安全、可观测六条 Requirement。
- `admin-ai/context-debug`: 新增「上下文槽位必须按来源只读分类」；现有只读与敏感信息裁剪契约不变。

## Impact

- API：`ai-customer` graph 的上下文状态、编排器、直出处理器、上下文管理器，调试快照与指标。
- Admin：`/ai-ops/context` 页的槽位只读分组。
- 评测：长对话脚本增加槽位级断言与报告字段。
- 无数据库迁移、无新增外部依赖、不改 env / 配置 / workflow、不碰 Flutter、不做生产部署。
