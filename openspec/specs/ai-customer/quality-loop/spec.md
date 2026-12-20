# ai-customer/quality-loop Specification

## Purpose

规定 AI 回复质量如何被度量、比较与回溯：什么算一次可信的评测、两个方案之间多大的差异才算真实改进、线上出现的问题如何变成下一次评测的样本。

## Requirements

### Requirement: 评测集必须分层且规模足以区分差异

评测集 SHALL 覆盖全部意图，每个意图样本数 MUST 不少于 12 条，总数 MUST 不少于 150 条。样本 MUST 标注来源类型（典型 / 改写 / 边界），并在入库前与例句库查重。

#### Scenario: 样本不足

- **WHEN** 某意图样本少于 12 条
- **THEN** 该次结果 MUST NOT 被登记为基线，并列出缺口

#### Scenario: 与例句库重合

- **WHEN** 评测样本与线上例句库规范化后相同或高度相似
- **THEN** 回放 MUST 被拒绝，并列出待替换项

### Requirement: 任务成功率必须独立判定

系统 SHALL 在意图准确率之外判定「问题是否被解决」，判定 MUST 由与被测模型不同厂商的模型完成，且 MUST 有人工抽检校准。人工校准结果 MUST 持久化并记录标注者与指南版本；样本量低于 20 时 MUST 不下结论。

#### Scenario: 不同厂商 judge

- **WHEN** 执行任务成功率评测
- **THEN** 判分模型与被测模型不属于同一厂商

#### Scenario: 人工校准

- **WHEN** 抽检不少于 10% 且样本量至少 20 条的样本与 judge 结论对比
- **THEN** 一致率 MUST 不低于 80%，低于则需调整判定标准或改用人工；样本量不足 20 条时 MUST 标注「样本不足」且不下结论

#### Scenario: 写操作不被真实执行

- **WHEN** 评测样本涉及写操作
- **THEN** 系统只判定确认卡片是否正确生成，不真正执行写操作

### Requirement: 方案比较必须使用配对检验

系统 SHALL 在同一批样本上比较两个方案，并 MUST 使用配对检验评估差异显著性；差异不显著时 MUST 明确标注，不得以点差代替结论。

#### Scenario: 差异显著

- **WHEN** 两个方案在同一批样本上的判定差异检验 p 值小于 0.05
- **THEN** 报告给出胜出方案与依据

#### Scenario: 差异不显著

- **WHEN** 检验结果未达显著
- **THEN** 报告 MUST 写明「差异不显著」，且不得据此建议切换

### Requirement: 线上信号必须回流为评测样本

系统 SHALL 采集两类线上信号：客服对 AI 回复的显式标注，以及用户行为的隐式信号（转人工、重复追问、中途放弃）。两类信号 MUST 可区分、可导出、可加入评测集。

#### Scenario: 客服标注

- **WHEN** 客服将某条 AI 回复标注为有误并选择错误类型
- **THEN** 该条进入待标注池，可导出为评测样本

#### Scenario: 隐式信号

- **WHEN** 用户在同一会话重复提出相似问题
- **THEN** 系统记录一次隐式信号，且与显式标注在数据上可区分

### Requirement: 基线必须可追溯且不可覆盖

每次正式评测 SHALL 生成带时间戳的报告，记录代码版本、评测集版本与配置快照；当前基线 MUST 单独维护，历史报告 MUST NOT 被覆盖。

#### Scenario: 登记新基线

- **WHEN** 评测满足规模与校准要求
- **THEN** 新基线被登记，旧报告保留

#### Scenario: 缺少版本标识

- **WHEN** 某次结果缺少代码或评测集版本
- **THEN** 该结果不得用于方案对比

### Requirement: 检索质量必须分层度量

系统 SHALL 在检索评测中分别统计向量层、全文层与关键词层的召回指标；MUST NOT 只用最终 top-K 的命中率推断某一层的效果。任一层召回变化时，报告 MUST 能定位到该层。

#### Scenario: 分词修复后的验收

- **WHEN** 变更只影响关键词层
- **THEN** 报告给出关键词层 Recall@K 的改前/改后对比，而不是只报端到端 Hit@K

#### Scenario: 端到端被重排掩盖

- **WHEN** 最终 Hit@K 不变但关键词层召回已改变
- **THEN** 报告 MUST 显示分层指标，不能据此判定关键词层无变化

### Requirement: 检索评测必须包含无答案样本

系统 SHALL 在检索评测集中包含无答案或域外问题，并统计其误召回率；没有负样本时 MUST NOT 对相关性门槛类改动作出验收结论。

#### Scenario: 负样本误召回

- **WHEN** 用户提出域外问题
- **THEN** 评测记录返回的候选数量与最高分，用于计算误召回率

#### Scenario: 缺少负样本

