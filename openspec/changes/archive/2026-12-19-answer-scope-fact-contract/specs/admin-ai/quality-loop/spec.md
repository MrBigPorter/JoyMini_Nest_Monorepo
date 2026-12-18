# Spec Delta

## MODIFIED Requirements

### Requirement: 内置判官必须以可追踪的内置版本预置

系统 SHALL 预置严格忠实度判官与答案正确性判官，各版本以独立内置版本存在并标记为内置来源。预置 MUST 幂等，重复或并发执行 MUST NOT 产生重复实体或版本。现有版本 MUST NOT 原地修改；新增版本 SHALL 以新版本号追加。内置版本 MUST NOT 删除，只能停用；停用后保留历史，MUST NOT 再被新运行选用。新增答案正确性判官版本 SHALL 使用 `correctness-v4` 提示词。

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
- **THEN** 存在内置 `rag-answer-correctness` v4 版本并使用 `correctness-v4` 提示词，成为新运行默认；v1、v2、v3 保持不可变且可查询，旧运行仍按其版本解释

#### Scenario: 删除内置版本

- **WHEN** 管理员尝试删除内置判官版本
- **THEN** 系统拒绝删除并说明内置版本只能停用

#### Scenario: 停用内置版本

- **WHEN** 管理员停用一个内置判官版本
- **THEN** 历史运行仍可查询该版本，后续新运行不再选用它

### Requirement: 判官输入必须由变量映射驱动

判官输入 SHALL 由变量映射装配：映射声明「模板变量 → 来源对象/列或 jsonSelector」。内置 v5 映射 MUST 逐字复现 QUESTION/ANSWER/EXPECTED_ANSWER 输入；内置 v6 映射 MUST 提供证据角色变量；内置 v7 映射 SHALL 提供与 v6 相同的证据角色变量；新增内置 v8 映射 SHALL 在证据角色变量基础上提供 `REQUIRED_FACTS` 变量。必填变量缺失 MUST 显式失败并指出变量名；映射变更 MUST 只影响新运行。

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

#### Scenario: 必填变量缺失

- **WHEN** 映射缺少某条必填变量，或来源取值为空
- **THEN** 该条判官调用失败并指出变量名，MUST NOT 以空值继续装配

#### Scenario: 修改映射

- **WHEN** 管理员发布新的变量映射版本
- **THEN** 新运行按新映射装配，历史运行仍按各自钉住的旧映射解释

## ADDED Requirements

### Requirement: 判官完整度只按契约必答事实判定

知识答案正确性判官 SHALL 仅以用例登记的契约必答事实集合作为完整性判定范围，知识库证据仅用于支持核验、矛盾判别与额外事实验证，MUST NOT 临时扩大必答范围；`expectedAnswer` MUST NOT 扩大或缩小判分范围。契约事实在知识库无支持时 MUST 判 `reference_gap` 并记录缺口事实标识；有支持但回答漏答 MUST 判 `incomplete` 并记录缺失事实标识；与知识库矛盾或包含无据断言 MUST 判 `incorrect`。

#### Scenario: 契约事实全部覆盖

- **WHEN** 回答覆盖全部契约必答事实，且无矛盾、无无据断言
- **THEN** 判决为 `complete`

#### Scenario: 契约事实无知识库支持

- **WHEN** 某条契约必答事实在 golden 文档与引用文档中均无支持
- **THEN** 判决为 `reference_gap`，记录缺口事实标识与查过的文档/章节，不进入回答准确率分母

#### Scenario: 有支持但回答漏答

- **WHEN** 某条契约必答事实有知识库支持，但回答未覆盖
- **THEN** 判决为 `incomplete`，并列出缺失事实标识，MUST NOT 判为 `incorrect`

#### Scenario: 与知识库矛盾

- **WHEN** 回答把某条规则、路径或政策表述成与知识库证据不一致
- **THEN** 判决为 `incorrect`

#### Scenario: 知识库额外事实不扩大范围

- **WHEN** 知识库证据还包含契约必答事实以外的相关事实，而回答未提及
- **THEN** 该额外事实 MUST NOT 被计为缺失，判决 MUST NOT 因此变为 `incomplete`

#### Scenario: 预期答案不决定判分范围

- **WHEN** `expectedAnswer` 的表述多于或少于 `requiredFacts`
- **THEN** 判官 MUST 仅按 `requiredFacts` 判定完整度，`expectedAnswer` MUST NOT 扩大或缩小必答集合

#### Scenario: 有支持的额外回答事实

- **WHEN** 回答在契约必答事实之外还包含知识库支持的其他事实且无矛盾
- **THEN** 该额外事实 MUST NOT 被判为不支持或幻觉
