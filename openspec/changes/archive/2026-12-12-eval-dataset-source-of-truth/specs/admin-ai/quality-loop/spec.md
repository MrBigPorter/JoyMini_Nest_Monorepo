# Spec Delta

## ADDED Requirements

### Requirement: 数据集版本必须不可变且发布即快照

数据集 SHALL 以不可变版本发布：每次发布产生带内容 hash 的版本快照，激活指针 MUST 决定新运行读取的版本。回滚 MUST 只切换激活指针，MUST NOT 改写任何已发布版本；历史运行 MUST 按其钉住版本解释。

#### Scenario: 发布新版本

- **WHEN** 管理员发布数据集
- **THEN** 产生新版本与内容 hash，旧版本仍可查询且内容不变，激活指针指向新版本

#### Scenario: 回滚到旧版本

- **WHEN** 管理员把激活指针切回旧版本
- **THEN** 后续运行读取旧版本，历史运行仍按其各自钉住的版本解释

#### Scenario: 编辑已发布版本

- **WHEN** 管理员修改一个已发布版本的内容
- **THEN** 系统产生新版本，MUST NOT 原地改写旧版本

#### Scenario: 并发发布同一内容

- **WHEN** 两个实例同时发布内容完全相同的快照
- **THEN** 只产生一个版本，或双方读到同一版本，MUST NOT 产生重复版本

### Requirement: 判官输入必须由变量映射驱动

判官输入 SHALL 由变量映射装配：映射声明「模板变量 → 来源对象/列或 jsonSelector」。内置 v5 映射 MUST 逐字复现现有 QUESTION/ANSWER/EXPECTED_ANSWER 输入；必填变量缺失 MUST 显式失败并指出变量名；映射变更 MUST 只影响新运行。

#### Scenario: 内置映射重放

- **WHEN** 用内置 v5 映射装配一条既有用例
- **THEN** 判官输入与现有实现逐字一致，`judgeInputHash` 不变

#### Scenario: 必填变量缺失

- **WHEN** 映射缺少某条必填变量，或来源取值为空
- **THEN** 该条判官调用失败并指出变量名，MUST NOT 以空值继续装配

#### Scenario: 修改映射

- **WHEN** 管理员发布新的变量映射版本
- **THEN** 新运行按新映射装配，历史运行仍按各自钉住的旧映射解释

### Requirement: 运行必须钉住数据集版本与映射版本

每次运行 SHALL 记录数据集版本与变量映射版本，并与判官版本、指标版本并列留痕。报告与回放 MUST 按钉住版本渲染，MUST NOT 读取当前激活指针。缺少任一版本字段的运行 MUST 被拒绝登记为基线。

#### Scenario: 运行完成

- **WHEN** 一次运行结束
- **THEN** 快照含数据集版本与变量映射版本，且内容 hash 可由对应版本复算

#### Scenario: 激活新版本后查看旧运行

- **WHEN** 数据集或映射已切换到新版本
- **THEN** 旧运行仍按钉住的版本显示与解释，MUST NOT 混用新版本内容

#### Scenario: 缺版本字段登记基线

- **WHEN** 运行快照缺少数据集版本或变量映射版本
- **THEN** 系统拒绝登记为基线并给出可读原因

### Requirement: DB 必须是默认数据源，JSONL 仅导入导出

评测 harness SHALL 默认从 DB/API 读取数据集；JSONL MUST 仅用于导入与导出。显式请求 JSONL 时 MUST 标记来源；主源失败 MUST 回退并标记降级，MUST NOT 把 JSONL 默认行为当作正常来源。

#### Scenario: 默认读取

- **WHEN** 未显式设置数据源
- **THEN** 数据集来自 DB，报告标注来源为 DB

#### Scenario: 导出再导入

- **WHEN** 把 DB 数据集导出为 JSONL 后重新导入
- **THEN** 用例不重复，计数与内容与导出前一致

#### Scenario: 显式切 JSONL

- **WHEN** 显式请求 JSONL 来源
- **THEN** 读取 JSONL 并标注来源为 JSONL，MUST NOT 静默当作 DB

### Requirement: 主源切换必须先双读比对且可回切

切换默认数据源前，DB 与 JSONL 的每条用例 hash MUST 逐一比对且全部一致；不一致 MUST 阻止切换并列出差异。回切开关 MUST NOT 删除或改写 DB 数据，回切后再切回 MUST 读取结果一致。

#### Scenario: 双读一致

- **WHEN** 切换前执行逐条 hash 比对
- **THEN** 全部用例一致方可切换，报告记录比对结果与条数

#### Scenario: 双读不一致

- **WHEN** 存在任一条用例 hash 不同或缺失
- **THEN** 阻止切换并列出差异标识，MUST NOT 带差异切换

#### Scenario: 回切再切回

- **WHEN** 切到 JSONL 后再切回 DB
- **THEN** DB 数据未被删除或改写，读取结果与切换前一致

#### Scenario: 并发切换与发布

- **WHEN** 来源切换进行中同时发布数据集版本
- **THEN** 不产生半切换状态或重复版本，运行要么读旧源要么读新源
