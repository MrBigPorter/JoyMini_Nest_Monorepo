# Spec Delta

## MODIFIED Requirements

### Requirement: 内置判官必须以可追踪的内置版本预置

系统 SHALL 预置严格忠实度判官与答案正确性判官，各版本以独立内置版本存在并标记为内置来源。预置 MUST 幂等，重复或并发执行 MUST NOT 产生重复实体或版本。现有版本 MUST NOT 原地修改；新增版本 SHALL 以新版本号追加。内置版本 MUST NOT 删除，只能停用；停用后保留历史，MUST NOT 再被新运行选用。新增答案正确性判官版本 SHALL 使用与判官输入规范 v9 配对的 `correctness-v5` 提示词。

#### Scenario: 空库首次预置

- **WHEN** 系统在空库上首次启动
- **THEN** 存在两个内置判官，各自激活最新内置版本，且历史内置版本仍可查询

#### Scenario: 重复或并发预置

- **WHEN** 预置逻辑被重复执行或被两个实例同时执行
- **THEN** 判官与版本数量不增加，MUST NOT 产生重复

#### Scenario: 追加正确性判官 v3

- **WHEN** 系统预置支持知识库权威口径的答案正确性判官
- **THEN** 存在内置 `rag-answer-correctness` v3 版本且保持不可变可查询，旧运行仍按其版本解释

#### Scenario: 追加正确性判官 v4

- **WHEN** 系统预置支持契约必答事实口径的答案正确性判官
- **THEN** 存在内置 `rag-answer-correctness` v4 版本并使用 `correctness-v4` 提示词，v1、v2、v3 保持不可变且可查询，旧运行仍按其版本解释

#### Scenario: 追加正确性判官 v5

- **WHEN** 系统预置支持事实分级口径的答案正确性判官
- **THEN** 存在内置 `rag-answer-correctness` v5 版本并使用 `correctness-v5` 提示词与输入规范 v9 配对，成为新运行默认；v1 至 v4 保持不可变且可查询，旧运行仍按其版本解释

#### Scenario: 删除内置版本

- **WHEN** 管理员尝试删除内置判官版本
- **THEN** 系统拒绝删除并说明内置版本只能停用

#### Scenario: 停用内置版本

- **WHEN** 管理员停用一个内置判官版本
- **THEN** 历史运行仍可查询该版本，后续新运行不再选用它

### Requirement: 判官输入必须由变量映射驱动

判官输入 SHALL 由变量映射装配：映射声明「模板变量 → 来源对象/列或 jsonSelector」。内置 v5 映射 MUST 逐字复现 QUESTION/ANSWER/EXPECTED_ANSWER 输入；内置 v6 映射 MUST 提供证据角色变量；内置 v7 映射 SHALL 提供与 v6 相同的证据角色变量；内置 v8 映射 SHALL 在证据角色变量基础上提供 `REQUIRED_FACTS` 变量；新增内置 v9 映射 SHALL 提供带 `essentiality` 标注的 `REQUIRED_FACTS` 变量。必填变量缺失 MUST 显式失败并指出变量名；映射变更 MUST 只影响新运行。

#### Scenario: 内置映射重放

- **WHEN** 用内置 v5 映射装配一条既有用例
- **THEN** 判官输入与 v5 实现逐字一致，历史 `judgeInputHash` 不变

#### Scenario: 内置 v6 映射证据分角色

- **WHEN** 用内置 v6 映射装配一条同时具有 golden 文档与回答引用证据的用例
- **THEN** 判官输入 MUST 分别包含 REFERENCE_SOURCES 与 CITED_SOURCES 块，且各自带有可辨识的文档来源标识

#### Scenario: 内置 v7 映射装配

- **WHEN** 用内置 v7 映射装配一条带 golden 文档与引用 chunk 的知识用例
- **THEN** 判官输入包含 QUESTION、ANSWER、EXPECTED_ANSWER、REFERENCE_SOURCES、CITED_SOURCES 五类变量，来源角色可区分，且 v6 映射仍保持原样

#### Scenario: 内置 v8 映射装配

- **WHEN** 用内置 v8 映射装配一条带契约必答事实的知识用例
- **THEN** 判官输入包含 QUESTION、ANSWER、REFERENCE_SOURCES、CITED_SOURCES 与 `REQUIRED_FACTS` 变量，必答事实条目带事实标识，且 v5、v6、v7 映射保持原样

#### Scenario: 内置 v9 映射装配

- **WHEN** 用内置 v9 映射装配一条带契约 v2 必答事实的知识用例
- **THEN** 判官输入包含问题、回答、证据角色变量与逐条标注 `essentiality` 的 `REQUIRED_FACTS`，`expectedAnswer` 不进入输入，且 v5 至 v8 映射保持原样

#### Scenario: 必填变量缺失

