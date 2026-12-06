# Proposal

## Why

现有跨会话记忆只有 4 个正则白名单槽位（语言、称呼、城市、实名），写入靠确定性正则、读取只按最近使用排序。用户在换会话或回访后只能被认出「说什么语言」，无法记住偏好、事实与纠正；同一 key 的新旧事实会静默覆盖且无历史，冲突与过期数据也无法回溯。P2 滚动摘要已解决单会话内的上下文压缩，跨会话记忆仍停在 v1，需要升级为「LLM 抽取 + 合并裁决 + 核心记忆常驻 + 相关检索」的记忆 v2。

## What Changes

- 写入从确定性正则升级为 LLM 抽取：回复后异步产出蒸馏偏好/事实，保留正则白名单作为写入前安全网，敏感值拒绝入库。
- 新增合并裁决：同 key 按「纠正 > 新近 > 置信度」更新；跨 key 语义冲突取 top-k 候选判定 ADD/UPDATE/DELETE/NO-OP；并发合并幂等，旧值留痕。
- 读取改为「固定核心记忆常驻 + 其余按相关度/重要度/新近度排序」，保留 20 条 / 3,000 字符硬上限；业务事实仍只实时查询。
- 注入前剥离指令型内容，低置信度不注入，记忆永不触发写操作或改变系统规则。
- 管理端展示来源、重要度、版本与合并历史，只展示蒸馏值。
- 新增四组记忆评测（种子召回、改口冲突、敏感泄漏、注入绕过）与对应指标。
- 新增运行时开关 `switches.memoryV2Enabled`，默认关闭，可回退到 v1 行为。

**BREAKING**：无。新增列与事件表均为增量迁移，开关关闭时保持 v1 行为。

## Capabilities

### New Capabilities

无。本变更复用既有长期记忆能力，不新建 capability。

### Modified Capabilities

- `ai-customer/agent-memory`: 记忆写入、合并、读取、注入防御与评测的行为契约升级；修改「记忆必须可过期、可删除、可追溯」「记忆写入失败不得阻断回复」，新增抽取、合并、检索、注入剥离、评测五条 Requirement。
- `admin-ai/memory-admin`: 记忆查看增加来源/重要度/版本字段，删除审计覆盖恢复与物理清理，新增合并历史查看。

## Impact

- 代码：`apps/api/src/common/ai/ai-memory.service.ts`、`apps/api/src/client/ai-customer/ai-customer.service.ts`（抽取与注入入口）、`apps/api/src/admin/ai-memory/*`、`apps/api/src/admin/ai-config/ai-config.registry.ts`、`apps/api/src/common/metrics/metrics.ts`
- 数据：`AiUserMemory` 新增 `importance`，新增 `AiMemoryEvent` 合并历史表（Prisma 迁移，生产迁移未执行）
- 前端：`apps/admin-next` 记忆页增加字段与历史视图（只展示蒸馏值）
- 依赖：复用现有 LLM 工厂、审计、指标与 ai-config 运行时机制；不引入 pgvector 或新的外部服务
- 非目标：P4 自编辑记忆、sleep-time 合并、情景检索、向量检索、管理端编辑记忆值、Flutter、生产部署、env/CI/workflow 改动
