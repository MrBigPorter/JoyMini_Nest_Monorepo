# Spec Delta

## ADDED Requirements

### Requirement: 会话属性 schema 必须可由管理端配置

会话属性 schema 的键、标签、类别、值类型、说明与示例 MUST 可在管理端查看与编辑；写入 MUST 经结构校验、并发版本控制、版本记录与审计；修改 MUST 热生效并在多实例缓存窗口内收敛；非法历史值 MUST 回落代码默认并告警，MUST NOT 打断会话。schema 至多 20 条，空数组合法并表示停止抽取。

#### Scenario: 新增属性热生效
- **WHEN** 管理员在管理端新增属性 `deadline`
- **THEN** 后续轮次的抽取指令自动包含该属性，无需发版或重启

#### Scenario: 非法写入拒绝
- **WHEN** 管理员写入重复键、与工具事实键同名的键或超过 20 条属性
- **THEN** 接口返回 400 且不落库，原 schema 保持不变

#### Scenario: 并发保存
- **WHEN** 两个管理员基于同一版本并发保存 schema
- **THEN** 后写者收到 409 冲突，不覆盖先写者的结果

#### Scenario: 多实例收敛
- **WHEN** 一个实例写入新 schema 后另一个实例在缓存窗口内读取
- **THEN** 另一实例读到新 schema

#### Scenario: 恢复默认
- **WHEN** 管理员把 schema 恢复默认
- **THEN** 生效值回到代码默认清单并产生新版本记录

#### Scenario: 非法历史值回落
- **WHEN** 数据库中存有结构非法的历史 schema
- **THEN** 读取时回落代码默认并记录告警，会话继续进行

#### Scenario: 只读角色
- **WHEN** 只有查看权限的管理员尝试保存 schema
- **THEN** 页面禁用保存且后端拒绝写入

### Requirement: 会话属性必须由模型按 schema 抽取

系统 SHALL 按当前生效 schema 用模型从用户本轮陈述中抽取会话属性；只抽用户明确陈述且后续可能复用的属性；MUST 覆盖中英文口语表达；问句与纯否定 MUST NOT 抽取；「不是 A，是 B」SHALL 取 B；用户显式取消时 SHALL 删除对应键；数值属性 SHALL 归一化为数字。

#### Scenario: 中文口语
- **WHEN** 用户说「我预算 800 左右」
- **THEN** 槽位 `budget` 为 800

#### Scenario: 英文口语
- **WHEN** 用户说 "my budget is around 800"
- **THEN** 槽位 `budget` 为 800

#### Scenario: 售后原因
- **WHEN** 用户说「收到是破的」
- **THEN** 槽位 `refundReason` 记录破损语义

#### Scenario: 问句不抽取
- **WHEN** 用户说「预算是多少？」
- **THEN** 系统不写入任何属性

#### Scenario: 管理端删除属性后不再写入
- **WHEN** 管理端从 schema 删除 `deadline`
- **THEN** 后续轮次不再写入 `deadline`

#### Scenario: 数值属性只接受数字
- **WHEN** 抽取候选把 `valueType=number` 的属性填成非数字文本
- **THEN** 系统拒绝该候选并计数

#### Scenario: 与确定性抽取取并集
- **WHEN** 模型漏抽某属性而确定性规则命中同一属性
- **THEN** 系统仍写入该属性；同键冲突时以模型值为准

### Requirement: LLM 抽取失败必须回退到确定性抽取

开关关闭、超时、解析失败、模型错误、输出非法或注入检测命中时，系统 MUST 回退到代码内确定性抽取并继续本轮回答；MUST NOT 因抽取失败阻塞回答、抛出错误或在同一轮重试；回退 MUST 带原因可观测地记录。

#### Scenario: 抽取超时
- **WHEN** 模型抽取超过硬超时仍未返回
- **THEN** 本轮按确定性规则落属性并继续回答

#### Scenario: 开关关闭
- **WHEN** 管理端关闭会话属性模型抽取开关
- **THEN** 系统不调用模型，只走确定性抽取

#### Scenario: 注入命中
- **WHEN** 用户输入命中注入检测
- **THEN** 系统不调用模型抽取，只用确定性抽取

#### Scenario: 解析失败
- **WHEN** 模型返回内容不是合法 JSON 结构
- **THEN** 系统丢弃模型结果并回退确定性抽取

#### Scenario: 不阻塞回答
- **WHEN** 抽取失败发生在本轮任何回答路径
- **THEN** 本轮回答正常返回，额外延迟不超过硬超时

### Requirement: LLM 抽取必须与用户可见流隔离且计入用量

抽取模型的输出 token MUST NOT 推送给用户可见流；抽取调用 MUST 计入模型用量与成本配额；同一轮 MUST 至多调用一次抽取模型。

