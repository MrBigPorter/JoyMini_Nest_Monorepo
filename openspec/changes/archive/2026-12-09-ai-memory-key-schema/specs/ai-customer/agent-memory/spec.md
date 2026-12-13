# Spec Delta

## ADDED Requirements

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
