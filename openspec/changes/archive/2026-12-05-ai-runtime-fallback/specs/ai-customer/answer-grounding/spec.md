# Spec Delta

## MODIFIED Requirements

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
