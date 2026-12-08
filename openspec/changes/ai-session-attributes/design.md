# Design

## Context

现有会话事实层由 `context-state-utils.ts` 的确定性正则写入固定键，`slot-schema.ts` 提供键白名单，`context-manager.ts` 负责 data-only 注入；配置中心 `admin/ai-config` 已具备注册表、DB 覆盖、CAS 写入、不可变版本、审计、Redis 失效广播与进程内 TTL 缓存（15s 常规 / 5s 高风险），但值类型只有 `boolean | number | string | enum`。编排入口在 `orchestrator.node.ts`，SSE 事件由 `ai-stream.handler.ts` 的 `on_chat_model_stream` 转发，用量在 `on_chat_model_end` 记账。评测脚本 `qa/scripts/long-conversation.mjs` 目前探针写死礼物三键。

动机与范围见 [proposal.md](proposal.md)，行为契约见 `specs/`。

## Goals / Non-Goals

**Goals：**
- 属性清单由管理端配置、热生效，不需要发版。
- 模型按 schema 抽取，写入仍由确定性校验兜底；模型失败不阻塞回答。
- 复用配置中心既有的并发、版本、审计、回滚、多实例收敛能力，不新建表。
- 旧三键平滑退场，旧 checkpoint 不迁移、不崩。

**Non-Goals：**
- 不做独立属性表或 CRUD 模块。
- 不启用长期记忆（`memoryV2Enabled`），不做跨会话。
- 不缓存订单/余额/券等权威数据。
- 不允许管理端配置正则或自定义校验脚本。

## Decisions

### D1 配置项承载 schema（`session.attributeSchema`，`json` 类型）

选择：新增配置分组 `session` 与值类型 `json`，schema 作为单个 JSON 配置项存 `ai_config_items`；代码里的 9 条清单是 `defaultValue`。

理由：CAS、版本（`ai_config_versions`）、审计、回滚、Redis 失效与 TTL 缓存全部免费获得；JSON 列已由 Prisma `Json` 支持。

备选：独立 `session_attribute_defs` 表 + CRUD 路由——需要另写并发、版本、审计、缓存失效，且与现有配置中心语义重复。

### D2 代码即契约，DB 只存合法覆盖

`json` 类型的 `AiConfigDefinition` 必须提供 `validate(raw)`；`validateAiConfigValue` 的 `json` 分支委托它。写入非法值返回 400；读取时 Redis/DB 值校验失败按现有缓存逻辑回落 env/默认并告警。schema 校验规则：

- 顶层必须是数组，0–20 项；空数组合法，表示停止抽取。
- `key`：`/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/`，全局唯一，不得等于 `TOOL_FACT_SLOT_KEYS`，不得为 `__proto__` / `constructor` / `prototype`。
- `label` 1–20 字；`category ∈ {recommendation, order, wallet, coupon, other}`；`valueType ∈ {text, number}`；`description` 1–200 字；`examples` 0–5 条、每条 1–40 字；`maxChars` 1–40，默认 40。
- 归一化时深拷贝并丢弃未知字段，防止原型污染。

### D3 模块拆分避免循环依赖

`ai-config.registry.ts` 需要默认 schema 与 `validate`；schema 运行时读取又需要 `getAiConfig`。拆成三层：

- `common/ai/session-attribute-schema.ts`：纯模型（类型、默认值、`normalizeSessionAttributeSchema`、`getSessionAttributeDef`、`isSessionAttributeKey`），不 import 配置。
- `common/ai/session-attribute-runtime.ts`：`getEffectiveSessionAttributeSchema()`，读取 `getAiConfig('session.attributeSchema')` → 校验 → 失败回落默认并 `logger.warn`；按配置对象引用做单次缓存，热路径不重复校验。
- `common/ai/session-attribute-prompt.ts`：`buildSessionAttributePrompt(schema)`，抽取器与管理端预览共用。

### D4 抽取链：模型优先、确定性并集、失败回退

`session-attribute-extractor.ts`：

