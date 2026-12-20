# Spec Delta

## ADDED Requirements

### Requirement: 知识评测用例必须登记结构化必答事实

新发布的数据集版本中，知识类评测用例 SHALL 登记结构化必答事实列表 `requiredFacts`，每项包含事实标识、事实文本与来源引用；`expectedAnswer` 仅保留展示与参考用途，MUST NOT 在运行时决定判分范围。缺少 `requiredFacts` 的新知识用例 MUST 在发布校验被拦截，或在该用例运行结果中标为 `missing_reference` 并单列，MUST NOT 进入准确率分母；旧数据集版本 MUST 保持不变并仍可查询。

#### Scenario: 新版本登记必答事实

- **WHEN** 管理员在新数据集版本中登记一条知识用例并提供 `requiredFacts`
- **THEN** 发布后的该用例包含可读取的结构化必答事实，每项带事实标识、文本与来源引用

#### Scenario: 缺少必答事实

- **WHEN** 新数据集版本中的知识用例未登记 `requiredFacts`
- **THEN** 发布校验 MUST 拦截并给出字段级原因，或该用例运行标为 `missing_reference` 且不进入准确率分母

#### Scenario: 旧版本不可变

- **WHEN** 数据集引入 `requiredFacts` 后查看既有已发布版本
- **THEN** 旧版本内容、哈希与运行解释保持不变，不会被自动回填或改写

#### Scenario: 预期答案不再决定判分范围

- **WHEN** 用例同时登记 `expectedAnswer` 与 `requiredFacts`
- **THEN** 判分范围 MUST 仅取自 `requiredFacts`，`expectedAnswer` 仅用于展示与参考
