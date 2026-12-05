# Spec Delta

## MODIFIED Requirements

### Requirement: 评测失败必须可见

系统 SHALL 在 run 级失败（入队失败、预算耗尽、未捕获异常、心跳超时、判官整体不可用或连续失败达阈值）时标记 FAILED，并保存失败类别与已处理/总数。单条判官或执行失败 MUST NOT 使整单 FAILED，MUST 逐条留痕后继续；运行完成时 summary MUST 保留已判分计数，使未判分条目可解释。全部判官尝试均失败（`judgeAttempted > 0` 且有效判定数为 0）MUST 视为整体不可用：run MUST 标 FAILED 或在 summary 明确 `judgeUnavailable=true`，`accuracy` MUST 为 null 或未知，MUST NOT 以 `0/0` 或 0% 呈现。

队列监听器处理失败时，MUST 记录失败原因与运行标识，运行查询接口 MUST 能返回该原因。

#### Scenario: judge 不可用

- **WHEN** judge 整体不可用或连续失败达到阈值
- **THEN** run.status=FAILED，summary 中失败类别与已处理/总数可见

#### Scenario: 单条判官失败

- **WHEN** 单条判官调用失败但后续调用成功
- **THEN** run 继续执行并最终 COMPLETED，该条记为 `judge_error`

#### Scenario: 已完成仍有未判分条目

- **WHEN** run 状态为 COMPLETED 但存在未判分条目
- **THEN** summary MUST 通过有效判定数与判官失败率解释差额，MUST NOT 只给出一个总数

#### Scenario: 全部判官尝试失败

- **WHEN** 一次运行的全部判官尝试均失败（例如 250/250 为 `output_format`）
- **THEN** run MUST 标 FAILED 或 summary 明确 `judgeUnavailable=true`，`accuracy` MUST 为 null 或未知，MUST NOT 呈现 `0/0` 或 0% 作为结论

#### Scenario: 读取整体不可用运行

- **WHEN** 页面或接口读取 `judgeUnavailable=true` 的运行
- **THEN** MUST 显示判官不可用，MUST NOT 把 `0/0` 准确率呈现为有效结论

#### Scenario: 监听器处理失败

- **WHEN** 评测队列监听器处理作业时抛错
- **THEN** 运行记录保留失败原因与运行标识，查询接口可返回该原因

### Requirement: 评测启动必须互斥且幂等

同一数据集 SHALL 至多存在一条非 EXTERNAL 的 RUNNING 运行，该约束 MUST 由数据库唯一约束保证；启动冲突时 MUST 返回 409 并说明已有运行。MUST NOT 仅依赖应用层先查后写，MUST NOT 因并发请求创建第二条运行或投递第二个任务。

同一队列作业重复投递时 MUST 只执行一次；processor 抛错时运行 MUST 进入可解释的终态，MUST NOT 永久停留在 RUNNING。

#### Scenario: 并发启动

- **WHEN** 两个请求同时启动同一数据集
- **THEN** 一个成功、一个返回 409，且只投递一个执行任务

#### Scenario: EXTERNAL 运行

- **WHEN** 启动 EXTERNAL 全量运行
- **THEN** 该运行 MUST NOT 占用内部运行的单实例约束

#### Scenario: 队列作业重复投递

- **WHEN** 同一评测运行的任务被重复投递
- **THEN** 只执行一次，MUST NOT 产生第二份结果或审计

#### Scenario: processor 抛错

- **WHEN** 评测 processor 处理作业时抛错
- **THEN** 运行进入 FAILED 终态并记录失败原因，MUST NOT 永久停在 RUNNING
