# Design

## Context

当前 v2 记忆抽取的键由模型自由生成，唯一约束是 `normalizeExtractedFacts` 内的 key 正则与 `isBusinessFactKey`；核心常驻键写在 `MEMORY_CORE_KEY_PAIRS` 常量里；读取按最近 200 条 + 评分裁剪。配置中心已有通用契约（注册、版本、审计、回滚、多实例收敛、权限），`session.attributeSchema` 提供了「json 配置 + 运行时对象引用缓存 + preview」的成熟范式。本设计沿用该范式，只补记忆键域的语义。动机见 proposal.md。

## Goals / Non-Goals

**Goals:**

- 用一门受管 schema 表达「系统允许记哪些长期记忆键」，并让抽取、写入、读取、管理端展示都读同一份生效值。
- 默认行为与现状一致（5 个核心键、未知键允许），升级不需要迁移数据。
- 复用配置中心的版本、审计、回滚与多实例收敛，不新建存储或 CRUD 表。
- v1 确定性抽取路径完全绕过门禁，保留 `memoryV2Enabled=false` 回滚能力。

**Non-Goals:**

- 不做 per-user schema、独立键表/路由、历史自由 key 的批量迁移或自动删除。
- 不改变既有注入上限（20 条 / 3,000 字符）、评分规则或记忆值展示。
- 不改 v1 路径，不改 Flutter，不引入新外部依赖。

## Decisions

### 1. 配置项与 schema 结构

新增配置组 `memory` 与两个键：

- `memory.keySchema`（`json`，`appliesAt: runtime`，`minRole: ADMIN`）：`MemoryKeyDef[]`，每项 `{ kind, key, label, description, examples, core, enabled }`，最多 50 条。
- `memory.unknownKeyPolicy`（`enum`，`allow|drop`，默认 `allow`，`appliesAt: runtime`）。

`AiConfigGroup` 增加 `'memory'`，管理端 label/分组同步。校验函数 `normalizeMemoryKeySchema` 拒绝：非数组、超长、重复 `kind:key`、`__proto__`/`constructor` 等原型污染键、非法 key 字符、非法 kind、业务事实键、超长文本。

**空数组语义**：`[]` 表示自由抽取，与 `session.attributeSchema` 的「空=停止抽取」相反。这是有意的兼容选择——存量记忆键是自由生成的，若空数组表示停止抽取，回滚或误保存会直接停掉抽取。差异写入配置描述与 spec，避免运营误读。

替代方案：改成一个 `enabled` 开关 + 非空字典。放弃原因是需要额外状态，且无法表达「自由抽取」这一合法模式。

### 2. 运行时生效值

新增 `memory-key-schema-runtime.ts`，复刻 `session-attribute-runtime.ts`：

- `getEffectiveMemoryKeySchema()`：`getAiConfig('memory.keySchema')` + 对象引用缓存；结构非法时回落 `cloneDefaultMemoryKeySchema()` 并 `logger.warn`。
- `getUnknownKeyPolicy()`：读取 enum，非法值按 `allow` 处理。
- `getCoreKeyPairs()` / `isSchemaKeyEnabled(kind, key)`：从生效 schema 派生。
- `resetMemoryKeyRuntimeCache()` 供测试。

不在运行时再叠一层 TTL/Redis：配置中心已经负责多实例收敛，这里只需要避免每轮重复校验。

替代方案：缓存到 Redis。放弃——重复缓存会引入第二套失效逻辑，且收益只有几微秒。

### 3. 默认 schema 与既有核心键对齐

默认 schema 直接使用现有 `MEMORY_CORE_KEY_PAIRS` 的 5 条（`preference.language`、`preference.addressAs`、`fact.city`、`fact.kyc_verified`、`fact.name`），全部 `core=true`、`enabled=true`。这样未覆盖配置时，读取与评分行为与今天完全一致。

### 4. 抽取门禁位置与兼容签名

