# Spec Delta

## MODIFIED Requirements

### Requirement: 判官校准必须可计算且可见

系统 SHALL 能按运行、按会话集或按校准样本计算判官结论与人工标注的一致率、样本量与分歧用例明细（含判官理由与人工备注）；按校准样本计算时 MUST NOT 要求会话存在运行关联。样本量低于 20 时 MUST 返回「样本不足」且不下结论。判官结论 SHALL 按指标族配对：内部运行读 `verdict`，外部运行读 `answer_verdict`；人工 `solved` 记为通过，其余记为不通过；`judge_error` 记为不可用且 MUST NOT 计入样本量。一次校准 MUST NOT 混合不同指标族。校准结果 MUST 只用于评估判官，MUST NOT 进入任何指标或发布证据，MUST NOT 依赖本地运行报告文件。数据库不可用时 MUST 返回 503 与可读原因。

#### Scenario: 样本充足

- **WHEN** 某运行有至少 20 条人工标注且判官结论可配对
- **THEN** 系统 MUST 返回一致率、样本量与逐条分歧明细

#### Scenario: 按会话集样本充足

- **WHEN** 一组会话有至少 20 条人工标注且判官结论可配对
- **THEN** 系统 MUST 返回该会话集的一致率、样本量与逐条分歧明细

#### Scenario: 按校准样本充足

- **WHEN** 一组校准样本有至少 20 条具备期望、可配对人工标签与有效判官结论的样本
- **THEN** 系统 MUST 返回该样本集的一致率、样本量与逐条分歧明细，MUST NOT 要求这些会话带运行关联

#### Scenario: 旧口径保持不变

- **WHEN** 管理员按运行或按会话集查询校准
- **THEN** 行为 MUST 与变更前一致，MUST NOT 因样本级校准改变原结果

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

## ADDED Requirements

### Requirement: 会话必须可提升为校准样本

系统 SHALL 允许管理员把一条生产会话的某一轮提升为校准样本，且 MUST 要求至少一条期望要点。样本 MUST 在提升时冻结该轮问答并记录来源会话与轮次，MUST NOT 修改原会话或原标注。同一来源会话与轮次的提升 MUST 幂等：期望一致时返回原样本且 MUST NOT 新建；期望不一致时 MUST 以冲突错误拒绝且 MUST NOT 覆盖。缺少期望、轮次不存在或轮次不可标注时 MUST 拒绝且 MUST NOT 创建样本。提升 MUST 记录审计。

#### Scenario: 首次提升

- **WHEN** 管理员对一条可标注的生产会话轮次提交至少一条期望要点
- **THEN** 系统 MUST 创建校准样本，冻结该轮的问答内容，并记录来源会话与轮次；原会话与原标注 MUST 保持不变

#### Scenario: 重复提升且期望一致

- **WHEN** 同一来源会话与轮次以相同期望再次提升
- **THEN** 系统 MUST 返回已有样本，MUST NOT 新建第二条样本

#### Scenario: 重复提升但期望不一致

- **WHEN** 同一来源会话与轮次以不同期望再次提升
- **THEN** 系统 MUST 返回 409 与可读原因，已有样本 MUST 保持不变

#### Scenario: 缺少期望

- **WHEN** 提升请求没有提供任何期望要点
- **THEN** 系统 MUST 返回 400，MUST NOT 创建样本

#### Scenario: 轮次不可标注

- **WHEN** 指定轮次不存在或不是可标注的 AI 轮次
- **THEN** 系统 MUST 返回 404，MUST NOT 创建样本

#### Scenario: 并发提升

- **WHEN** 两个管理员同时以相同期望提升同一会话同一轮次
- **THEN** 系统 MUST 只产生一个样本，双方 MUST 得到同一样本标识，MUST NOT 因唯一键冲突返回 500

### Requirement: 校准样本判分必须显式触发且可追溯

