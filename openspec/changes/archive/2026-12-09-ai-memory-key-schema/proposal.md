# Proposal

## Why

v2 长期记忆的 key 目前由模型自由生成，唯一闸门是一条正则，系统无法回答「应该记哪些字段」，也没有字段级停用、标签与导出基础。企业落地要求记忆画像字段可控、可审计、可回滚，否则抽取召回不可治理。

## What Changes

- 配置中心新增「长期记忆」配置组：
  - `memory.keySchema`（json）：登记允许的长期记忆键（kind、key、label、description、examples、core、enabled），最多 50 条；空数组表示自由抽取（与 `session.attributeSchema` 的「空=停止抽取」语义相反）。
  - `memory.unknownKeyPolicy`（enum `allow|drop`，默认 `allow`）：字典外 key 的落库策略。
- 实现生效 schema 运行时：进程内对象引用缓存、非法历史值回落默认 5 个核心键、热生效，依赖配置中心已有的版本、审计、回滚与多实例收敛。
- LLM 抽取 prompt 注入已登记 key 字典；抽取结果在写入前经 schema 门禁：未知键按策略放行或丢弃并计数、停用键拒绝、kind 按 schema 纠正、业务键与敏感值始终拒绝。
- 读取时核心常驻槽位由 schema 的 `core=true` 派生，停用键不注入；历史未登记键仍按既有规则可见/注入；既有 20 条/3,000 字符注入上限不变。
- 关闭 `switches.memoryV2Enabled` 时，v1 确定性抽取保持原样，不受门禁影响（保留回滚路径）。
- 管理端：
  - 新增只读 preview `GET /v1/admin/ai-config/memory-keys/preview`，返回生效 schema、策略、抽取 prompt、来源与版本。
  - 新增专用 `AiMemoryKeyEditor`，走配置中心 CAS 保存与版本抽屉；不复用会话属性编辑器。
  - 记忆页标签优先级 `schema.label` → 既有标签 → 原始 key；未登记/停用 key 加徽标。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `ai-customer/agent-memory`：新增长期记忆键 schema 配置、抽取门禁、读取遵循 schema 三条可观察行为。
- `admin-ai/memory-admin`：新增键治理的 preview、标签与徽标、编辑与回滚入口。

## Impact

- 后端：`apps/api/src/common/ai/`（新增 schema/runtime/prompt/utils，改造 `ai-memory.service.ts`）、`apps/api/src/admin/ai-config/`（registry、service、controller）。
- 管理端：`apps/admin-next/src/components/ai-ops/`（新增编辑器）、配置页、记忆页、`src/api/index.ts`、`src/type/types.ts`、`src/lib/` 标签与展示。
- 配置：复用既有 `ai_config` / `ai_config_version` 存储，无数据库迁移。
- 兼容：默认 schema 与当前五个核心键一致、未知键默认 `allow`，默认行为不变；评测/统计脚本的 `normalizeExtractedFacts(raw)` 旧签名行为保持不变。
- 明确不做：per-user 键 schema、独立 CRUD 表/路由、历史自由 key 自动清理、值编辑、向量检索、v1 路径改造、PII 处理。
