# Spec Delta

## MODIFIED Requirements

### Requirement: 评测失败必须可见

系统 SHALL 在 run 级失败（入队失败、预算耗尽、未捕获异常、心跳超时、判官整体不可用或连续失败达阈值）时标记 FAILED，并保存失败类别与已处理/总数。单条判官或执行失败 MUST NOT 使整单 FAILED，MUST 逐条留痕后继续；运行完成时 summary MUST 保留已判分计数，使未判分条目可解释。全部判官尝试均失败（`judgeAttempted > 0` 且有效判定数为 0）MUST 视为整体不可用：run MUST 标 FAILED 或在 summary 明确 `judgeUnavailable=true`，`accuracy` MUST 为 null 或未知，MUST NOT 以 `0/0` 或 0% 呈现。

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

### Requirement: 判官输出必须受结构化约束且可降级

判官调用 SHALL 优先请求结构化（JSON）输出并校验必需字段；校验失败 SHALL 回退既有文本解析，MUST NOT 直接判为失败。服务提供方不支持结构化输出时 MUST 能通过开关退回纯文本模式，MUST NOT 使整条评测链路失败。解码约束或提示词变化 MUST 上调判官版本号。网络不可达或 5xx MUST 记为 `judge_error`（失败类别 `network`）并计入判官失败率，MUST NOT 静默降级为 0 分或空结论。

#### Scenario: 结构化输出正常

- **WHEN** 服务提供方接受结构化输出请求并返回合法 JSON
- **THEN** 系统 MUST 使用校验后的字段，MUST NOT 再次依赖文本提取

#### Scenario: 服务提供方不支持

- **WHEN** 服务提供方以 4xx 拒绝结构化输出请求
- **THEN** 系统 MUST 退回纯文本解析，本次判官调用 MUST NOT 因此失败

#### Scenario: 回退后仍无法解析

- **WHEN** 结构化校验与文本解析都未得到结论
- **THEN** 收录结果 MUST 为 `judge_error`，失败类别为输出格式

#### Scenario: 判官网络不可达

- **WHEN** 判官请求遇到网络不可达、连接中断或 5xx
- **THEN** 该条 MUST 记为 `judge_error`，失败类别为 `network`，并计入判官失败率；MUST NOT 静默降级为 0 分或空结论