1. `detectInjection` 命中、开关 `switches.sessionAttributeLlm === false`、schema 为空 → 不调模型。
2. 否则 `createLlmFromConfig(..., { temperature: 0, maxTokens: 256 })`，非流式 `invoke`，`Promise.race` 2500ms 硬超时；请求带 `tags: ['attribute-extraction']`。
3. 输出形状 `{"attributes": {key: value}, "cancellations": [key]}`；宽容解析围栏与前后文字，只保留 schema 内键，按 `valueType` 校验并归一化（中文数字、千分位、k/千/w/万）。
4. 与代码内注册的确定性规则取并集：同键模型优先，确定性补缺，取消取并集。
5. 任何失败分类（`timeout` / `parse_failed` / `llm_error` / `invalid` / `injection` / `disabled`）都回退确定性抽取，不抛错、不重试。

备选：`json_schema` 结构化输出——本仓库 DeepSeek 返回 400，不可用；只保留 `json_object` 语义的 prompt 约束。

### D5 编排时序：与 RAG 预取并行，早退路径也等待

`orchestrator.node.ts` 拿到 `userInput` 后立即启动 `resolveSessionAttributes(prev, text)`（不 await），同步用确定性基线做早退判断；转入澄清/转人工等早退分支时在 return 前 await；主路径在 RAG 预取启动后 await。所有已有 `nextContextState` 传递点复用同一结果，保证四条回答路径本轮可见。

### D6 用户流隔离与用量

抽取走非流式 `invoke`，同时 `ai-stream.handler.ts` 在 `on_chat_model_stream` 解构 `tags`，命中 `attribute-extraction` 直接跳过；`on_chat_model_end` 不过滤，保证 usage 照常记账。抽取每轮至多一次。

### D7 管理端编辑体验

配置页对 `type === 'json'` 的条目打开专用 `AiSessionAttributeEditor`（表格增删排序、客户端预校验、抽取指令预览），保存仍走 `PATCH /admin/ai-config/session.attributeSchema` + `expectedVersion`，409 提示刷新。版本/回滚复用 `AiConfigVersionDrawer`；`formatAiConfigValue` 增加数组/对象展示。通用标量抽屉对 `json` 只做只读兜底。新增只读接口 `GET /admin/ai-config/session-attributes/preview` 返回生效 schema 与生成的 prompt。

### D8 可观测

沿用既有指标名 `ai_session_fact_extracted_total{source}` / `ai_session_fact_dropped_total{reason}` 避免仪表盘断裂，新增 `ai_session_attribute_llm_total{result}` 与 `ai_session_attribute_llm_latency_ms{result}`。日志只含键名、来源、原因、延迟、计数，不含值。

### D9 管理端调试分类

后端按生效 schema + `TOOL_FACT_SLOT_KEYS` 计算槽位来源；前端只渲染。旧内置键不在 schema 内，自然归「其他」。

### D10 评测

`qa/scripts/long-conversation.mjs` 探针改为真实属性（`budget` / `recipient` / `deadline` / `refundReason` / `withdrawAmount` / `withdrawChannel`），报告 `summary.sessionAttributes` 只写命中布尔、键名、来源，不写值。

## Risks / Trade-offs

- 每轮多一次模型调用 → 2500ms 硬超时、maxTokens 256、总开关可急停；与 RAG 并行摊薄延迟。
- 语义误抽（问句/否定/数值） → prompt 规则 + 按 `valueType` 校验 + 单测语料 + 确定性并集只补不盖。
- 配置写错 → 强校验 400 + 读取回落默认 + CAS + 版本回滚 + 审计。
- 管理端注入正则导致 ReDoS → 确定性规则只认代码内注册的 key，DB 不能注入。
- 模型输出把抽取 token 混入用户流 → 非流式 + `tags` 过滤 + SSE 单测双保险。
- 多实例 schema 短暂不一致 → 沿用配置中心 TTL + 失效广播，写后本实例立即生效。
- 旧 checkpoint 三键 → 不迁移，归「其他」，随 thread 过期。

## Migration Plan

1. 上线前默认 schema 已内置，行为等价于「仅确定性抽取」；`switches.sessionAttributeLlm` 默认开。
2. 无 DB 迁移；首次管理端写入才产生 `ai_config_items` 记录。
3. 回滚：关闭 `switches.sessionAttributeLlm` → 只走确定性；恢复默认 schema 或回滚版本；代码层把编排改回二参 `updateContextState(prev, text)` 即完全回到旧行为。
4. 评测：先 `--dry-run`，再 main / acceptance；对比旧报告确认既有记忆/摘要/泄漏/任务链门槛不退化。
