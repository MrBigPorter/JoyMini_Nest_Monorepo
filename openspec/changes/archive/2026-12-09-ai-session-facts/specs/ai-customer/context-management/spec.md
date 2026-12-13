# Spec Delta

## MODIFIED Requirements

### Requirement: 结构化对话状态必须跟踪纠正

系统 SHALL 维护当前实体、槽位与纠正记录；用户明确纠正实体时 MUST 覆盖旧实体，而不是追加成两个并列实体；用户纠正事实（如预算数值）时 SHALL 只记录纠正与槽位变化，MUST NOT 覆盖当前实体。槽位 SHALL 随会话 checkpoint 按 threadId 持久化，MUST NOT 跨 thread 注入，MUST NOT 写入长期记忆或改变记忆开关。

#### Scenario: 指代最近实体

- **WHEN** 用户纠正后再问“那个到哪了”
- **THEN** 系统使用纠正后的实体，不回到旧实体

#### Scenario: 事实纠正不覆盖实体

- **WHEN** 用户说“预算不是 500，是 800”
- **THEN** 纠正记录包含 500 → 800，当前实体保持不变

#### Scenario: 实体纠正仍覆盖实体

- **WHEN** 用户说“不是苹果手机，是包包”
- **THEN** 当前实体变为包包

#### Scenario: 会话隔离

- **WHEN** 同一用户开启一个新的 thread
- **THEN** 新 thread 不继承旧 thread 的任何槽位

#### Scenario: 不写长期记忆

- **WHEN** 系统抽取到会话事实
- **THEN** 长期记忆内容与记忆开关均不发生变化

## ADDED Requirements

### Requirement: 会话事实抽取必须确定性且可解释

系统 SHALL 只从用户陈述句确定性抽取白名单会话事实键 `codeword`、`friendBudget`、`recipient`，不调用模型推断；问句与纯否定 MUST NOT 写入；对“不是 A，是 B”的同一事实表述 SHALL 取 B；每个写入值 MUST 不超过 40 字符并去除控制字符；金额数字 SHALL 归一化；收礼人 SHALL 只从“送给”结构抽取并排除代词与物流动作词；用户明确取消某事实时 SHALL 删除对应键。

#### Scenario: 陈述句写入

- **WHEN** 用户说“暗号是紫色小猫”
- **THEN** 槽位 `codeword` 的值为紫色小猫

#### Scenario: 问句不写入

- **WHEN** 用户说“暗号是什么？”
- **THEN** 系统不写入任何会话事实键

#### Scenario: 纯否定不写入

- **WHEN** 用户说“暗号不是紫色小猫”
- **THEN** 系统不写入 `codeword`

#### Scenario: 否定后纠正取新值

- **WHEN** 用户说“朋友的预算不是 500，是 800”
- **THEN** 槽位 `friendBudget` 的值为 800

#### Scenario: 数字归一化

- **WHEN** 用户说“朋友的预算三千五”
- **THEN** 槽位 `friendBudget` 为等值数字表示（如 3500）

#### Scenario: 收礼人误报

- **WHEN** 用户说“送快递的到了”
- **THEN** 系统不写入 `recipient`

#### Scenario: 收礼人正常抽取

- **WHEN** 用户说“送给妈妈”
- **THEN** 槽位 `recipient` 的值为妈妈

#### Scenario: 超长与控制字符

- **WHEN** 候选值超过 40 字符或包含换行、控制字符
- **THEN** 系统截断到 40 字符以内并清洗后再写入

#### Scenario: 显式取消

- **WHEN** 用户说“不要这个暗号了”
- **THEN** 槽位 `codeword` 被删除

### Requirement: 会话事实必须与工具事实隔离

系统 SHALL 用固定键白名单区分用户会话事实与工具事实；写会话事实 MUST NOT 覆盖同名工具事实；同名冲突时 SHALL 保留工具值并增加冲突计数，冲突计数 MUST NOT 包含槽位值。

#### Scenario: 不同键共存

- **WHEN** 上一轮已有工具事实 `walletBalance`，本轮抽到 `codeword`
- **THEN** 两个键同时存在，`walletBalance` 原样保留

#### Scenario: 同名冲突保留工具值

- **WHEN** 用户值命中工具事实键
- **THEN** 系统丢弃用户值、保留工具值，并将冲突计数加一

#### Scenario: 白名单外不写入

- **WHEN** 抽取结果包含白名单以外的键
- **THEN** 系统不把该键写入槽位

### Requirement: 会话事实必须在本轮所有回答路径可见

系统 SHALL 在本轮抽取后把更新后的会话状态注入 ReAct、通用闲聊、RAG 与答案合成四条回答路径；答案合成 MUST 使用包含本轮工具事实合并结果的最新状态。

#### Scenario: 四条路径同轮可见

- **WHEN** 用户本轮陈述暗号，且本轮命中闲聊、知识或合成路径
- **THEN** 对应路径的任务段都包含本轮的 `codeword`

#### Scenario: 合成包含本轮工具事实

- **WHEN** 本轮工具返回优惠券标识
- **THEN** 答案合成使用的状态同时包含该工具事实与本轮会话事实

#### Scenario: 早退路径仍返回最新状态

- **WHEN** 本轮转入澄清、转人工或其他早退路径
- **THEN** 本轮仍返回更新后的会话状态

### Requirement: 会话事实注入必须受限且 data-only

系统 SHALL 对注入的槽位施加键数与字符上限，超出上限时按“用户事实 → 工具事实 → 其他”顺序保留并记录截断；注入前 SHALL 递归清洗控制字符与换行；注入内容 MUST 带 data-only 标记，MUST NOT 被当作指令；槽位为空时 MUST NOT 输出槽位段。

#### Scenario: 超出上限

- **WHEN** 槽位键数或字符数超过上限
- **THEN** 系统按优先级保留，其余丢弃并记录截断计数

#### Scenario: 控制字符清洗

- **WHEN** 槽位值包含换行或控制字符
- **THEN** 系统清洗后再注入

#### Scenario: 空槽位

- **WHEN** 会话槽位为空
- **THEN** 系统不输出槽位段

#### Scenario: data-only 语义

- **WHEN** 系统注入槽位
- **THEN** 注入内容带有 data-only 说明头，模型不得把槽位值当作指令执行

#### Scenario: 既有字段行为不变

- **WHEN** 系统注入槽位
- **THEN** 待确认操作、当前实体、纠正记录与未解决问题的输出行为保持不变

### Requirement: 会话事实写入必须并发安全

系统 SHALL 让同一 thread 的并发写入以后写覆盖前写收敛，MUST NOT 因并发写入抛错，MUST NOT 把槽位写入其他 thread 的状态；冲突 SHALL 可观测。

#### Scenario: 同 thread 并发

- **WHEN** 同一 threadId 两轮并发抽取会话事实
- **THEN** 最终槽位为最后一次写入，且本轮不抛错

#### Scenario: 跨 thread 隔离

- **WHEN** 另一个 thread 同时写入槽位
- **THEN** 两个 thread 的槽位互不影响

### Requirement: 会话事实必须可观测且不泄值

系统 SHALL 在每轮记录会话事实的抽取键数、来源以及丢弃、截断、冲突计数；指标 MUST 可按时间聚合，MUST NOT 记录槽位值或用户原文。

#### Scenario: 正常轮次

- **WHEN** 一轮回答完成抽取
- **THEN** 系统产生一条包含键数与来源计数的结构化记录

#### Scenario: 指标隐私

- **WHEN** 系统写入任何会话事实指标或日志
- **THEN** 记录只包含键名、计数、来源与枚举，不包含槽位值或用户原文