#### Scenario: 流隔离
- **WHEN** 抽取调用产生流式事件
- **THEN** 用户 SSE 流中不出现抽取的 token 或内容

#### Scenario: 用量计入
- **WHEN** 抽取调用结束
- **THEN** 模型 token 计数与成本照常增加

#### Scenario: 每轮至多一次
- **WHEN** 同一轮已经发起过抽取调用
- **THEN** 系统不再发起第二次抽取调用

## MODIFIED Requirements

### Requirement: 会话属性写入必须经 schema 校验且可解释

会话属性候选可来自模型抽取或确定性抽取；无论来源，写入槽位前 MUST 经当前生效 schema 校验：键必须在 schema 内，值类型必须匹配，文本不超过该属性长度上限并清洗控制字符，敏感值必须拒绝，与工具事实键同名必须拒绝。结果 MUST 可解释，记录键名、来源与原因，MUST NOT 记录属性值或用户原文。

#### Scenario: 陈述句写入
- **WHEN** 用户说「我预算 800 左右」
- **THEN** 槽位 `budget` 的值为 800，记录来源与键名

#### Scenario: 问句不写入
- **WHEN** 用户说「预算是多少？」
- **THEN** 系统不写入任何会话属性键

#### Scenario: 纯否定不写入
- **WHEN** 用户说「我不需要退款」
- **THEN** 系统不写入 `refundReason`

#### Scenario: 否定后纠正取新值
- **WHEN** 用户说「预算不是 500，是 800」
- **THEN** 槽位 `budget` 的值为 800

#### Scenario: 数字归一化
- **WHEN** 用户说「预算三千五」
- **THEN** 槽位 `budget` 为等值数字表示（如 3500）

#### Scenario: 收礼人误报
- **WHEN** 用户说「送快递的到了」
- **THEN** 系统不写入 `recipient`

#### Scenario: 收礼人正常抽取
- **WHEN** 用户说「送给妈妈」
- **THEN** 槽位 `recipient` 的值为妈妈

#### Scenario: 超长与控制字符
- **WHEN** 候选值超过该属性长度上限或包含换行、控制字符
- **THEN** 系统截断到上限以内并清洗后再写入

#### Scenario: 显式取消
- **WHEN** 用户说「不要这个预算了」
- **THEN** 槽位 `budget` 被删除

#### Scenario: 未注册键丢弃
- **WHEN** 候选包含当前 schema 中不存在的键
- **THEN** 系统丢弃该键并增加丢弃计数

#### Scenario: 敏感值拒绝
- **WHEN** 候选值包含身份证号、银行卡号或密码等敏感内容
- **THEN** 系统拒绝写入该属性并计数

### Requirement: 会话事实必须与工具事实隔离

系统 SHALL 用当前生效 schema 的键白名单与固定工具事实键区分会话属性与工具事实；schema 校验 MUST 拒绝与工具事实键同名的属性定义；写会话属性 MUST NOT 覆盖同名工具事实；同名冲突时 SHALL 保留工具值并增加冲突计数，冲突计数 MUST NOT 包含槽位值。

#### Scenario: 不同键共存
- **WHEN** 上一轮已有工具事实 `walletBalance`，本轮抽到 `budget`
- **THEN** 两个键同时存在，`walletBalance` 原样保留

#### Scenario: 同名冲突保留工具值
- **WHEN** 用户值命中工具事实键
- **THEN** 系统丢弃用户值、保留工具值，并将冲突计数加一

#### Scenario: 白名单外不写入
- **WHEN** 抽取结果包含当前 schema 以外的键
- **THEN** 系统不把该键写入槽位

#### Scenario: 管理端拒绝工具键
- **WHEN** 管理员把 `walletBalance` 加入会话属性 schema
- **THEN** 写入返回 400 且不落库

### Requirement: 会话事实必须可观测且不泄值

系统 SHALL 在每轮记录会话属性的 schema 来源、抽取来源、原因、延迟、抽取键数，以及丢弃、截断、冲突计数；指标 MUST 可按时间聚合，MUST NOT 记录属性值或用户原文。

#### Scenario: 正常轮次
- **WHEN** 一轮回答完成抽取
- **THEN** 系统产生一条包含键数、来源与延迟的结构化记录

#### Scenario: 回退可观测
- **WHEN** 本轮因超时、解析失败或开关关闭回退到确定性抽取
- **THEN** 记录写明回退原因与延迟

#### Scenario: 指标隐私
- **WHEN** 系统写入任何会话属性指标或日志
- **THEN** 记录只包含键名、计数、来源与枚举，不包含属性值或用户原文

## RENAMED Requirements

- FROM: `### Requirement: 会话事实抽取必须确定性且可解释`
- TO: `### Requirement: 会话属性写入必须经 schema 校验且可解释`