- **WHEN** 评测集没有无答案样本
- **THEN** 报告 MUST 标注相关性门槛无法验收，而不是只凭正样本 Hit@K 下结论

### Requirement: 无依据作答率必须单独报告

系统 SHALL 在每次回复质量评测中按依据分型（`kb` / `tool` / `none` / `fallback`）分别统计条数，并把 `none` 组作为「无依据作答率」单独报告。`none` 组 MUST NOT 进入准确率分母，MUST NOT 与兜底话术合并计算。

#### Scenario: 报告分型分布

- **WHEN** 一次评测完成
- **THEN** 报告给出四类依据的条数，并单列无依据作答率（无依据条数 / 真实回答条数）

#### Scenario: 无依据不并入准确率

- **WHEN** 某条回答既没有知识库 sources 也没有工具结果
- **THEN** 该条计入无依据作答率，不计入「与期望答案一致」的分母

#### Scenario: 兜底话术不算回答

- **WHEN** 回复命中固定兜底话术
- **THEN** 该条记为 `fallback`，既不计入真实回答率，也不计入无依据作答率

### Requirement: 依据分型的判定必须来自运行时记录

系统 SHALL 用运行时产生的依据记录（知识库 sources 数量、工具执行记录）判定分型，MUST NOT 由评测脚本根据回答文本猜测。

#### Scenario: 只有工具结果

- **WHEN** 运行时记录显示本轮执行了工具但没有知识库 sources
- **THEN** 评测把该条记为 `tool`，不判为无依据

#### Scenario: 记录缺失

- **WHEN** 某条回复在运行时记录中找不到依据信息
- **THEN** 评测把该条标记为分型未知并单列，不猜测归类

### Requirement: 评测运行必须保存可复现快照

每次评测运行 SHALL 记录数据集快照标识、代码版本、依据门禁模式、判官输入规范版本、知识库指纹与知识库快照、运行范围（全量或子集）与运行时间。代码版本 MUST 优先取自被测服务端。任一必需标识缺失时，该运行 MUST NOT 参与跨运行比较。

#### Scenario: 完整运行

- **WHEN** 一次评测正常结束
- **THEN** 运行记录包含上述各项标识，且可据此复现同一批用例与同一份知识库

#### Scenario: 标识缺失

- **WHEN** 运行记录缺少代码版本、数据集快照或知识库指纹
- **THEN** 报告将该运行标为「仅诊断」，不出现在基线对比中

#### Scenario: 内部运行也必须可复现

- **WHEN** 管理端对内部数据集启动并完成一次运行
- **THEN** 运行记录 MUST 含用例标识集合与哈希、代码版本，MUST NOT 因「只有 harness 需要」而留空

#### Scenario: 代码版本取自服务端

- **WHEN** 被测服务端的健康检查返回代码版本
- **THEN** 运行记录采用该版本，而非评测脚本本地推测的版本

### Requirement: 判官输入必须由版本化规范生成

判官可见的字段 SHALL 由一份带版本号的输入规范决定；同一规范内，回答与知识库来源 MUST 使用同一套脱敏规则。每条结果 MUST 记录规范版本与输入内容哈希。

#### Scenario: 脱敏对称

- **WHEN** 回答中的邮箱被脱敏
- **THEN** 送给判官的知识库来源中同一邮箱 MUST 以相同形式脱敏

#### Scenario: 规范变更

- **WHEN** 判官输入规范版本变化
- **THEN** 新旧版本的结果 MUST 分开统计，不得合并为同一准确率

### Requirement: 判官失败必须与回答错误分账

每条答案判定结果 SHALL 为 `complete`、`incomplete`、`incorrect`、`reference_gap` 或 `judge_error` 之一。`judge_error` MUST NOT 计入准确率分母；系统 MUST 单独报告判官错误率，并按鉴权、限流、超时、输出格式、内容策略、证据不可用分类。`reference_gap` MUST NOT 计为回答错误，也 MUST NOT 计为 `judge_error`。内部评测与外部 harness MUST 使用同一套记法与分类，并在 summary 输出判官错误率与分类计数。逐条 `judge_error` 只影响该条；整单判官不可用或连续失败达阈值时，按 `评测失败必须可见` 处理整单失败。

#### Scenario: 判官超时

- **WHEN** 判官调用超时或超过重试次数
- **THEN** 该条记为 `judge_error`，不计为 `incorrect`，不计入准确率

#### Scenario: 判官输出不可解析

- **WHEN** 判官返回内容不符合约定格式
- **THEN** 该条记为 `judge_error`，错误类型为输出格式，不计入准确率

#### Scenario: 证据不可用

- **WHEN** 正确性判官要求的 golden 文档证据无法解析
- **THEN** 该条 MUST 记为 `judge_error`，错误类型为证据不可用，MUST NOT 静默降级为只比对预期答案，也不计入准确率分母