- 把 `isBusinessFactKey` 抽到 `memory-key-utils.ts`，`ai-memory.service.ts` 保留 re-export，避免 schema 模块与 service 循环依赖。
- `normalizeExtractedFacts(raw, options?)` 增加可选第二参数；不传时行为与现在完全相同，保护 `scripts/memory-eval.ts` 与既有单测。
- 门禁只在 `extractMemoriesWithLlm` 调用时传入 `{ schema, policy }`：未知键 → `allow` 落库（保留「未登记」可观测）或 `drop` 并计数；`enabled=false` → 拒绝；kind 不一致 → 按 schema 纠正；业务键 → 始终拒绝。敏感值仍在 service 层既有位置拒绝。
- 计数新增 `ai_memory_key_gate_total{result=allow_unknown|dropped_unknown|disabled|kind_corrected|business}`，只记 key 名与结果，不记值。

替代方案：在 `applyFact` 里逐条门禁。放弃——LLM 与确定性两条来源会在写入层重复判断，且无法在抽取阶段就把字典反馈给模型。

### 5. 抽取 prompt 注入字典

新增 `memory-key-prompt.ts` 的 `buildMemoryKeyPrompt(schema)`，把生效 schema 压缩成每行 `- kind.key（label）：description；例：examples` 的字典段，追加到 `MEMORY_EXTRACT_SYSTEM_PROMPT` 之后。空数组时不输出字典段（自由抽取），但仍保留既有业务键/敏感值禁令。

### 6. 读取与跨 key 裁决

- 核心常驻键改为 `getCoreKeyPairs()` 派生；schema 非法时回落默认。
- 注入循环跳过 `enabled=false` 的键；历史未登记键不额外过滤（仍只过滤业务事实键），保持存量可见与可注入。
- 跨 key 候选查询排除停用键；若裁决 target 指向停用键，按 `ADD` 处理。
- 既有 20 条 / 3,000 字符上限与评分函数不动。

替代方案：把历史未登记键一并过滤。放弃——会让升级后模型看不到存量自由 key，召回退化；停用是显式动作，未登记不是。

### 7. 管理端 preview、标签与编辑器

- `GET /v1/admin/ai-config/memory-keys/preview`（读权限沿用配置中心：SUPER_ADMIN/ADMIN/EDITOR/VIEWER）返回 `{ schema, policy, prompt, source, version }`，与 `session-attributes/preview` 对齐。
- 新增 `AiMemoryKeyEditor`（专用），复用 `AiConfigEditDrawer` 外壳、CAS 保存与版本抽屉；不与会话属性编辑器共用，因为两者空数组语义不同，合并会导致误操作。
- 记忆页标签优先级：`schema.label` → 既有 `KEY_LABELS` → 原始 key；未登记/停用加徽标。页面通过 preview 或配置读取获取 schema，不自行推断。
- VIEWER 可看 preview，保存仍由配置中心权限与 `minRole: ADMIN` 拒绝。

## Risks / Trade-offs

- **门禁改变抽取召回** → 默认 `allow` 先观测计数；确认后再把策略收紧为 `drop`；任何问题可用配置版本回滚。
- **字典变长撑大 prompt** → 上限 50 条，字典行只保留 label/description/examples 摘要；超限写入直接 400。
- **空数组语义与会话属性相反** → 配置描述、spec 场景、编辑器空态文案三处显式提示「空 = 自由抽取」。
- **历史未登记键继续注入** → 既有行为不变；停用键才是治理手段。
- **配置读取失败** → 运行时回落默认并告警，回答不中断；与配置中心 stale 契约一致。
- **v1 回滚路径被误改** → 门禁只接在 v2 LLM 抽取与 v2 写入路径；`recordLegacy` 不读取 schema，单测覆盖 `memoryV2Enabled=false`。
- **页面标签与 schema 漂移** → 标签来源统一为 preview/配置读取，不在前端硬编码第二份字典。

## Migration Plan

1. 后端先发布：注册配置项、运行时、prompt、门禁、读取改造；默认值与现状一致，无数据迁移。
2. 管理端随后发布：preview API、编辑器、标签/徽标。
3. 回滚：回滚 `memory.keySchema` / `memory.unknownKeyPolicy` 的配置版本；或在数据层关闭 `switches.memoryV2Enabled` 回到 v1，schema 不参与。
4. 验证：单测覆盖非法 schema、未知键两种策略、停用键、kind 纠正、v1 路径；e2e 覆盖 preview 与 403/409。
