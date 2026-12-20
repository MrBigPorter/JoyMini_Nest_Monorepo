# Spec Delta

## MODIFIED Requirements

### Requirement: 知识评测用例必须登记结构化必答事实

新发布的数据集版本中，知识类评测用例 SHALL 登记结构化必答事实列表 `requiredFacts`（契约 v2），每项包含`factId`、`factText`、`sourceRefs` 与 `essentiality`（`must_have` 或 `supporting`）。每个用例 MUST 至少有一条 `must_have`；`must_have` MUST 带可解析到激活知识库的精确来源，`supporting` 缺失不影响完整度判定。`expectedAnswer` 仅保留展示与参考用途，MUST NOT 在运行时决定判分范围。缺少 `requiredFacts` 或契约 v2 必填字段的新知识用例 MUST 在发布校验被拦截，或在该用例运行结果中标为 `missing_reference` 并单列，MUST NOT 进入准确率分母；旧数据集版本 MUST 保持不变并仍可查询。

#### Scenario: 新版本登记必答事实

- **WHEN** 管理员在新数据集版本中登记一条知识用例并提供契约 v2 的 `requiredFacts`
- **THEN** 发布后的该用例包含结构化必答事实，每项带事实标识、文本、等级与来源引用，且至少一条为 `must_have`

#### Scenario: 缺少必答事实

- **WHEN** 新数据集版本中的知识用例未登记 `requiredFacts`
- **THEN** 发布校验 MUST 拦截并给出字段级原因，或该用例运行标为 `missing_reference` 且不进入准确率分母

#### Scenario: 缺少事实等级

- **WHEN** 新数据集版本中的知识用例有 `requiredFacts`，但任一条目缺少 `essentiality` 或取值非法
- **THEN** 发布校验 MUST 以字段级错误拦截

#### Scenario: 没有必答事实

- **WHEN** 新数据集版本中的知识用例所有事实均为 `supporting`，没有 `must_have`
- **THEN** 发布校验 MUST 拦截并指出至少需要一条 `must_have`

#### Scenario: 可选事实不改变完整度

- **WHEN** 用例的 `must_have` 事实全部被回答覆盖，但某条 `supporting` 事实未提及
- **THEN** 该遗漏 MUST 仅作为诊断信息记录，MUST NOT 使判决变为 `incomplete`

#### Scenario: 旧版本不可变

- **WHEN** 数据集引入契约 v2 后查看既有已发布版本
- **THEN** 旧版本内容、哈希与运行解释保持不变，不会被自动回填或改写

#### Scenario: 预期答案不再决定判分范围

- **WHEN** 用例同时登记 `expectedAnswer` 与 `requiredFacts`
- **THEN** 判分范围 MUST 仅取自 `requiredFacts` 中的 `must_have` 事实，`expectedAnswer` 仅用于展示与参考

## ADDED Requirements

### Requirement: 必答事实来源必须可解析到激活知识库

知识用例的 `must_have` 事实 SHALL 至少有一条 `sourceRefs` 同时包含 `documentVersionId`、`docKey`、`chunkId` 与 `sectionPath`，并 MUST 在发布时解析到当前激活知识库：版本标识属于对应文档的激活版本，分块属于该文档版本且章节路径与分块标题路径一致，文档标识属于用例 `expectedDocIds`。`supporting` 事实的来源引用 MUST 至少满足结构校验；提供精确字段时同样 SHALL 可解析。知识库版本变化后，旧数据集版本保持不可变，但过期来源 MUST 被标记为待复核。

#### Scenario: 精确来源解析成功

- **WHEN** 知识用例的 `must_have` 事实提供四项精确来源，且版本、文档、分块与章节均匹配当前激活知识库
- **THEN** 发布校验通过

#### Scenario: 仅文档级来源被拦截

- **WHEN** 知识用例的 `must_have` 事实仅提供 `docKey`，或缺少 `documentVersionId`、`chunkId`、`sectionPath` 中任一项
- **THEN** 发布校验 MUST 以字段级错误拦截

#### Scenario: 来源与知识库不匹配

- **WHEN** `must_have` 来源的分块不存在、属于其他文档版本，或 `sectionPath` 与分块标题路径不一致
- **THEN** 发布校验 MUST 拦截并指出不匹配的事实与来源字段

#### Scenario: 文档不在期望文档范围

- **WHEN** `must_have` 来源的 `docKey` 不在用例 `expectedDocIds` 中
- **THEN** 发布校验 MUST 拦截并指出越界文档

#### Scenario: 知识库版本更新后来源过期

- **WHEN** 文档产生并激活新版本，使已发布数据集版本中的来源引用不再指向激活版本
- **THEN** 系统 MUST 将该来源标记为待复核，历史数据集版本保持可读；沿用过期来源发布新版本 MUST 被拦截

### Requirement: 数据集版本必须记录事实契约版本与指纹

每个数据集版本 SHALL 可判定其事实契约版本：`required_facts_v2` 或历史 `legacy_v1`。内容哈希与 `requiredFacts` 指纹 MUST 包含 `essentiality` 与来源引用的规范值；仅修改等级或来源引用 MUST 改变指纹并使跨运行直接比较失效。迁移到契约 v2 MUST 显式逐条确认，MUST NOT 自动为旧事实补默认等级。

#### Scenario: 新版本记录契约 v2

- **WHEN** 发布包含契约 v2 知识用例的数据集版本
- **THEN** 版本快照与运行元数据 MUST 记录 `required_facts_v2`

#### Scenario: 历史版本按 legacy 读取

- **WHEN** 读取引入契约 v2 之前发布的数据集版本
- **THEN** 该版本 MUST 按 `legacy_v1` 读取且内容不变，不回填 `essentiality`

#### Scenario: 等级或来源变化影响指纹

- **WHEN** 某条事实从 `supporting` 改为 `must_have`，或精确来源字段发生变化
- **THEN** 数据集版本指纹 MUST 变化，与该版本之前运行的直接比较 MUST 被拒绝并说明参照已变化

#### Scenario: 迁移不得静默升级

- **WHEN** 将历史 `legacy_v1` 用例迁移为契约 v2
- **THEN** 每条事实的 `essentiality` 与精确来源 MUST 来自显式确认，未确认的事实 MUST NOT 被默认标为 `must_have`

### Requirement: 数据集发布契约校验不得按名称隐式跳过

发布契约校验 SHALL 适用于所有知识用例。隐式按数据集名称或前缀跳过校验 MUST NOT 存在；仅在数据集元数据显式声明豁免并记录原因与批准人时 MAY 跳过，且该数据集版本 MUST 标记为契约未验证、其运行 MUST NOT 登记为基线。

#### Scenario: 名称前缀不豁免校验

- **WHEN** 名称以前缀形式命名的数据集包含缺少契约 v2 必答事实的知识用例且未显式声明豁免
- **THEN** 发布校验 MUST 拦截并给出字段级错误

#### Scenario: 显式豁免可见且不可登记基线

- **WHEN** 数据集元数据显式声明契约豁免并记录原因与批准人
- **THEN** 发布 MAY 跳过必答事实契约校验，版本 MUST 标记为契约未验证，其运行 MUST NOT 登记为基线
