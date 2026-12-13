# ai-customer/answer-grounding Specification

## Purpose

规定一条 AI 客服回复在什么条件下才允许作为事实答复发布、依据来源如何分型记录，以及没有任何依据时如何降级，确保每条业务事实都能追溯到知识库或工具结果。

## Requirements

### Requirement: 事实性回答必须有可追溯的依据

系统 SHALL 在发布业务或知识类回复前确认至少存在一项依据：知识库检索结果（下发的 sources）或工具执行结果。两项都为空时 MUST NOT 把回复作为事实答复发布。

依据门禁 SHALL 支持 `off`、`shadow`、`enforce` 三种模式，默认 MUST 为 `shadow`：`shadow` 只把「本应拦截」写入该轮记录，MUST NOT 改变回复；`enforce` 才执行拦截并降级；`off` 不运行门禁。模式 MUST 可通过服务端配置切换且可回退，切换 MUST NOT 改变依据分型口径；非法模式值 MUST 回落为 `shadow` 并告警。

#### Scenario: 有知识库依据

- **WHEN** 回复携带至少一条知识库 sources
- **THEN** 系统允许发布，并将该轮依据分型记为 `kb`

#### Scenario: 只有工具依据

- **WHEN** 回复没有知识库 sources，但本轮执行过至少一个返回结果的工具（余额、订单、KYC 状态等）
- **THEN** 系统允许发布，并将该轮依据分型记为 `tool`

#### Scenario: 没有任何依据

- **WHEN** 回复既没有知识库 sources，也没有任何工具结果
- **THEN** 系统 MUST NOT 把该回复作为事实答复发布

#### Scenario: shadow 模式只记录不拦截

- **WHEN** 门禁为 `shadow` 且出现无依据的业务回答
- **THEN** 回复照常发布，该轮记录中标记「本应拦截」，用户收到的内容不变

#### Scenario: enforce 模式执行拦截

- **WHEN** 门禁为 `enforce` 且出现无依据的业务回答
- **THEN** 系统降级为澄清追问或转人工，不发布新的事实断言

#### Scenario: 切回 shadow 立即恢复

- **WHEN** 运行中的门禁从 `enforce` 切回 `shadow`
- **THEN** 从下一轮起不再改变回复，无需回滚代码

#### Scenario: 非法模式值

- **WHEN** 门禁配置为无法识别的值
- **THEN** 系统回落为 `shadow` 并告警，MUST NOT 按 `enforce` 执行

### Requirement: 无依据回复必须降级而不是断言

无依据时系统 SHALL 改为澄清追问或转人工话术；降级后的回复 MUST NOT 包含新的业务事实（金额、时效、规则、状态），且 MUST 与模型失败话术可区分。

#### Scenario: 政策问题无依据

- **WHEN** 用户询问退款时效，而本轮既未检索到知识库内容也未调用工具
- **THEN** 回复改为追问或转人工提示，不给出具体天数

#### Scenario: 澄清追问不受影响

- **WHEN** 回复本身是向用户追问缺失信息（例如询问订单号）且未断言任何业务事实
- **THEN** 系统允许发布该追问，不触发降级

#### Scenario: 不含事实断言的流程性回复不受影响

- **WHEN** 回复既没有知识库 sources 也没有工具结果，但内容不含金额、时效、规则、状态类事实断言（例如动作流中请用户补充信息、或告知正在处理的流程性文字）
- **THEN** 系统允许发布该回复，MUST NOT 因缺少依据转人工；若该轮出现「已提交/已领取」类完成语，仍由既有完成语守卫处理

### Requirement: 依据门禁只作用于业务与知识类意图

系统 SHALL 只对业务域与知识库意图施加依据门禁；寒暄、助手自述等通用对话 MUST NOT 因缺少依据被降级。

#### Scenario: 寒暄

- **WHEN** 用户发送问候语，回复为通用对话
- **THEN** 该回复不因缺少知识库 sources 被降级

#### Scenario: 业务域问题

- **WHEN** 用户询问订单、钱包、优惠券、商品、KYC、抽奖或知识库相关问题
- **THEN** 该回复受依据门禁约束

### Requirement: 每轮回复必须记录依据分型

系统 SHALL 为每条 AI 回复记录依据分型，取值为 `kb`、`tool`、`none`、`fallback` 之一，并写入该轮观测记录的 metadata。分型优先级 MUST 固定为 `fallback` > `tool` > `kb` > `none`，MUST NOT 因统计方便临时改变。

#### Scenario: 记录分型

- **WHEN** 一轮回复完成，系统写入观测记录
- **THEN** metadata 中包含 `grounding` 字段，且取值属于四个固定分型

#### Scenario: 工具与知识库同时存在

- **WHEN** 同一轮回复既有知识库 sources 又有工具结果
- **THEN** 依据分型记为 `tool`，与既有评测口径保持一致

#### Scenario: 兜底话术优先

- **WHEN** 回复内容命中固定兜底话术（离线转人工、AI 失败、配额上限）
- **THEN** 依据分型记为 `fallback`，不被记为 `kb` 或 `tool`

### Requirement: 知识兜底必须按依据分型采用

当主 Agent 没有可用的工具事实，或输出为拒绝、转人工等无信息话术时，最终合成 SHALL 采用本轮已检索的知识库内容，不得让该类回复原样下发。当用户请求的是动作且已有工具事实时，知识库内容 MUST 只作为追加依据，MUST NOT 覆盖或改写工具事实。知识库不可用时 MUST 按既有无依据规则降级，而不是补写无出处断言。

#### Scenario: 拒绝话术

- **WHEN** 主 Agent 回复「不在我的服务范围 / 请联系人工客服」，而本轮信息题已检索到知识库内容
- **THEN** 最终回复使用知识库内容作答，并下发命中来源

#### Scenario: 动作成功且有工具事实

- **WHEN** 本轮动作请求已由工具返回余额、订单或券状态等事实
- **THEN** 最终回复以工具事实为准，知识库内容只能作为补充说明

#### Scenario: 无工具依据的信息题

- **WHEN** 主 Agent 既没有工具事实，也没有可用的知识库候选
- **THEN** 系统按无依据规则降级或澄清，不补写政策断言