#### Scenario: 参照缺口不是判官错误

- **WHEN** 正确性判官判定目标事实在知识库中无出处
- **THEN** 该条 MUST 记为 `reference_gap`，MUST NOT 计入 `judge_error` 率、回答错误数或模型准确率分母

#### Scenario: 内部路径判官失败

- **WHEN** 管理端内部运行中某条判官调用失败
- **THEN** 该条 MUST 记为 `judge_error` 并进入判官错误率，MUST NOT 折算为 `unsolved`

### Requirement: 指标定义必须显式且可版本化

每个评测指标 SHALL 以文本定义其含义、分母、排除项与数据来源；指标定义 MUST 带版本号并随运行记录保存。服务端接受并记录的当前指标版本 MUST 与口径文本及 harness 写入版本同一；不一致时 MUST 由可执行检查发现，登记基线与跨运行比较 MUST 拒绝并给出可读原因，结果仍可查看并标注不可比。版本只升不改，历史运行 MUST NOT 重算或改写。

#### Scenario: 准确率分母

- **WHEN** 计算知识问答准确率
- **THEN** 分母只含依据分型为知识库且判定非 `judge_error` 的用例

#### Scenario: 定义变更

- **WHEN** 指标定义版本变化
- **THEN** 报告 MUST 并列展示新旧口径，不得直接比较

#### Scenario: 版本一致

- **WHEN** 外部运行的指标版本与当前接受版本一致，且其余登记条件满足
- **THEN** 该运行 SHALL 允许登记为基线，报告 MUST 标注所使用的指标版本

#### Scenario: 版本不一致

- **WHEN** 服务端接受版本与 harness 或口径文本记录的版本不一致
- **THEN** 可执行检查 MUST 失败；基线登记与跨运行比较 MUST 被拒绝并给出可读原因，结果仍 MUST 可查看并标注不可比

#### Scenario: 旧版本运行

- **WHEN** 运行记录的指标版本低于当前版本
- **THEN** 结果 MUST 可查看，MUST NOT 被重算或改写，MUST NOT 与当前版本结果并排比较

### Requirement: 基线与诊断的界限必须明确

只有判官错误率低于阈值（默认 2%）、版本标识齐全、数据集快照与指标定义均未变化、运行范围为全量、知识库快照稳定且与当前语料一致时，运行结果 SHALL 允许登记为新基线；否则 MUST 只作为诊断结果。

#### Scenario: 判官错误率过高

- **WHEN** 一次运行的判官错误率为 5%
- **THEN** 该运行不得登记为基线，报告给出错误类型分布

#### Scenario: 数据集变化

- **WHEN** 本次运行与待比较基线的数据集快照不同
- **THEN** 报告标明不可直接比较，并列出新增与移除的用例

#### Scenario: 知识库已变化

- **WHEN** 本次运行的知识库快照与待登记基线所依据的语料不一致
- **THEN** 登记被拒绝，并列出发生变化的文档

#### Scenario: 子集运行

- **WHEN** 运行范围标记为子集
- **THEN** 该运行不得登记为基线，只能作为变更后的诊断结果

### Requirement: 归因信息必须贯穿运行与链路

系统 SHALL 在运行记录中保存代码版本与判官版本，并在每条 AI 链路记录中保存本轮使用的提示词名称与版本。

#### Scenario: 提示词版本可查

- **WHEN** 某条回答使用了数据库中的提示词版本 3
- **THEN** 对应链路记录 MUST 能读到名称与版本

#### Scenario: 指标变化归因

- **WHEN** 某指标相对基线发生变化
- **THEN** 报告 MUST 列出代码、提示词、数据集、判官四个维度中发生变化的项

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

### Requirement: 答案判定必须重复采样并报告一致性

每次答案判定 SHALL 重复采样奇数次（默认 3 次，可配置为 1、3 或 5），并按多数聚合。结果 MUST 记录逐次判定，并分别记录两层 `judgeAgreement`：每例值为多数阵营票数 / 成功判定次数（全票 1、2:1 为 0.67）；运行汇总值为全票一致用例 / 可测用例（成功判定 ≥2 次）。基线稳定性门槛 MUST 只使用运行汇总值。MUST NOT 把 2:1 用例计为全票一致，MUST NOT 让仅 1 次成功的用例进入汇总分母。平票或成功次数不足时 MUST 记为 `judge_error`，并单列判官分歧，不得计入回答错误。

#### Scenario: 三次一致

- **WHEN** 三次判定给出相同结论
- **THEN** 采用该结论，每例 `judgeAgreement` 记为 1，并计入运行汇总的全票一致用例

#### Scenario: 二比一

- **WHEN** 三次判定中有两次为同一结论
- **THEN** 采用多数结论，每例 `judgeAgreement` 记为 0.67，该用例 MUST NOT 计入运行汇总的全票一致用例