校准样本的判分 SHALL 仅由管理员显式触发的一次运行执行，MUST NOT 在保存标注或提升样本时自动触发。每次运行 MUST 钉住数据集版本、判官规范版本、prompt 指纹与模型；逐样本结果 MUST 关联运行与样本。判官调用失败 MUST 记为 `judge_error`，MUST NOT 计为通过或不通过。同一数据集同一时刻至多一条非 EXTERNAL 运行 MUST 沿用既有启动互斥约束。

#### Scenario: 显式触发判分

- **WHEN** 管理员对校准样本集显式触发判分
- **THEN** 系统 MUST 执行一次 STORED 运行，使用样本冻结的问答与期望判分，并为每个样本记录结果

#### Scenario: 保存标注不触发判分

- **WHEN** 管理员保存标注或提升样本
- **THEN** 系统 MUST NOT 自动创建或触发判分运行

#### Scenario: 判官调用失败

- **WHEN** 判官调用失败或输出无法解析
- **THEN** 该样本 MUST 记录为 `judge_error`，MUST NOT 记为通过或不通过

#### Scenario: 运行版本可追溯

- **WHEN** 判分运行完成
- **THEN** 系统 MUST 可从运行读取数据集版本、判官规范版本、prompt 指纹与模型

#### Scenario: 判分运行互斥

- **WHEN** 同一校准数据集已有非 EXTERNAL 运行处于 RUNNING
- **THEN** 新的判分触发 MUST 返回 409 并说明已有运行，MUST NOT 创建第二条运行

### Requirement: 样本级校准必须可复算且口径隔离

样本级校准 SHALL 在同一校准样本上配对判官结论与最新人工标注；只有同时具备期望、可配对人工标签与有效判官结论的样本计入 n。未提升的会话标注 MUST NOT 静默计入，页面 MUST 明示不可用原因。同一会话同一轮次多人标注时 MUST 取最新一条。`judge_error` MUST NOT 计入 n。样本量低于 20 时 MUST 返回「样本不足」且 MUST NOT 展示一致率。结果 SHALL 返回样本量、人工与判官通过率、一致率、混淆计数与逐条分歧，并 MUST 带运行标识、判官版本与数据集版本以便复算。一次校准 MUST NOT 混合不同运行或不同指标族。校准结果 MUST 只用于评估判官，MUST NOT 进入任何指标或发布证据。数据库不可用时 MUST 返回 503 与可读原因。

#### Scenario: 样本充足

- **WHEN** 至少有 20 条样本具备期望、可配对人工标签与有效判官结论
- **THEN** 系统 MUST 返回样本量、人工通过率、判官通过率、一致率、混淆计数与逐条分歧明细

#### Scenario: 样本不足

- **WHEN** 可配对样本少于 20 条
- **THEN** 系统 MUST 返回「样本不足」，页面 MUST NOT 展示一致率百分比

#### Scenario: 未提升的标注

- **WHEN** 一条会话标注没有对应的校准样本
- **THEN** 该条 MUST NOT 计入 n，响应与页面 MUST 显示不可用原因

#### Scenario: 判官失败

- **WHEN** 样本的判官结论为 `judge_error`
- **THEN** 该样本 MUST NOT 计入 n，MUST NOT 计为通过或不通过

#### Scenario: 标签更新取最新

- **WHEN** 同一会话同一轮次存在多名管理员的人工标注
- **THEN** 校准 MUST 使用最新一条人工标签，MUST NOT 按标注条数重复计入

#### Scenario: 多次判分不混合

- **WHEN** 同一样本出现在多次判分运行中
- **THEN** 一次校准 MUST 只使用指定运行的结果，并在响应中返回该运行标识与判官版本，MUST NOT 混合不同运行

#### Scenario: 数据库不可用

- **WHEN** 样本级校准查询因数据库不可用失败
- **THEN** 系统 MUST 返回 503 与可读原因并记录日志，MUST NOT 以空样本或 0% 伪装成功
