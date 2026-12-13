# Design

## Context

见 `proposal.md` — Why。

现状约束：

- 编排入口在 `orchestrator.node.ts`：转人工检测 → 咨询式/负面情绪知识兜底 → 意图分数门槛 → `executionOrder` 逐标签派发（`general`/`rag` 为 direct handler，其余走标准 Agent + 工具循环）。
- 敏感业务域对应标签是 `kyc`（业务标签）与 `wallet`（提现属于 wallet 家族）；`state.intent` 来自意图分类，可能是 `kyc` / `wallet` / `general`。
- 语言工具已有 `detectLanguage(text)`，返回 `zh | en | mixed | unknown`，不引入外部依赖。
- 配置中心 `ai_config` 支持 `json` 类型 + `validate` + 版本/回滚 + `highRisk`（5s 快照 TTL）+ env 兜底；`getAiConfig(key)` 在无运行时实例时也返回注册表默认值，可在编排层直接调用，不依赖 DI。
- `intent_domains` 表只有 label/description/type/agentTag/keywords 等字段，没有模板存储。
- C2 敏感闸门在答案生成后执行；模板文本本身不含索要措辞，因此不会被闸门替换——但设计上仍以「模板不得含敏感字段」为硬约束，而不是依赖闸门兜底。

## Goals / Non-Goals

**Goals:**

- 为 KYC / 人脸识别 / 证件上传 / 提现引导提供一个确定性、可配置、按语言选择、可一键关闭的出口。
- 出口失败（无模板 / 关闭 / 语言不符 / 配置读取异常）时与改动前行为完全一致。
- 模板命中与语言选择可观测，便于统计命中率与回退原因。

**Non-Goals:**

- 不改变意图分类、阈值与 `intent_domains` 配置面。
- 不覆盖真正的写操作请求（如「我要提现 100 元」），那属于 C4 的显式动作意图门禁。
- 不为模板建立独立后台编辑页；复用现有 AI 配置中心的 JSON 编辑器与版本/回滚。

## Decisions

### D1 模板存 `ai_config`，不新建表

新增两项配置：

- `support.sensitiveDomainReplies`（`json`）：`{ version: 1, templates: { [templateKey]: { zh: string, en: string } } }`。`validate` 要求：`templates` 非空；每个 key 在允许集合内；`zh` / `en` 均为非空字符串；未知 key 拒绝。
- `switches.sensitiveDomainRepliesEnabled`（`boolean`，默认 `true`，env `AI_SENSITIVE_DOMAIN_REPLIES_ENABLED`）：总开关。

默认模板与结构校验放在 `apps/api/src/common/ai/sensitive-domain-reply-schema.ts`（与 `session-attribute-schema` 同目录风格），注册表 `defaultValue` 引用其默认快照，`validate` 引用其归一化函数。

**为什么不选：**

- `intent_domains` 加模板字段：需要 Prisma 迁移，且把「怎么说」混进「分类什么」，回滚与版本能力都要另做。
- 新建模板表：多一张表 + 管理端 CRUD，超出本 change 的范围，收益仅为文案存储。
- 纯代码常量：不可配置、无版本/回滚，运营改一句话就要发版。

因为 DB 只存覆盖值，本 change **不需要数据库迁移**。

### D2 纯函数选择 + 渲染，编排层只做一次判断

新增 `apps/api/src/client/ai-customer/graph/nodes/orchestrator-utils/sensitive-domain-replies.ts`：

```ts
selectSensitiveDomainReply({
  intent, labels, userText, enabled, config,
}): { templateKey: string; language: 'zh' | 'en'; text: string } | null
```

选择规则（全部满足才命中）：

