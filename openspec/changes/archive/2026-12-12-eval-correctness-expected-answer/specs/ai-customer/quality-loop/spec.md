# Spec Delta

## ADDED Requirements

### Requirement: 答案准确率必须以预期答案为参照

计算知识问答准确率时，判官可见的参照 SHALL 为每条用例登记的预期答案（`expectedAnswer`）；MUST NOT 传入 golden 文档正文或回答引用的其他文档作为准确率参照。忠实度判定 SHALL 只使用回答本轮实际引用的 chunk，MUST NOT 与准确率参照混用。用例未登记预期答案时 MUST 标为 `missing_reference`，不进入准确率分母，报告 MUST 单列；MUST NOT 以 0 分、`judge_error` 或空参照冒充判定。预期答案 SHALL 随数据集快照保存版本与哈希，跨运行比较 MUST 同源。

#### Scenario: 有预期答案时只给参照答案

- **WHEN** 用例登记了预期答案且回答完成
- **THEN** 判官输入 MUST 只含问题、回答与预期答案，MUST NOT 含任何知识文档正文或 chunk 列表

#### Scenario: 缺预期答案单列

- **WHEN** 用例未登记预期答案
- **THEN** 该条 MUST 标为 `missing_reference`，MUST NOT 进入准确率分母，报告 MUST 单列其数量与用例标识

#### Scenario: 判官失败不记负

- **WHEN** 判官超时、限流或不可用
- **THEN** 该条 MUST 记为 `judge_error` 并沿用既有失败分类，MUST NOT 记为回答错误，MUST NOT 记为 `missing_reference`

#### Scenario: 参照不一致仍然判负

- **WHEN** 回答把某条规则、路径或政策表述成与预期答案不一致
- **THEN** 判决 MUST 为 `incorrect`

#### Scenario: 预期答案变化不可比

- **WHEN** 两次运行的预期答案版本或哈希不同
- **THEN** 两次运行 MUST NOT 直接比较准确率，MUST 标注参照已变化并给出原因

## REMOVED Requirements

### Requirement: 答案准确率必须覆盖回答实际引用的来源

**Reason**: 判官参照物由整篇 golden 文档改为用例预期答案。旧口径把 golden 文档与回答引用文档的全部 chunk 拼进判官输入，实测超出字符预算并产生截断，且与 Langfuse correctness 的参照模型不一致。

**Migration**: 为数据集用例补 `expectedAnswer`；缺字段的用例标 `missing_reference`，不进入准确率分母。历史运行与旧口径重判结果只作诊断，不参与基线与跨运行比较。忠实度判定继续使用回答本轮实际引用的 chunk（既有的 v4 输入规则）。
