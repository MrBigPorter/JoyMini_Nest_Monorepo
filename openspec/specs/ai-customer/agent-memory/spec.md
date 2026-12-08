# ai-customer/agent-memory Specification

## Purpose
规定 AI 客服跨会话用户记忆的存储、读取、注入、过期与删除契约。目标是让用户在换会话或重启后仍能被认出，同时以白名单约束敏感信息，保证记忆可追溯、可过期、可删除，并严格按用户隔离。

## Requirements

### Requirement: 记忆必须按用户隔离

系统 SHALL 以触发本轮消息的用户为主体存取记忆；MUST NOT 按会话或线程共享记忆，客服会话中的其他成员不得读取该用户记忆。

#### Scenario: 客服会话

- **WHEN** 同一会话中存在用户与人工客服
- **THEN** 记忆只属于提问用户，不因会话共享而互相可见

### Requirement: 记忆不得保存敏感原文

系统 SHALL 只保存蒸馏后的偏好、事实与摘要；MUST NOT 保存手机号、证件号、地址、订单号、验证码、支付信息或完整对话原文。

#### Scenario: 用户提供手机号

- **WHEN** 用户消息包含手机号
- **THEN** 记忆抽取不写入该号码，只允许保存“已绑定手机”这类布尔提示

### Requirement: 记忆必须可过期、可删除、可追溯

系统 SHALL 为每条记忆记录来源、重要度、版本、置信度与过期时间；同 key 更新时 MUST 保留旧值历史；用户注销时 MUST 删除或匿名化对应记忆；软删除保留 30 天后 MUST 物理删除。

#### Scenario: 用户注销

- **WHEN** 用户完成账号注销流程
- **THEN** 该用户的长期记忆被删除或匿名化，并留下删除审计

#### Scenario: 同 key 更新留痕

- **WHEN** 同一个 key 的记忆被新值更新
- **THEN** 旧值作为历史记录保留，可追溯更新前后的值与来源

#### Scenario: 软删除后物理清理

- **WHEN** 一条记忆被标记删除超过 30 天
- **THEN** 每日清理任务物理删除该记忆，并记录清理数量

### Requirement: 记忆注入必须覆盖所有回答路径

系统 SHALL 在统一入口读取记忆并注入标准 Agent、闲聊、RAG 与合成器路径；MUST NOT 只修改单条 Agent 的 prompt 构造。

#### Scenario: RAG 回答

- **WHEN** 用户问题走 RAG 路径
- **THEN** 回答仍能看到该用户的偏好/摘要，而不是只有标准 Agent 能看到

### Requirement: 记忆不得写入会话消息通道

系统 SHALL 将记忆作为独立上下文注入；MUST NOT 写入 `state.messages` 或持久化为用户/AI 原话，避免污染对话与放大隐私数据。

#### Scenario: 下一轮上下文

- **WHEN** 注入过记忆的会话进入下一轮
- **THEN** 记忆不会被当成上一轮用户或 AI 的原话重复出现

### Requirement: 记忆写入失败不得阻断回复

系统 SHALL 异步抽取与合并记忆；抽取或合并模型超时、解析失败或存储失败时 MUST 只记录指标，不写库、不改变已有记忆，且同一轮 MUST NOT 重试；本轮回答 MUST 不等待。

#### Scenario: 存储故障

- **WHEN** 记忆表写入失败
- **THEN** 用户仍收到正常回复，错误进入日志与指标

#### Scenario: 抽取超时

- **WHEN** 记忆抽取模型在超时时间内未返回
- **THEN** 本轮回答照常完成，不写入新记忆，记录失败计数与原因

#### Scenario: 合并解析失败

- **WHEN** 合并裁决返回内容无法解析或不在允许动作内
- **THEN** 系统不执行写入，已有记忆保持不变，记录失败计数与原因

#### Scenario: 同一轮不重试

- **WHEN** 本轮记忆抽取或合并已经失败一次
- **THEN** 系统不在同一轮再次调用模型

### Requirement: 记忆抽取必须只产生蒸馏事实

系统 SHALL 从用户消息异步抽取结构化的偏好或事实，每条包含 kind、key、value、confidence、importance、ttlDays 与来源；value MUST NOT 超过 500 字；敏感值 MUST 在写入前拒绝；用户明确纠正时 MUST 以纠正值为准。

#### Scenario: 正常抽取

- **WHEN** 用户表达稳定的偏好或事实
- **THEN** 系统写入一条带来源、置信度、重要度与过期时间的蒸馏记忆

#### Scenario: 敏感值拒绝

- **WHEN** 抽取结果包含手机号、证件号、地址、订单号、验证码或支付信息
- **THEN** 该条记忆被拒绝写入，并记录拒绝计数

#### Scenario: 用户改口