- **WHEN** 映射缺少某条必填变量，或来源取值为空
- **THEN** 该条判官调用失败并指出变量名，MUST NOT 以空值继续装配

#### Scenario: 修改映射

- **WHEN** 管理员发布新的变量映射版本
- **THEN** 新运行按新映射装配，历史运行仍按各自钉住的旧映射解释

### Requirement: 判官完整度只按契约必答事实判定

知识答案正确性判官 SHALL 仅以用例登记的 `must_have` 事实集合作为完整性判定范围，知识库证据仅用于支持核验、矛盾判别与额外事实验证，MUST NOT 临时扩大必答范围；`supporting` 事实 MUST NOT 导致 `incomplete`，`expectedAnswer` MUST NOT 扩大或缩小判分范围。`must_have` 事实在知识库无支持时 MUST 判 `reference_gap` 并记录缺口事实标识；有支持但回答漏答 MUST 判 `incomplete` 并记录缺失事实标识；与知识库矛盾或包含无据断言 MUST 判 `incorrect`。漏掉的 `supporting` 事实 SHALL 记入 `omittedSupportingFactIds` 诊断字段。

#### Scenario: 契约事实全部覆盖

- **WHEN** 回答覆盖全部 `must_have` 事实，且无矛盾、无无据断言
- **THEN** 判决为 `complete`

#### Scenario: 契约事实无知识库支持

- **WHEN** 某条 `must_have` 事实在 golden 文档与引用文档中均无支持
- **THEN** 判决为 `reference_gap`，记录缺口事实标识与查过的文档/章节，不进入回答准确率分母

#### Scenario: 有支持但回答漏答

- **WHEN** 某条 `must_have` 事实有知识库支持，但回答未覆盖
- **THEN** 判决为 `incomplete`，并列出缺失事实标识，MUST NOT 判为 `incorrect`

#### Scenario: 漏掉可选事实不判漏答

- **WHEN** 全部 `must_have` 事实已被覆盖，但某条 `supporting` 事实未被回答提及
- **THEN** 判决 MUST 为 `complete`，并记录 `omittedSupportingFactIds`，MUST NOT 判为 `incomplete`

#### Scenario: 可选事实无出处不触发参照缺口

- **WHEN** 某条 `supporting` 事实在知识库证据中无支持，但全部 `must_have` 事实有支持
- **THEN** 判决 MUST NOT 仅因此变为 `reference_gap`

#### Scenario: 与知识库矛盾

- **WHEN** 回答把某条规则、路径或政策表述成与知识库证据不一致
- **THEN** 判决为 `incorrect`

#### Scenario: 知识库额外事实不扩大范围

- **WHEN** 知识库证据还包含契约必答事实以外的相关事实，而回答未提及
- **THEN** 该额外事实 MUST NOT 被计为缺失，判决 MUST NOT 因此变为 `incomplete`

#### Scenario: 预期答案不决定判分范围

- **WHEN** `expectedAnswer` 的表述多于或少于 `requiredFacts`
- **THEN** 判官 MUST 仅按 `must_have` 事实判定完整度，`expectedAnswer` MUST NOT 扩大或缩小必答集合

#### Scenario: 有支持的额外回答事实

- **WHEN** 回答在契约必答事实之外还包含知识库支持的其他事实且无矛盾
- **THEN** 该额外事实 MUST NOT 被判为不支持或幻觉

## ADDED Requirements

### Requirement: 数据集治理表单必须支持事实等级与精确来源

管理端数据集用例编辑与展示 SHALL 支持 `requiredFacts` 契约 v2：每条事实可编辑 `essentiality`（`must_have` 或 `supporting`），并可填写/查看 `documentVersionId`、`docKey`、`chunkId`、`sectionPath` 来源字段。表单 MUST 提示 `must_have` 需要至少一条精确来源且用例至少一条 `must_have`；发布校验失败时 MUST 展示带用例标识、事实标识与字段路径的字段级错误。历史 `legacy_v1` 用例 SHALL 以只读方式展示，迁移到契约 v2 必须由管理员显式逐条确认等级与来源。

#### Scenario: 编辑契约 v2 必答事实

- **WHEN** 管理员在用例表单中新增或编辑一条必答事实并选择 `essentiality`
- **THEN** 保存行级新版本后可读取该等级与来源字段，旧版本保持不变

#### Scenario: 表单展示字段级校验错误

- **WHEN** 管理员保存或发布包含非法事实等级或 `must_have` 来源不精确的用例
- **THEN** 管理端 MUST 展示对应字段级错误，且发布 MUST 被拦截

#### Scenario: 历史用例显式迁移

- **WHEN** 管理员打开 `legacy_v1` 知识用例准备迁移
- **THEN** 界面 MUST 显示其为契约 v1 且需要确认每条事实的等级与来源，MUST NOT 自动填入 `must_have`
