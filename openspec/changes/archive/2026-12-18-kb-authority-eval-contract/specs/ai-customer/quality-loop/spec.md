# Spec Delta

## MODIFIED Requirements

### Requirement: 判官失败必须与回答错误分账

每条答案判定结果 SHALL 为 `complete`、`incomplete`、`incorrect`、`reference_gap` 或 `judge_error` 之一。`judge_error` MUST NOT 计入准确率分母；系统 MUST 单独报告判官错误率，并按鉴权、限流、超时、输出格式、内容策略、证据不可用分类。`reference_gap` MUST NOT 计为回答错误，也 MUST NOT 计为 `judge_error`。内部评测与外部 harness MUST 使用同一套记法与分类，并在 summary 输出判官错误率与分类计数。逐条 `judge_error` 只影响该条；整单判官不可用或连续失败达阈值时，按 `评测失败必须可见` 处理整单失败。

#### Scenario: 判官超时

- **WHEN** 判官调用超时或超过重试次数
- **THEN** 该条记为 `judge_error`，不计为 `incorrect`，不计入准确率

#### Scenario: 判官输出不可解析

- **WHEN** 判官返回内容不符合约定格式
- **THEN** 该条记为 `judge_error`，错误类型为输出格式，不计入准确率

#### Scenario: 参照缺口不是判官错误

- **WHEN** 正确性判官判定目标事实在知识库中无出处
- **THEN** 该条 MUST 记为 `reference_gap`，MUST NOT 计入 `judge_error` 率、回答错误数或模型准确率分母

#### Scenario: 内部路径判官失败

- **WHEN** 管理端内部运行中某条判官调用失败
- **THEN** 该条 MUST 记为 `judge_error` 并进入判官错误率，MUST NOT 折算为 `unsolved`

### Requirement: 答案准确率必须以预期答案为参照

知识库文档 SHALL 是答案正确性判定的唯一权威。每条用例登记的预期答案（`expectedAnswer`）SHALL 作为问题级参考与目标事实，不再压过知识库；预期答案承载的目标事实 MUST 能在 golden 知识库 chunk 中找到支持。判官 SHALL 获得带角色标注的输入：问题、回答、预期答案、golden 文档 chunk 与回答引用 chunk，且各角色 MUST 可区分。日志或预期答案与知识库冲突时 MUST 以知识库为准，并将参考标记为待修。预期答案未登记时 MUST 标为 `missing_reference`，不进入准确率分母并单列。忠实度判定 SHALL 只使用回答本轮实际引用的 chunk，MUST NOT 与正确性证据混用。预期答案 SHALL 随数据集快照保存版本与哈希，跨运行比较 MUST 同源。

正确性判定 SHALL 输出以下分层结论之一：

- `complete`：回答覆盖知识库可支持的全部必答事实，且无矛盾、无无据断言；
- `incomplete`：回答忠实且无矛盾，但漏掉至少一条知识库可支持的必答事实，MUST 列出缺失事实；
- `incorrect`：回答与知识库矛盾，或包含知识库与引用来源均不支持的实质断言；
- `reference_gap`：预期答案要求的目标事实在知识库中无出处，不产生回答对错判定，MUST 记录缺口事实与查过的文档/章节。

#### Scenario: 有预期答案时只给参照答案

- **WHEN** 调用方显式使用历史 `v5` 输入规范做对照，且用例登记了预期答案与回答
- **THEN** 判官输入 MUST 只含问题、回答与预期答案，MUST NOT 含任何知识文档正文或 chunk 列表

#### Scenario: 当前规范按角色提供证据

- **WHEN** 用例登记了预期答案与 golden 文档且回答完成
- **THEN** 判官输入 MUST 包含问题、回答、预期答案、golden 文档 chunk 与回答引用 chunk，且各证据角色 MUST 可区分

#### Scenario: 预期答案与知识库冲突以知识库为准

- **WHEN** golden 文档或引用文档的表述与预期答案冲突
- **THEN** 判官 MUST 以知识库为准判定回答，并 MUST 将参考标记为待修，MUST NOT 用预期答案推翻知识库

#### Scenario: 额外事实有证据支持

- **WHEN** 回答包含预期答案未列出的额外事实，且该事实被 golden 文档或回答引用文档支持、不与知识库冲突
- **THEN** 该事实 MUST NOT 被判为不支持或幻觉

#### Scenario: 额外事实无证据支持

- **WHEN** 回答包含知识库与引用证据均不支持的实质断言
- **THEN** 判决 MUST 为 `incorrect`，并在 `unsupportedClaims` 中引用该断言

#### Scenario: 漏掉知识库可支持的事实