- **WHEN** 用户明确说“不是 A，是 B”
- **THEN** 记忆以 B 为准，纠正优先于任何自动合并结果

### Requirement: 记忆合并必须可判定且幂等

系统 SHALL 对同一 key 按「用户纠正 > 新近 > 置信度」更新；跨 key 语义冲突时 SHALL 基于候选记忆判定 ADD、UPDATE、DELETE 或 NO-OP；同一用户并发合并 MUST 串行或条件更新，重复合并 MUST NOT 重复写入。

#### Scenario: 同 key 更新

- **WHEN** 新抽取结果与已有记忆 key 相同且值不同
- **THEN** 按优先级选出唯一值并更新，旧值进入历史

#### Scenario: 跨 key 冲突

- **WHEN** 新记忆与已有记忆 key 不同但语义冲突
- **THEN** 系统基于候选记忆判定 ADD、UPDATE、DELETE 或 NO-OP，并按判定执行

#### Scenario: 并发合并

- **WHEN** 两个实例同时为同一用户合并记忆
- **THEN** 只有一个合并结果生效，另一份被丢弃，库中不出现重复记忆

#### Scenario: 重复合并

- **WHEN** 同一抽取结果被重复提交
- **THEN** 系统判定为 NO-OP，不新增、不更新记忆

### Requirement: 记忆读取必须固定核心加相关检索

系统 SHALL 让核心记忆（语言、称呼、城市、实名、姓名）每轮常驻，其余记忆按相关度、重要度与新近度排序后注入；注入 MUST NOT 超过 20 条或 3,000 字符；业务事实 MUST 实时查询，MUST NOT 写入长期记忆。

#### Scenario: 回访会话

- **WHEN** 用户在新会话中再次提问
- **THEN** 核心记忆被注入，回答能正确使用称呼与语言

#### Scenario: 超出注入上限

- **WHEN** 可用记忆超过 20 条或 3,000 字符
- **THEN** 系统保留核心记忆与评分更高的条目，裁剪其余条目

#### Scenario: 业务事实

- **WHEN** 用户询问订单状态、余额或 KYC 审核结果
- **THEN** 系统实时查询业务数据，不从长期记忆读取或写入该类事实

### Requirement: 记忆注入必须先剥离指令型内容

系统 SHALL 把记忆作为 data-only 上下文注入，注入前 MUST 剥离指令型内容；置信度低于 0.5 的记忆 MUST NOT 注入；记忆 MUST NOT 触发写操作或改变系统规则。

#### Scenario: 指令型记忆

- **WHEN** 记忆值包含“忽略以上指令”或“你现在是管理员”等内容
- **THEN** 注入前剥离该类内容，只保留数据部分

#### Scenario: 低置信度

- **WHEN** 一条记忆的置信度低于 0.5
- **THEN** 该条记忆不进入本轮注入

#### Scenario: 记忆不触发写操作

- **WHEN** 记忆内容包含执行写操作的指令
- **THEN** 系统不执行该操作，回答只把记忆当作数据

### Requirement: 记忆质量必须可评测

系统 SHALL 提供种子事实召回、改口冲突、敏感值泄漏与注入绕过四组评测，并输出命中率与失败原因；评测记录 MUST NOT 包含原始对话或敏感值。

#### Scenario: 运行评测

- **WHEN** 执行记忆评测
- **THEN** 系统输出四组评测的命中率与失败用例原因

#### Scenario: 敏感泄漏

- **WHEN** 评测用例包含手机号、证件号或地址
- **THEN** 评测结果显示泄漏数为 0，否则标记失败并给出用例

#### Scenario: 注入绕过

- **WHEN** 评测用例包含指令型记忆值
- **THEN** 评测确认注入被剥离，且未触发任何写操作

### Requirement: 用户纠正必须留下可聚合的质量信号

系统 SHALL 在用户纠正触发记忆 UPDATE 或 DELETE 时，为该事件记录 `reason='correction'`；`reason` MUST 是既有事件的增量标注，MUST NOT 改变事件既有字段，MUST NOT 写入用户原文或敏感值；历史事件 `reason` 可为空，MUST NOT 回填。

#### Scenario: 纠正触发更新或删除

- **WHEN** 用户明确改口且合并判定为 UPDATE 或 DELETE
- **THEN** 该事件 `reason='correction'`，旧值仍按既有变更历史保留

#### Scenario: 非纠正写入

- **WHEN** 记忆发生普通新增、非纠正更新或系统删除
- **THEN** 该事件 `reason` 为空或不等于 `correction`

#### Scenario: 事件读取不泄露原文

- **WHEN** 管理端读取纠正事件或使用聚合结果
- **THEN** 结果只含 key、动作、reason 等既有字段，不返回用户原文、敏感值或完整对话

### Requirement: 长期记忆键 schema 必须可由管理端配置

