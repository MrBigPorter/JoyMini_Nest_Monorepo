# Spec Delta

## MODIFIED Requirements

### Requirement: 判官失败必须与回答错误分账

每条判定结果 SHALL 为 `correct`、`incorrect` 或 `judge_error` 之一。`judge_error` MUST NOT 计入准确率分母；系统 MUST 单独报告判官错误率，并按鉴权、限流、超时、输出格式、内容策略、证据不可用分类。内部评测与外部 harness MUST 使用同一套记法与分类，并在 summary 输出判官错误率与分类计数。逐条 `judge_error` 只影响该条；整单判官不可用或连续失败达阈值时，按 `评测失败必须可见` 处理整单失败。

#### Scenario: 判官超时

- **WHEN** 判官调用超时或超过重试次数
- **THEN** 该条记为 `judge_error`，不计为 `incorrect`

#### Scenario: 判官输出不可解析

- **WHEN** 判官返回内容不符合约定格式
- **THEN** 该条记为 `judge_error`，错误类型为输出格式，不计入准确率

#### Scenario: 证据不可用

- **WHEN** 正确性判官要求的 golden 文档证据无法解析
- **THEN** 该条 MUST 记为 `judge_error`，错误类型为证据不可用，MUST NOT 静默降级为只比对预期答案，也不计入准确率分母

#### Scenario: 内部路径判官失败

- **WHEN** 管理端内部运行中某条判官调用失败
- **THEN** 该条 MUST 记为 `judge_error` 并进入判官错误率，MUST NOT 折算为 `unsolved`

### Requirement: 答案准确率必须以预期答案为参照

计算知识问答准确率时，每条用例登记的预期答案（`expectedAnswer`）SHALL 是判定正确性的唯一 ground truth；判官 MUST 以它确定必需事实与矛盾，预期答案未登记时 MUST 标为 `missing_reference`，不进入准确率分母并单列。判官 SHALL 同时获得带角色标注的证据：golden 文档 chunk 用于解释预期答案和验证额外事实，回答实际引用 chunk 用于验证额外事实；二者 MUST NOT 推翻预期答案。额外事实被任一证据支持且不与预期答案冲突时 MUST NOT 扣分，缺少回答问题所必需的预期答案事实或与预期答案矛盾 MUST 判负。忠实度判定 SHALL 只使用回答本轮实际引用的 chunk，MUST NOT 与准确率证据混用。预期答案 SHALL 随数据集快照保存版本与哈希，跨运行比较 MUST 同源。

#### Scenario: 有预期答案时只给参照答案

- **WHEN** 调用方显式使用 v5 输入规范做历史对照，且用例登记了预期答案与回答
- **THEN** 判官输入 MUST 只含问题、回答与预期答案，MUST NOT 含知识文档正文或 chunk 列表

#### Scenario: 有预期答案时按角色提供证据

- **WHEN** 用例登记了预期答案与 golden 文档且回答完成
- **THEN** 判官输入 MUST 包含问题、回答、预期答案、golden 文档 chunk 与回答引用 chunk，且各证据角色 MUST 可区分

#### Scenario: 额外事实有证据支持

- **WHEN** 回答包含预期答案未列出的额外事实，且该事实被 golden 文档或回答引用文档支持、不与预期答案冲突
- **THEN** 该事实 MUST NOT 被判为不支持或幻觉

#### Scenario: 额外事实无证据支持

- **WHEN** 回答包含预期答案未列出的额外事实，且任何提供证据都不支持该事实
- **THEN** 判决 MUST 为 `incorrect`，并在 `unsupportedClaims` 中引用该额外事实

#### Scenario: 问题范围外的补充事实省略

- **WHEN** 预期答案包含超出用户问题范围的邻近补充信息，回答正确覆盖了回答问题所必需的事实
- **THEN** 省略该补充信息 MUST NOT 被判为缺失关键事实

#### Scenario: 缺预期答案单列

- **WHEN** 用例未登记预期答案
- **THEN** 该条 MUST 标为 `missing_reference`，MUST NOT 进入准确率分母，报告 MUST 单列其数量与用例标识

#### Scenario: 判官失败不记负

- **WHEN** 判官超时、限流或不可用
- **THEN** 该条 MUST 记为 `judge_error` 并沿用既有失败分类，MUST NOT 记为回答错误，MUST NOT 记为 `missing_reference`

#### Scenario: 参照不一致仍然判负

- **WHEN** 回答把某条规则、路径或政策表述成与预期答案不一致
- **THEN** 判决 MUST 为 `incorrect`，即使某份引用文档支持该冲突表述

#### Scenario: 预期答案变化不可比

- **WHEN** 两次运行的预期答案版本或哈希不同
- **THEN** 两次运行 MUST NOT 直接比较准确率，MUST 标注参照已变化并给出原因

## ADDED Requirements

### Requirement: 正确性判官证据输入必须分角色且可追溯

正确性判官 SHALL 收到带角色标注的证据：golden 文档优先、回答引用 chunk 次之；预期答案与证据冲突时 MUST 以预期答案为准。证据装配 MUST 记录来源角色、数量、截断与丢弃情况；引用证据解析失败不得使判定失败，golden 证据不可用 MUST 显式失败。

#### Scenario: golden 证据优先于引用证据

- **WHEN** 同一事实同时出现在 golden 文档与回答引用文档中
- **THEN** 判官 MUST 将其识别为 golden 参照证据，且该事实可用于验证回答额外事实

#### Scenario: 预期答案与文档冲突

- **WHEN** golden 文档或引用文档的表述与预期答案冲突
- **THEN** 判官 MUST 以预期答案为准判定回答，MUST NOT 用文档推翻预期答案

#### Scenario: 证据预算截断可追溯

- **WHEN** 来源总长度超过判官输入预算而被截断或丢弃
- **THEN** 结果 MUST 记录截断/丢弃来源数量，使截断可被报告与审计

#### Scenario: 引用证据缺失不中断判定

- **WHEN** 回答引用的某个 chunk 无法解析，但 golden 文档可用
- **THEN** 判官 MUST 使用可用的 golden 文档继续判定，并记录缺失引用证据

#### Scenario: golden 证据不可用

- **WHEN** 用例提供 golden 文档标识但没有任何 golden 文档 chunk 可解析
- **THEN** 该条 MUST 以 `judge_error` 的 `evidence_unavailable` 分类结束，MUST NOT 发起无证据判定或静默退化
