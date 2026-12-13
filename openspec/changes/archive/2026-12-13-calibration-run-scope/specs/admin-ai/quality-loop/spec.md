# Spec Delta

## MODIFIED Requirements

### Requirement: 判官校准必须可计算且可见

系统 SHALL 能按运行或按会话集计算判官结论与人工标注的一致率、样本量与分歧用例明细（含判官理由与人工备注）；样本量低于 20 时 MUST 返回「样本不足」且不下结论。判官结论 SHALL 按指标族配对：内部运行读 `verdict`，外部运行读 `answer_verdict`；人工 `solved` 记为通过，其余记为不通过；`judge_error` 记为不可用且 MUST NOT 计入样本量。一次校准 MUST NOT 混合不同指标族。校准结果 MUST 只用于评估判官，MUST NOT 进入任何指标或发布证据，MUST NOT 依赖本地运行报告文件。数据库不可用时 MUST 返回 503 与可读原因。

#### Scenario: 样本充足

- **WHEN** 某运行有至少 20 条人工标注且判官结论可配对
- **THEN** 系统 MUST 返回一致率、样本量与逐条分歧明细

#### Scenario: 按会话集样本充足

- **WHEN** 一组会话有至少 20 条人工标注且判官结论可配对
- **THEN** 系统 MUST 返回该会话集的一致率、样本量与逐条分歧明细

#### Scenario: 样本不足

- **WHEN** 人工标注少于 20 条
- **THEN** 系统 MUST 返回「样本不足」，页面 MUST NOT 显示一致率百分比

#### Scenario: 运行报告文件缺失

- **WHEN** 判官校准所需的本地报告文件不存在
- **THEN** 校准 MUST 仍按数据库中的运行结果与标注完成计算，MUST NOT 报文件缺失错误

#### Scenario: 外部运行按答案正确性配对

- **WHEN** 外部运行有至少 20 条人工标注，且结果的 `answer_verdict` 为 `correct` 或 `incorrect`
- **THEN** 校准 MUST 以 `correct` 为判官通过、`incorrect` 为判官不通过计算一致率，并返回样本量与逐条分歧明细

#### Scenario: 判官失败不计入样本量

- **WHEN** 结果的 `answer_verdict` 为 `judge_error`，或内部运行结果的 `judgeErrorKind` 有值
- **THEN** 该条 MUST 记为不可用并排除在样本量之外，MUST NOT 计为通过或不通过；响应 MUST 显示不可用条数，全部结果均不可用时 MUST 返回「样本不足」，MUST NOT 显示 0% 一致率

#### Scenario: 不混合指标族

- **WHEN** 会话集包含来自内部运行与外部运行的会话
- **THEN** 校准 MUST 按指标族分组计算，每组独立判断样本量与一致率，MUST NOT 输出跨指标族的单一混合一致率

#### Scenario: 数据库不可用

- **WHEN** 校准查询因数据库不可用失败
- **THEN** 系统 MUST 返回 503 与可读原因并记录日志，MUST NOT 以 0 样本或 0% 伪装成功

### Requirement: 生产标注样本必须从生产会话派生且可复现

系统 SHALL 一律从数据库的生产会话与消息派生标注样本，MUST NOT 以本地工作表作为样本来源；同一参数在同一天、多实例与重复请求下 MUST 返回一致结果。样本 SHALL 记录会话、轮次、问答、意图、语言与流量来源（real/sim/acceptance）。生产环境默认 MUST 只取 real 流量；sim 与 acceptance 流量 MUST 由调用方显式选择后才进入样本。显式指定运行标识时，样本 SHALL 只取该运行关联的会话，绕过时间窗口、首问去重与条数上限，并逐行记录运行与用例标识；运行无关联会话时 MUST 返回 200 空集与原因，运行不存在时 MUST 返回 404。无符合条件会话时 MUST 返回空集与原因，MUST NOT 以文件缺失或空样本报错。

#### Scenario: 生产镜像没有工作表

- **WHEN** 标注队列请求无法解析到任何本地工作表
- **THEN** 系统 MUST 返回 200，样本来自数据库会话，且 MUST NOT 依赖镜像内文件

#### Scenario: 本地有工作表

- **WHEN** 本地仍存在可解析的日期型工作表
- **THEN** 队列 MUST 继续从数据库派生，生产派生 MUST NOT 切回文件模式，MUST NOT 读取该工作表

#### Scenario: 生产环境默认流量

- **WHEN** 生产环境打开队列且未显式选择流量来源
- **THEN** 样本 MUST 只包含 real 流量，MUST NOT 混入 sim 或 acceptance 流量

#### Scenario: 显式选择验收流量

- **WHEN** 调用方显式选择 acceptance 流量
- **THEN** 样本 MUST 包含验收会话，且每行 MUST 标记 `acceptance` 来源

#### Scenario: 窗口内没有符合条件会话

- **WHEN** 时间窗口内没有满足条件的会话
- **THEN** 系统 MUST 返回 200 空集并给出空原因，MUST NOT 返回 500

#### Scenario: 同日重复请求与多实例

- **WHEN** 同一参数在同一天由不同实例或重复请求读取
- **THEN** 返回的样本标识序列与行内容 MUST 一致

#### Scenario: 流量来源可区分

- **WHEN** 样本来自真实流量、模拟流量或验收流量
- **THEN** 每行 MUST 记录可区分的 `real` / `sim` / `acceptance` 来源；acceptance 行保留标记但 MUST NOT 进入业务指标分母

#### Scenario: 数据库不可用

- **WHEN** 样本查询因数据库不可用失败
- **THEN** 系统 MUST 返回 503 与可读原因，并记录日志，MUST NOT 返回无解释的 500

#### Scenario: 按运行筛选

- **WHEN** 请求显式携带运行标识
- **THEN** 样本 MUST 只包含该运行关联的会话，MUST 绕过时间窗口、首问去重与 30 条上限，逐行 MUST 记录运行与用例标识；同一运行的样本序列 MUST 稳定完整；该运行标识本身构成显式选择，MUST NOT 因默认 real 流量过滤丢弃该运行的 acceptance 或 sim 会话，且每行 MUST 保留实际来源标记

#### Scenario: 运行筛选不被去重遮蔽

- **WHEN** 该运行会话的首个问题与窗口内其它会话重复
- **THEN** 该运行会话 MUST 仍出现在结果中，MUST NOT 因首问去重被丢弃

#### Scenario: 运行无关联会话

- **WHEN** 运行存在但没有关联会话，例如内部运行不持久化会话
- **THEN** 系统 MUST 返回 200 空集并给出原因，MUST NOT 回退到时间窗口采样

#### Scenario: 运行不存在

- **WHEN** 请求携带的运行标识不存在
- **THEN** 系统 MUST 返回 404，MUST NOT 返回空集伪装成功

#### Scenario: 从运行详情进入队列

- **WHEN** 管理员在运行详情选择「去标注该运行会话」
- **THEN** 队列 MUST 只包含该运行关联会话，并逐行显示运行与用例标识