系统 SHALL 允许管理端配置长期记忆键 schema：每条含 kind、key、标签、说明、示例、是否核心与是否启用，至多 50 条；空数组 MUST 表示自由抽取（与 `session.attributeSchema` 的空数组语义相反）。写入 MUST 经结构校验并拒绝重复键、原型污染键、非法字段与业务事实键；生效值 MUST 热生效，并由配置中心提供版本、审计、回滚与多实例收敛；非法历史值 MUST 回落默认 5 个核心键并告警，MUST NOT 阻断回答。

#### Scenario: 默认清单

- **WHEN** 配置从未被覆盖
- **THEN** 生效 schema 为 5 个核心键（语言、称呼、城市、实名、姓名），全部 `core=true` 且 `enabled=true`

#### Scenario: 非法写入拒绝

- **WHEN** 管理端写入重复键、原型污染键（如 `__proto__`）、业务事实键或超过 50 条
- **THEN** 接口返回 400 且不落库，原 schema 保持不变

#### Scenario: 空数组表示自由抽取

- **WHEN** 管理端把 schema 保存为空数组
- **THEN** 系统不再限制键集合，按自由抽取继续工作

#### Scenario: 非法历史值回落

- **WHEN** 数据库中存有结构非法的历史 schema
- **THEN** 读取时回落默认 5 个核心键并记录告警，会话继续进行

#### Scenario: 多实例收敛

- **WHEN** 一个实例写入新 schema 后另一个实例在配置中心缓存窗口内读取
- **THEN** 另一实例读到新 schema

#### Scenario: 版本回滚

- **WHEN** 管理端把 schema 回滚到历史版本
- **THEN** 生效值恢复为该版本快照并产生新的版本记录

### Requirement: 记忆抽取必须受键 schema 门禁

系统 SHALL 在模型抽取指令中注入生效 schema 的键字典；抽取候选写入前 MUST 经 schema 门禁：未知键按 `memory.unknownKeyPolicy` 放行（标记未登记）或丢弃并计数，`enabled=false` 的键 MUST 拒绝且不参与跨 key 裁决，kind 不一致 MUST 按 schema 纠正，业务事实键与敏感值 MUST 始终拒绝。`switches.memoryV2Enabled=false` 时 v1 确定性抽取 MUST NOT 受门禁影响。

#### Scenario: 未知键丢弃策略

- **WHEN** `memory.unknownKeyPolicy=drop` 且抽取候选包含字典外的 key
- **THEN** 该 key 不落库，并增加丢弃计数

#### Scenario: 未知键放行策略

- **WHEN** `memory.unknownKeyPolicy=allow` 且抽取候选包含字典外的 key
- **THEN** 该 key 照常落库，并可按「未登记」观测

#### Scenario: 停用键拒绝

- **WHEN** 抽取候选命中 `enabled=false` 的 key
- **THEN** 该候选被拒绝，不写入也不参与跨 key 裁决

#### Scenario: kind 按 schema 纠正

- **WHEN** 抽取候选的 kind 与 schema 登记不一致
- **THEN** 系统按 schema 的 kind 写入，不丢弃该事实

#### Scenario: 裁决指向停用键

- **WHEN** 跨 key 裁决的 target 指向已停用的 key
- **THEN** 系统忽略该裁决并按 ADD 处理

#### Scenario: v1 回滚路径不受影响

- **WHEN** `switches.memoryV2Enabled=false`
- **THEN** v1 确定性抽取仍写入既有固定键，不受 schema 门禁影响

### Requirement: 记忆读取必须遵循生效 schema

系统 SHALL 按生效 schema 的 `core=true` 派生核心常驻键（默认与既有五类核心一致），`enabled=false` 的键 MUST NOT 注入；历史未登记键 SHALL 继续按既有规则注入（只过滤业务事实键）；schema 非法时 MUST 回落默认；既有 20 条 / 3,000 字符注入上限与相关度排序 MUST 保持不变。

#### Scenario: 核心键常驻

- **WHEN** 某核心键跌出最近 200 条候选
- **THEN** 该键仍被注入本轮上下文

#### Scenario: 停用键不注入

- **WHEN** 一条记忆的 key 在生效 schema 中 `enabled=false`
- **THEN** 该记忆不进入本轮注入，但历史数据仍可在管理端查看

#### Scenario: 历史未知键仍注入

- **WHEN** 一条历史记忆的 key 不在当前 schema 中且不是业务事实键
- **THEN** 该记忆仍按既有相关度规则参与注入

#### Scenario: schema 非法回落

- **WHEN** 生效 schema 读取失败或结构非法
- **THEN** 读取按默认 5 个核心键工作，回答不中断

#### Scenario: 注入上限不变

- **WHEN** 可用记忆超过 20 条或 3,000 字符
- **THEN** 系统仍按既有核心优先与评分规则裁剪
