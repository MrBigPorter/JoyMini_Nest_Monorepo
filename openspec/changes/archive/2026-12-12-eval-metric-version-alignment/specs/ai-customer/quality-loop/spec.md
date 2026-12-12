# Spec Delta

## MODIFIED Requirements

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
