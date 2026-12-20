# Spec Delta

## MODIFIED Requirements

### Requirement: 答案准确率必须以预期答案为参照

知识库文档 SHALL 是答案事实支持核验的唯一权威。每条知识用例的判分范围 SHALL 仅来自结构化 `requiredFacts` 中 `essentiality=must_have` 的事实；`supporting` 事实仅作覆盖诊断，`expectedAnswer` 仅作展示与参考，均 MUST NOT 扩大或缩小判分范围。判官 SHALL 获得带角色标注的输入：问题、回答、带等级的契约必答事实、golden 文档 chunk 与回答引用 chunk，且角色 MUST 可区分。日志或预期答案与知识库冲突时 MUST 以知识库为准，并将参考标记为待修。`requiredFacts` 未登记或契约版本不兼容时 MUST 标为 `missing_reference`，不进入准确率分母并单列。忠实度判定 SHALL 只使用回答本轮实际引用的 chunk，MUST NOT 与正确性证据混用。契约必答事实 SHALL 随数据集快照保存版本与哈希，跨运行比较 MUST 同源。

正确性判定 SHALL 输出以下分层结论之一：

- `complete`：回答覆盖全部 `must_have` 事实，且无矛盾、无无据断言；漏掉 `supporting` 事实 MUST 不影响该结论；
- `incomplete`：回答忠实且无矛盾，但漏掉至少一条有知识库支持的 `must_have` 事实，MUST 列出缺失事实标识；
- `incorrect`：回答与知识库矛盾，或包含知识库与引用来源均不支持的实质断言；
- `reference_gap`：`must_have` 事实在知识库中无出处，不产生回答对错判定，MUST 记录缺口事实标识与查过的文档/章节。

判官输出 SHALL 另含 `omittedSupportingFactIds`，列出未被回答覆盖的 `supporting` 事实标识，供诊断统计使用。

#### Scenario: 有预期答案时只给参照答案

- **WHEN** 调用方显式使用历史 `v5` 输入规范做对照，且用例登记了预期答案与回答
- **THEN** 判官输入 MUST 只含问题、回答与预期答案，MUST NOT 含任何知识文档正文或 chunk 列表

#### Scenario: 当前规范按角色提供证据

- **WHEN** 用例登记了契约 v2 必答事实与 golden 文档且回答完成
- **THEN** 判官输入 MUST 包含问题、回答、带 `essentiality` 的必答事实、golden 文档 chunk 与回答引用 chunk，且各证据角色 MUST 可区分

#### Scenario: 预期答案与知识库冲突以知识库为准

- **WHEN** golden 文档或引用文档的表述与预期答案冲突
- **THEN** 判官 MUST 以知识库为准判定回答，并 MUST 将参考标记为待修，MUST NOT 用预期答案推翻知识库

#### Scenario: 额外事实有证据支持

- **WHEN** 回答包含契约必答事实以外的额外事实，且该事实被 golden 文档或回答引用文档支持、不与知识库冲突
- **THEN** 该事实 MUST NOT 被判为不支持或幻觉

#### Scenario: 额外事实无证据支持

- **WHEN** 回答包含知识库与引用证据均不支持的实质断言
- **THEN** 判决 MUST 为 `incorrect`，并在 `unsupportedClaims` 中引用该断言

#### Scenario: 漏掉知识库可支持的事实

- **WHEN** 回答忠实且无矛盾，但未覆盖有知识库支持的 `must_have` 事实
- **THEN** 判决 MUST 为 `incomplete`，MUST NOT 判为 `incorrect` 或 `faithful=false`，并 MUST 列出缺失事实标识及来源 chunk

#### Scenario: 漏掉可选事实仅记诊断

- **WHEN** 回答覆盖全部 `must_have` 事实且无矛盾，但漏掉至少一条 `supporting` 事实
- **THEN** 判决 MUST 为 `complete`，遗漏标识 MUST 写入 `omittedSupportingFactIds`，MUST NOT 进入 `missingFactIds`

#### Scenario: 与知识库矛盾

- **WHEN** 回答把某条规则、路径或政策表述成与知识库不一致
- **THEN** 判决 MUST 为 `incorrect`

#### Scenario: 参照不一致仍然判负

- **WHEN** 回答把某条规则、路径或政策表述成与知识库证据不一致，且与预期答案冲突
- **THEN** 判决 MUST 为 `incorrect`

#### Scenario: 问题范围外的补充事实省略

