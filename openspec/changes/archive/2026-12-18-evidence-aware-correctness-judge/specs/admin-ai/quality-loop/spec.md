# Spec Delta

## MODIFIED Requirements

### Requirement: 内置判官必须以可追踪的内置版本预置

系统 SHALL 预置严格忠实度判官与答案正确性判官并标记为内置来源。答案正确性判官 MUST 提供 v1（仅预期答案的 legacy 口径）与 v2（证据感知口径）两个不可变版本；忠实度判官至少提供 v1。预置 MUST 幂等，重复或并发执行 MUST NOT 产生重复实体、重复版本或改写既有版本。新库首次预置后答案正确性判官 MUST 激活 v2；已有库升级 MUST NOT 静默改变已激活版本。内置版本 MUST NOT 删除，只能停用；停用后保留历史，MUST NOT 再被新运行选用。

#### Scenario: 空库首次预置

- **WHEN** 系统在空库上首次启动
- **THEN** 存在忠实度判官 v1，以及答案正确性判官 v1 与 v2；答案正确性判官的激活版本为 v2

#### Scenario: 已有库升级

- **WHEN** 已有库中答案正确性判官仅有 v1 且已激活，系统升级到包含 v2 的版本
- **THEN** 系统创建 v2 但 MUST NOT 改写 v1，MUST NOT 自动改变既有的激活版本

#### Scenario: 重复或并发预置

- **WHEN** 预置逻辑被重复执行或被两个实例同时执行
- **THEN** 判官与内置版本集合保持不变，MUST NOT 产生重复或改写提示词/映射

#### Scenario: 删除内置版本

- **WHEN** 管理员尝试删除内置判官版本
- **THEN** 系统拒绝删除并说明内置版本只能停用

#### Scenario: 停用内置版本

- **WHEN** 管理员停用一个内置判官版本
- **THEN** 历史运行仍可查询该版本，后续新运行不再选用它

### Requirement: 判官输入必须由变量映射驱动

判官输入 SHALL 由变量映射装配：映射声明「模板变量 → 来源对象/列或 jsonSelector」。内置 v5 映射 MUST 继续逐字复现既有 QUESTION/ANSWER/EXPECTED_ANSWER 输入；内置 v6 映射 MUST 支持带角色标注的 QUESTION、ANSWER、EXPECTED_ANSWER、REFERENCE_SOURCES 与 CITED_SOURCES 证据输入。必填变量缺失 MUST 显式失败并指出变量名；映射变更 MUST 只影响新运行。

#### Scenario: 内置映射重放

- **WHEN** 用内置 v5 映射装配一条既有用例
- **THEN** 判官输入与既有实现逐字一致，`judgeInputHash` 保持不变

#### Scenario: 内置 v6 映射证据分角色

- **WHEN** 用内置 v6 映射装配一条同时具有 golden 文档与回答引用证据的用例
- **THEN** 判官输入 MUST 分别包含 REFERENCE_SOURCES 与 CITED_SOURCES 块，且各自带有可辨识的文档来源标识

#### Scenario: 必填变量缺失

- **WHEN** 映射缺少某条必填变量，或来源取值为空
- **THEN** 该条判官调用失败并指出变量名，MUST NOT 以空值继续装配

#### Scenario: 修改映射

- **WHEN** 管理员发布新的变量映射版本
- **THEN** 新运行按新映射装配，历史运行仍按各自钉住的旧映射解释