#### Scenario: 平票

- **WHEN** 成功判定之间无法形成多数
- **THEN** 该条记为 `judge_error`，并计入判官分歧，不计为回答错误

#### Scenario: 成功次数不足

- **WHEN** 重复判定中成功次数少于 2
- **THEN** 该条 MUST 记为 `judge_error`，并保留逐次错误类型

#### Scenario: 回滚到单次判定

- **WHEN** 重复次数配置为 1
- **THEN** 行为 MUST 等价于单次判定，每例 `judgeAgreement` 记为 1 并标记尝试次数不足，且 MUST NOT 计入运行汇总的全票一致用例

#### Scenario: 汇总只数全票

- **WHEN** 一次运行包含 1 条全票一致、1 条 2:1、1 条平票，三者都有重复判定证据
- **THEN** 运行汇总 `judgeAgreement` MUST 为 1/3，MUST NOT 用逐次票数相加重算

### Requirement: 基线登记必须包含判官稳定性门槛

一次运行除满足判官错误率与版本条件外，SHALL 在 `judgeAgreement` 不低于阈值（默认 95%）时才可登记为基线。`judgeAgreement` 缺失或不达标时 MUST 拒绝登记，并给出可读原因。

#### Scenario: 一致性缺失

- **WHEN** 运行摘要中没有 `judgeAgreement`
- **THEN** 登记 MUST 被拒绝，且原因说明无法验证判官稳定性

#### Scenario: 一致性不达标

- **WHEN** `judgeAgreement` 为 90%，低于 95% 阈值
- **THEN** 登记 MUST 被拒绝，报告标注为仅诊断

#### Scenario: 一致性达标

- **WHEN** `judgeAgreement` 为 97%，其余条件也满足
- **THEN** 运行 SHALL 允许登记为新基线

### Requirement: 内部评测执行失败必须单独记账

内部 LIVE 评测的执行失败 SHALL 记录执行失败类别并继续运行；系统 MUST 单独报告执行失败率。执行失败 MUST NOT 计为 `unsolved` 或 `judge_error`，MUST NOT 进入任何质量分母。

#### Scenario: 单条执行失败

- **WHEN** 内部运行中某条用例调用被测模型失败
- **THEN** 该条记为执行失败，运行继续，summary 中执行失败数与执行失败率可见

#### Scenario: 执行失败不计入任务成功率

- **WHEN** 统计任务成功率与有效通过率
- **THEN** 执行失败条目 MUST NOT 出现在 `unsolved` 中，且 MUST 从有效通过率的分母中排除

### Requirement: 知识库指纹不同的运行不得直接比较

系统 SHALL 在比较两次运行或展示基线与当前结果时校验知识库指纹；指纹不同 MUST 标注「知识库已变化」并列出变更文档，MUST NOT 用点差直接判定改进或回归。

#### Scenario: 指纹不同

- **WHEN** 当前运行与基线的知识库指纹不同
- **THEN** 报告并列展示两者，并标注差异来自知识库变更

#### Scenario: 指纹相同

- **WHEN** 两次运行的知识库指纹一致
- **THEN** 允许按既有规则计算差值

### Requirement: 正确性判官证据输入必须分角色且可追溯

正确性判官 SHALL 收到带角色标注的证据：golden 文档优先、回答引用文档次之；预期答案与知识库证据冲突时 MUST 以知识库为准。证据装配 MUST 记录来源角色、数量、截断与丢弃情况；引用证据解析失败不得使判定失败，golden 证据不可用 MUST 显式失败。

#### Scenario: golden 证据优先于引用证据

- **WHEN** 同一事实同时出现在 golden 文档与回答引用文档中
- **THEN** 判官 MUST 将其识别为 golden 参照证据，且该事实可用于验证回答额外事实

#### Scenario: 预期答案与文档冲突

- **WHEN** golden 文档或引用文档的表述与预期答案冲突
- **THEN** 判官 MUST 以知识库为准判定回答，并 MUST 将参考标记为待修，MUST NOT 用预期答案推翻知识库

#### Scenario: 证据预算截断可追溯

- **WHEN** 来源总长度超过判官输入预算而被截断或丢弃
- **THEN** 结果 MUST 记录截断/丢弃来源数量，使截断可被报告与审计

#### Scenario: 引用证据缺失不中断判定

- **WHEN** 回答引用的某个 chunk 无法解析，但 golden 文档可用
- **THEN** 判官 MUST 使用可用的 golden 文档继续判定，并记录缺失引用证据

#### Scenario: golden 证据不可用

- **WHEN** 用例提供 golden 文档标识但没有任何 golden 文档 chunk 可解析
- **THEN** 该条 MUST 以 `judge_error` 的 `evidence_unavailable` 分类结束，MUST NOT 发起无证据判定或静默退化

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