- **WHEN** 知识库或预期答案包含 `must_have` 事实以外的邻近补充信息，回答正确覆盖了全部 `must_have` 事实
- **THEN** 省略该补充信息 MUST NOT 被判为缺失关键事实

#### Scenario: 目标事实在知识库无出处

- **WHEN** 某条 `must_have` 事实在 golden 文档与引用文档中均无支持
- **THEN** 判决 MUST 为 `reference_gap`，MUST NOT 进入回答准确率分母，并 MUST 输出缺口事实标识与查过的文档/章节

#### Scenario: 可选事实无出处不触发参照缺口

- **WHEN** 某条 `supporting` 事实在知识库证据中无支持，但全部 `must_have` 事实有支持
- **THEN** 判决 MUST NOT 仅因此变为 `reference_gap`

#### Scenario: 缺预期答案单列

- **WHEN** 用例未登记 `requiredFacts`，或登记的是不含 `essentiality` 的历史契约
- **THEN** 该条 MUST 标为 `missing_reference`，MUST NOT 进入准确率分母，报告 MUST 单列其数量与用例标识

#### Scenario: 判官失败不记负

- **WHEN** 判官超时、限流或不可用
- **THEN** 该条 MUST 记为 `judge_error` 并沿用既有失败分类，MUST NOT 记为回答错误，MUST NOT 记为 `missing_reference` 或 `reference_gap`

#### Scenario: 预期答案变化不可比

- **WHEN** 两次运行的 `requiredFacts` 版本或哈希不同
- **THEN** 两次运行 MUST NOT 直接比较准确率，MUST 标注参照已变化并给出原因

### Requirement: 答案指标必须按维度分账且版本化

答案质量 SHALL 在新指标族 `answer_accuracy-v6` 下分账报告。放行指标为 `mustHaveCompleteness`（`complete / (complete + incomplete)`）、`mustHaveGroundedCorrectRate`（`complete / (complete + incomplete + incorrect)`）与 `hitAt3`；诊断指标为 `supportingCoverage`（已判定用例中已覆盖 `supporting` 事实数 / `supporting` 事实总数，无该事实时为 N/A）与 `factCoverage`（已覆盖全部契约事实数 / 契约事实总数，按事实计）。独立报告 `faithfulness`、`kbGapCount` 与 `referenceGapRate`。`reference_gap`、`missing_reference`、`judge_error` MUST NOT 进入放行指标分母；诊断指标 MUST NOT 代替放行指标。指标规范版本 MUST 升至 8，并与服务端接受版本、口径文本一致。旧指标族 `answer_accuracy-v5`、`answer_accuracy-v4`、`answer_accuracy-v3` / `kbAccuracy` MUST NOT 与新口径直接比较，历史运行 MUST NOT 被重算或改写。

#### Scenario: 分层结论分别计入指标

- **WHEN** 同一批用例产生 `complete`、`incomplete`、`incorrect`、`reference_gap` 各一条
- **THEN** `mustHaveCompleteness` 为 1/2，`mustHaveGroundedCorrectRate` 为 1/3，`kbGapCount` 为 1，且 `reference_gap` 那条不进入两个放行指标分母

#### Scenario: 可选事实遗漏只影响诊断指标

- **WHEN** 用例判决为 `complete` 且其 `supporting` 事实未被回答覆盖
- **THEN** `mustHaveCompleteness` 与 `mustHaveGroundedCorrectRate` MUST 不受影响，`supportingCoverage` 与 `factCoverage` MUST 反映该遗漏

#### Scenario: 忠实度独立展示

- **WHEN** 回答忠实但漏掉 `must_have` 事实
- **THEN** `faithfulness` 记为忠实，`mustHaveCompleteness` 反映缺失，二者 MUST NOT 合成单一布尔

#### Scenario: 新旧口径不可混比

- **WHEN** 新运行与旧指标族 `answer_accuracy-v5`、`answer_accuracy-v4` 或 `answer_accuracy-v3` 的运行并排比较
- **THEN** 系统 MUST 拒绝直接比较并给出可读原因，旧运行结果仍 MUST 可查看

#### Scenario: 指标版本声明一致

- **WHEN** 新运行产生指标摘要
- **THEN** 摘要声明 `answer_accuracy-v6` 与指标规范版本 8，服务端口径文本与之一致

### Requirement: 预期答案目标事实必须可溯源到知识库