- **WHEN** 回答忠实且无矛盾，但未覆盖知识库可支持、用户问题范围内的必答事实
- **THEN** 判决 MUST 为 `incomplete`，MUST NOT 判为 `incorrect` 或 `faithful=false`，并 MUST 列出缺失事实及来源 chunk

#### Scenario: 与知识库矛盾

- **WHEN** 回答把某条规则、路径或政策表述成与知识库不一致
- **THEN** 判决 MUST 为 `incorrect`

#### Scenario: 参照不一致仍然判负

- **WHEN** 回答把某条规则、路径或政策表述成与知识库证据不一致，且与预期答案冲突
- **THEN** 判决 MUST 为 `incorrect`

#### Scenario: 目标事实在知识库无出处

- **WHEN** 预期答案要求的目标事实在 golden 文档与引用文档中均无支持
- **THEN** 判决 MUST 为 `reference_gap`，MUST NOT 进入回答准确率分母，并 MUST 输出缺口事实

#### Scenario: 缺预期答案单列

- **WHEN** 用例未登记预期答案
- **THEN** 该条 MUST 标为 `missing_reference`，MUST NOT 进入准确率分母，报告 MUST 单列其数量与用例标识

#### Scenario: 判官失败不记负

- **WHEN** 判官超时、限流或不可用
- **THEN** 该条 MUST 记为 `judge_error` 并沿用既有失败分类，MUST NOT 记为回答错误，MUST NOT 记为 `missing_reference` 或 `reference_gap`

#### Scenario: 预期答案变化不可比

- **WHEN** 两次运行的预期答案版本或哈希不同
- **THEN** 两次运行 MUST NOT 直接比较准确率，MUST 标注参照已变化并给出原因

## ADDED Requirements

### Requirement: 答案指标必须按维度分账且版本化

答案质量 SHALL 在新指标族 `answer_accuracy-v4` 下分维度报告：`answerCompleteness`（`complete / (complete + incomplete)`）、`groundedCorrectRate`（`complete / (complete + incomplete + incorrect)`）、独立的 `faithfulness`、`kbGapCount` 与 `referenceGapRate`（`reference_gap / 可判定用例`）。`reference_gap`、`missing_reference` 与 `judge_error` MUST NOT 进入 `answerCompleteness` 或 `groundedCorrectRate` 分母。指标规范版本 MUST 升至 6，并与服务端接受版本、口径文本一致。旧指标族 `answer_accuracy-v3` / `kbAccuracy` MUST NOT 与新口径直接比较，历史运行 MUST NOT 被重算或改写。

#### Scenario: 分层结论分别计入指标

- **WHEN** 同一批用例产生 `complete`、`incomplete`、`incorrect`、`reference_gap` 各一条
- **THEN** `answerCompleteness` 为 1/2，`groundedCorrectRate` 为 1/3，`kbGapCount` 为 1，且三条可判定用例之外的那条不进入两个准确率分母

#### Scenario: 忠实度独立展示

- **WHEN** 回答忠实但漏掉必答事实
- **THEN** `faithfulness` 记为忠实，`answerCompleteness` 反映缺失，二者 MUST NOT 合成单一布尔

#### Scenario: 新旧口径不可混比

- **WHEN** 新运行与旧指标族 `answer_accuracy-v3` 的运行并排比较
- **THEN** 系统 MUST 拒绝直接比较并给出可读原因，旧运行结果仍 MUST 可查看

### Requirement: 预期答案目标事实必须可溯源到知识库

系统 SHALL 提供离线 golden 溯源审计：对每条知识用例，将预期答案拆为目标事实并对照 golden 文档 chunk，判定 `kb_grounded` 或 `kb_gap`。`kb_gap` MUST 输出内容缺口清单，包含问题标识、缺口目标事实与查过的文档/章节；审计 MUST NOT 自动修改知识库文档、MUST NOT 判回答错误。审计结果 MUST 可重复生成且不改变用例原文与数据集指纹。

#### Scenario: 预期答案事实在知识库中有出处

- **WHEN** 预期答案的每个目标事实都能在 golden 文档 chunk 中找到支持
- **THEN** 该用例审计结果为 `kb_grounded`

#### Scenario: 预期答案事实在知识库中无出处

- **WHEN** 至少一个目标事实在 golden 文档 chunk 中找不到支持
- **THEN** 该用例审计结果为 `kb_gap`，缺口清单 MUST 列出该事实与查过的文档/章节，且 MUST NOT 修改任何知识库文档

#### Scenario: 审计不改用例

- **WHEN** 审计执行完成
- **THEN** 用例内容与数据集指纹保持不变，审计报告独立落盘
