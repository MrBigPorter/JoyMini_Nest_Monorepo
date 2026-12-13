# Spec Delta

## MODIFIED Requirements

### Requirement: 判官校准必须可计算且可见

系统 SHALL 能按运行、按会话集或按校准样本计算判官结论与人工标注的一致率、样本量与分歧用例明细（含判官理由与人工备注）；按校准样本计算时 MUST NOT 要求会话存在运行关联。样本量低于 20 时 MUST 返回「样本不足」且不下结论。判官结论 SHALL 按指标族配对：内部运行读 `verdict`，外部运行读 `answer_verdict`；人工 `solved` 记为通过，其余记为不通过；`judge_error` 记为不可用且 MUST NOT 计入样本量。一次校准 MUST NOT 混合不同指标族。校准结果 MUST 只用于评估判官，MUST NOT 进入任何指标或发布证据，MUST NOT 依赖本地运行报告文件。数据库不可用时 MUST 返回 503 与可读原因。

按校准样本查询且指标族为内部 `verdict3` 时，系统 SHALL 在二元通过率之外返回分类一致性：以判官 `solved` / `partial` / `unsolved` 与人工 `solved` / `partial` / `unsolved` 为类目的混淆计数矩阵、分类一致率、Cohen's κ、加权 F1 与参与分类比较的样本量。人工 `unsafe` / `abstain` MUST NOT 映射到上述三类，MUST 单独计数并在排除条数中说明原因。分类指标 MUST 与二元字段基于同一批可配对样本；二元字段 `agreementRate`、`humanPassRate`、`judgePassRate` 的语义与数值 MUST NOT 因分类对比而改变。分类样本量低于 20 时 MUST 同样返回「样本不足」，MUST NOT 显示任何分类百分比。外部指标族 MUST NOT 返回分类矩阵，MUST 明确标记为不适用。按运行或按会话集查询时 MUST 保持变更前的行为。

#### Scenario: 样本充足

- **WHEN** 某运行有至少 20 条人工标注且判官结论可配对
- **THEN** 系统 MUST 返回一致率、样本量与逐条分歧明细

#### Scenario: 按会话集样本充足

- **WHEN** 一组会话有至少 20 条人工标注且判官结论可配对
- **THEN** 系统 MUST 返回该会话集的一致率、样本量与逐条分歧明细

#### Scenario: 按校准样本充足

- **WHEN** 一组校准样本有至少 20 条具备期望、可配对人工标签与有效判官结论的样本
- **THEN** 系统 MUST 返回该样本集的一致率、样本量与逐条分歧明细，MUST NOT 要求这些会话带运行关联

#### Scenario: 内部样本返回分类一致性

- **WHEN** 一组内部 `verdict3` 校准样本至少 20 条可配对，且人工标签与判官结论的类目均在 `solved` / `partial` / `unsolved` 内
- **THEN** 系统 MUST 返回 3×3 混淆计数矩阵、分类一致率、Cohen's κ、加权 F1 与分类样本量，且二元通过率字段的语义与数值 MUST 与变更前一致

#### Scenario: 人工标签不在可比类目

- **WHEN** 某条可配对样本的人工标签为 `unsafe` 或 `abstain`
- **THEN** 该条 MUST NOT 计入分类混淆矩阵与分类一致率，响应 MUST 返回排除条数并说明原因；二元通过率口径 MUST 保持变更前行为

#### Scenario: 分类样本不足

- **WHEN** 可进入分类比较的样本少于 20 条
- **THEN** 系统 MUST 返回「样本不足」，MUST NOT 显示分类一致率、Cohen's κ 或加权 F1，MUST NOT 以 0% 伪装结果

#### Scenario: 外部指标族不适用分类矩阵

- **WHEN** 校准对象属于外部 `answer_accuracy` 指标族
- **THEN** 响应 MUST NOT 返回分类混淆矩阵，MUST 明确标记分类一致性不适用，外部二元配对行为 MUST 与变更前一致

#### Scenario: 分类指标不进入指标与发布证据

- **WHEN** 管理员读取样本级校准结果
- **THEN** 分类一致率、Cohen's κ 与加权 F1 MUST 只用于评估判官口径，MUST NOT 进入任何指标、发布证据或告警判定

#### Scenario: 旧口径保持不变

- **WHEN** 管理员按运行或按会话集查询校准
- **THEN** 行为 MUST 与变更前一致，MUST NOT 因分类对比改变原结果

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