系统 SHALL 提供离线 golden 溯源审计：对每条知识用例，将结构化 `requiredFacts` 对照当前激活知识库 chunk 判定每条事实为 `kb_grounded` 或 `kb_gap`，用例结果为 `kb_grounded` 或 `kb_gap`。审计 SHALL 同时检查 `essentiality` 与来源一致性：缺少等级、无 `must_have`、`must_have` 来源不精确或分块/章节解析失败 MUST 判为确定性错误并输出字段级清单；可选或相邻事实被标为 `must_have`、`supporting` 事实无知识库支持 MUST 输出语义复核告警。`kb_gap` 与确定性错误 MUST 输出内容缺口/错误清单，包含问题标识、事实标识与文本、查过的文档/章节。审计 MAY 从 `expectedAnswer` 与知识库生成候选 `requiredFacts` 供人工确认，但 MUST NOT 自动修改知识库文档、`expectedAnswer`、用例或数据集指纹，MUST NOT 判回答错误。审计结果 MUST 可重复生成。

#### Scenario: 预期答案事实在知识库中有出处

- **WHEN** `requiredFacts` 中每条事实都能在当前激活知识库 chunk 中找到支持，且来源与等级校验通过
- **THEN** 该用例审计结果为 `kb_grounded` 且无确定性错误

#### Scenario: 预期答案事实在知识库中无出处

- **WHEN** 至少一条 `must_have` 事实在当前激活知识库 chunk 中找不到支持
- **THEN** 该用例审计结果为 `kb_gap`，缺口清单 MUST 列出该事实标识、文本与查过的文档/章节，且 MUST NOT 修改任何知识库文档

#### Scenario: 作用域可疑产生复核告警

- **WHEN** 一条 `supporting` 或无知识库支持的事实被登记为 `must_have`
- **THEN** 审计 MUST 输出该事实的语义复核告警，且 MUST NOT 自动改写用例

#### Scenario: 来源解析失败是确定性错误

- **WHEN** 审计发现 `must_have` 来源缺少精确字段，或来源分块/章节与激活知识库不匹配
- **THEN** 审计 MUST 输出确定性错误与字段级位置，不得仅以告警放行

#### Scenario: 候选必答事实仅生成草案

- **WHEN** 审计从 `expectedAnswer` 与知识库生成候选 `requiredFacts`
- **THEN** 候选仅作为待人工确认的草案输出，MUST NOT 自动写入用例或改变数据集指纹

#### Scenario: 审计不改用例

- **WHEN** 审计执行完成
- **THEN** 用例内容与数据集指纹保持不变，审计报告独立落盘且重复执行结果一致

## ADDED Requirements

### Requirement: 评测运行必须记录并校验契约版本组合

每次评测运行 SHALL 在运行元数据与报告中记录数据集事实契约版本、判官输入规范版本、判官提示词版本与指标规范版本。正确性判官输入规范 v9 与提示词 `correctness-v5` MUST 仅用于 `required_facts_v2` 数据集；对 `legacy_v1` 用例 MUST 显式失败或标为 `missing_reference`，MUST NOT 为缺失等级推断默认值。跨运行比较与基线登记 MUST 要求同指标族、同事实契约版本且 `requiredFacts` 指纹同源；知识库版本变化导致用例来源过期时 MUST 在报告中标出待复核用例，MUST NOT 静默当作同源。

#### Scenario: 运行元数据记录全部版本

- **WHEN** 新运行完成并生成报告
- **THEN** 报告元数据 MUST 包含数据集事实契约版本、判官输入规范版本、判官提示词版本与指标规范版本

#### Scenario: 历史数据集不得直接使用新判官

- **WHEN** 对 `legacy_v1` 数据集版本启动使用输入规范 v9 与 `correctness-v5` 的新运行
- **THEN** 系统 MUST 显式拒绝或把受影响用例标为 `missing_reference`，MUST NOT 自动补 `essentiality`

#### Scenario: 跨契约版本不可比

- **WHEN** 比较 `required_facts_v2` 与 `legacy_v1` 的两次运行，或 `requiredFacts` 指纹不同
- **THEN** 比较与基线登记 MUST 被拒绝并给出可读原因

#### Scenario: 来源过期可见

- **WHEN** 运行所用数据集版本的 `must_have` 来源引用了知识库旧版本
- **THEN** 报告 MUST 标出待复核用例与来源字段，基线登记 MUST 被拒绝直到来源复核完成