1. 开关开启，`config` 通过校验（读取/校验失败 → `null`，记告警）。
2. `detectLanguage(userText)` 为 `zh` 或 `en`；`mixed` / `unknown` → `null`（不猜语言，按 spec 回退 agent）。
3. 问句是信息/引导类（`isInformationalQuestion` 为真，或含「失败 / 不通过 / 无法 / 报错」等故障陈述——「身份证上传失败」本身就是求助），且没有待确认动作（`state.pendingConfirm == null`）。
4. 意图/标签与问句关键词同时命中下表之一：

| templateKey | 意图/标签信号 | 问句主题信号（示例） |
|---|---|---|
| `kyc_face_verification` | intent 或 label = `kyc` | 人脸 / 刷脸 / face / liveness |
| `kyc_document_upload` | intent 或 label = `kyc` | 身份证 / 证件 / 上传 / upload / document |
| `withdrawal_guide` | intent 或 label = `wallet` | 提现 / withdraw / payout |

主题信号只做保守关键词匹配，宁可漏配走 agent，也不把动作请求（「我要提现 100 元」含金额/动作动词）吸进模板出口；动作判定复用现有动作意图（`ACTION_INTENT` 思路）作为排除条件。

渲染：模板允许 `{kycStatus}`、`{entryPath}` 两个安全占位；渲染时从 `SafeTemplateContext`（只含这两个可选值）替换，取不到就整段移除占位符（不留 `{}`），不触达任何用户敏感数据。

**为什么不用模型判断主题/语言**：出口的意义就是确定性；一次模型调用既增加延迟，也可能再次生成索要措辞。

### D3 插入位置：转人工之后、Agent 派发之前

在 `orchestrator.node.ts` 中，转人工 / 咨询式 / 负面情绪分支全部处理完之后、`resolveExecutionOrder` 派发之前插入一次判断：

- 命中 → 直接返回 `AIMessage`，`transferToHuman: false`，`transferReason: ''`，`pendingConfirm: null`，`ragSources: []`，`flowState` 与 `promptBinding`（`name: 'sensitive_domain_template'`，`source: 'code'`，并带 `templateKey`）显式带回，`emitStage('intent', { fallback: 'sensitive_domain_template' })`。
- 未命中 → 原逻辑不变，一行不改。

放在转人工之后是为了保持 C1 的语义：用户显式要求转人工仍然优先；放在 Agent 派发之前是为了避免任何模型调用。

**替代方案**：做成独立 graph 节点。图结构改动会牵动 checkpoint 与现有测试，收益只是多一个节点名；一个早退分支已足够，不做图改动。

### D4 回退语义统一为「返回 null」

所有失败路径（开关关闭、无匹配、语言不符、配置缺失/校验失败、渲染异常）都由 `selectSensitiveDomainReply` 返回 `null`，编排层不区分原因地继续原流程；原因只写入告警日志与 `emitStage` 之外的指标，不影响用户可见行为。

## Risks / Trade-offs

- [模板文案质量决定用户体验，写死错别字没有编译错误] → 文案存配置面，有版本/回滚；默认值配单测锁「含敏感字段即失败」。
- [关键词匹配可能把动作请求吸进模板] → 命中条件叠加 `isInformationalQuestion` + 动作意图排除 + `pendingConfirm` 为空；漏配优于误配。
- [模板出口绕过 Agent 的工具事实/流程状态] → 模板只用于信息引导类问句；动作类请求不满足命中条件，仍走原流水线。
- [C2 闸门与模板叠加] → 模板禁止索要字段，闸门只是第二道防线；单测同时断言模板文本不触发 `isSensitiveRequest`。
- [配置读取异常影响主链路] → `getAiConfig` 自带默认值兜底，外层仍 try/catch；异常时走 agent，用户无感。

## Migration Plan

1. 先落 schema/default/registry 与单测（开关默认 `true`、模板默认值生效），不改编排行为。
2. 再落编排出口与单测。
3. 回滚：关闭 `switches.sensitiveDomainRepliesEnabled` 即回到改动前行为；代码层回滚只需移除出口分支与两个配置项。
4. 无数据库迁移；配置项首次写入前只有默认值。

## Open Questions

无。
