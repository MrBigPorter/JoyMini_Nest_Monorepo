# Tasks

## 1. 配置中心 json 类型与 schema 契约

- [x] 1.1 新增 `common/ai/session-attribute-schema.ts`：属性类型、默认 9 条清单、`normalizeSessionAttributeSchema`、`getSessionAttributeDef`、`isSessionAttributeKey`；单测覆盖合法默认值、重复键、工具键、超过 20 项、非法 key、空数组与长度边界。[Req: 会话属性 schema 必须可由管理端配置]
- [x] 1.2 在 `ai-config.registry.ts` 增加 `session` 分组、`json` 值类型与可选 `validate` 钩子，注册 `session.attributeSchema` 与 `switches.sessionAttributeLlm`；单测验证 `json` 类型必须带 `validate`、非法写入被拒绝、布尔开关默认值正确。[Req: 会话属性 schema 必须可由管理端配置]
- [x] 1.3 新增 `session-attribute-runtime.ts` 与 `session-attribute-prompt.ts`：读取生效 schema、非法值回落默认并告警、按对象引用缓存；prompt 覆盖全部键、说明、示例与 data-only 声明；单测验证回落与 prompt 内容。[Req: 会话属性 schema 必须可由管理端配置｜会话属性必须由模型按 schema 抽取]
- [x] 1.4 增加 `GET /admin/ai-config/session-attributes/preview`（VIEWER+），返回生效 schema 与生成的 prompt；本地冒烟确认响应字段完整。[Req: 会话属性 schema 必须可由管理端配置]

## 2. 抽取器与写入校验

- [x] 2.1 抽出共享 JSON 解析工具与敏感值判断，供抽取器与长期记忆复用；单测覆盖围栏、前后文字、非 JSON。[Req: 会话属性写入必须经 schema 校验且可解释]
- [x] 2.2 实现 `session-attribute-extractor.ts`：开关/注入前置、2500ms 超时、maxTokens 256、宽容解析、按 `valueType` 归一化（中文数字/千分位/k/千/w/万）、与确定性抽取取并集、失败分类回退；mock LLM 单测覆盖合法、英文、取消、未注册键、敏感值、超时、解析失败、开关关闭、注入命中、同键优先级。[Req: 会话属性必须由模型按 schema 抽取｜LLM 抽取失败必须回退到确定性抽取]
- [x] 2.3 `context-state-utils.ts` 的 `updateContextState` 接受候选与 schema，写入前执行键白名单、值类型、长度、控制字符、敏感值、工具键冲突校验；`slot-schema.ts` 的会话键集合改为按生效 schema 派生；单测覆盖未注册键丢弃、非数字拒绝、工具键保留、并发覆盖收敛。[Req: 会话属性写入必须经 schema 校验且可解释｜会话事实必须与工具事实隔离]

## 3. 编排、流隔离与可观测

- [x] 3.1 `llm-factory.ts` 支持 `maxTokens`（online 与 local 两条路径），不传时行为不变；单测或类型检查确认既有调用不受影响。
- [x] 3.2 `orchestrator.node.ts` 取得用户输入后并行启动属性抽取：同步基线用于早退判断，早退分支 return 前 await，主路径在 RAG 预取后 await，四条回答路径复用同一状态；单测覆盖同轮可见、早退路径、抽取失败不阻塞。[Req: 会话属性必须由模型按 schema 抽取]
- [x] 3.3 `ai-stream.handler.ts` 在 `on_chat_model_stream` 按 `tags` 过滤 `attribute-extraction`，`on_chat_model_end` 保持记账；单测验证用户流无抽取 token 且 usage 照常增加。[Req: LLM 抽取必须与用户可见流隔离且计入用量]
- [x] 3.4 `metrics.ts` 新增 `ai_session_attribute_llm_total{result}` 与延迟指标，扩展既有会话事实指标；日志只含键名、来源、原因、延迟、计数；单测或断言验证无值泄漏。[Req: 会话事实必须可观测且不泄值]

## 4. 管理端配置与会话调试

- [x] 4.1 `apps/admin-next/src/type/types.ts` 同步 `json` 值类型与 `session` 分组；`api/index.ts` 增加 `getSessionAttributePreview()`；类型检查通过。
- [x] 4.2 `ai-config-labels.ts` 增加「会话属性」分组与顺序，`formatAiConfigValue` 支持数组/对象展示；单测覆盖格式化。
- [x] 4.3 新增 `AiSessionAttributeEditor`：表格增删排序、客户端预校验（重复键/工具键/空值/超长）、抽取指令预览、CAS 保存与 409 刷新；`ai-ops/config/page.tsx` 对 `json` 类型路由到该编辑器；vitest 覆盖增删、校验、保存 payload 与 409。[Req: 会话属性 schema 必须可由管理端配置]
- [x] 4.4 `AiConfigEditDrawer` 对 `json` 类型只读兜底，`AiConfigVersionDrawer` 复用数组/对象格式化；单测覆盖历史版本展示与回滚入口。[Req: 会话属性 schema 必须可由管理端配置]
- [x] 4.5 上下文调试按生效 schema 与工具事实键计算来源分类，旧内置键归「其他」，前端只渲染；后端与前端单测覆盖 schema 变更后分类跟随、旧快照回退、只读约束。[Req: 上下文槽位必须按来源只读分类]

## 5. 评测、验收与收口

- [x] 5.1 `qa/scripts/long-conversation.mjs` 用真实属性探针替换礼物三键（`budget` / `recipient` / `deadline` / `refundReason` / `withdrawAmount` / `withdrawChannel`），报告新增 `summary.sessionAttributes` 且只写布尔、键名、来源；`qa/README.md` 同步更新；`--dry-run` 通过。
- [x] 5.2 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与全部目标单测，结果 0 错误、全 PASS。
- [x] 5.3 管理端运行 `tsc --noEmit` 与 vitest，全 PASS。
- [x] 5.4 本地配置接口冒烟：读取默认 schema、合法写入产生 v1、重复键/工具键/21 项返回 400、并发写入 409、回滚产生新版本、`switches.sessionAttributeLlm` 关闭后不调用模型。
- [x] 5.5 低谷时段跑 main 与 acceptance 评测（先 dry-run），确认新属性探针命中、既有记忆/摘要/泄漏/任务链门槛不退化，报告不含属性值。
- [x] 5.6 运行 `openspec validate ai-session-attributes --strict` 通过。

## Workflow follow-up

- 评审与验证通过后归档该 change，并同步 delta 到主 spec。
