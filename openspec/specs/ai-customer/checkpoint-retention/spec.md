# ai-customer/checkpoint-retention Specification

## Purpose

约束 LangGraph 会话检查点的保留期、孤儿清理与注销/退群联动清理，避免检查点表无界增长，并防止已删除会话仍残留含对话内容的 thread 数据。

## Requirements

### Requirement: 检查点保留期必须可配置

系统 SHALL 通过配置中心提供检查点保留期，默认 90 天、合法范围 7–365 天，并复用配置中心的版本、审计与回滚能力；写入越界值 MUST 被拒绝且不落库；读取到非法或不可解析的保留期时 MUST 回落默认值并告警，MUST NOT 因此跳过每日清理。

#### Scenario: 未配置时使用默认保留期

- **WHEN** 保留期从未被运营覆盖
- **THEN** 每日清理由 90 天前的最后消息时间计算截至时间

#### Scenario: 越界写入被拒绝

- **WHEN** 管理端写入小于 7 或大于 365 的保留期
- **THEN** 接口返回 400，原配置保持不变

#### Scenario: 非法历史值回落

- **WHEN** 读取到非数字或越界的保留期
- **THEN** 按默认 90 天继续本次清理，并记录告警

### Requirement: 过期不活跃会话检查点必须被每日清理

系统 SHALL 每日清理同时满足以下条件的会话检查点：类型为 AI 或 SUPPORT、存在 thread 绑定、未处于人工处理中、会话未失效、最后消息时间早于保留期截至时间（无最后消息时取创建时间）。清理 MUST 先以 CAS 解除会话的 thread 绑定，成功后才删除该 thread 的检查点；每批至多 200 条、单次运行至多 10 批。最近活跃或人工处理中的会话 MUST NOT 被清理。

#### Scenario: 过期会话被清理

- **WHEN** 会话最后消息时间早于截至时间且无人处理
- **THEN** 该会话的 thread 绑定被置空，三张检查点表中该 thread 的记录为 0

#### Scenario: 活跃会话保留

- **WHEN** 会话在保留期内仍有消息
- **THEN** 该会话的 thread 绑定与检查点保持不变

#### Scenario: 转人工会话保留

- **WHEN** 会话已分配给人工处理
- **THEN** 即使超过保留期也不清理该检查点

#### Scenario: 并发激活时跳过

- **WHEN** 解除绑定前会话恰好产生新消息，CAS 更新未命中
- **THEN** 本次跳过该会话，不删除其检查点

#### Scenario: 删除失败留痕

- **WHEN** 解除绑定成功但删除该 thread 的检查点失败
- **THEN** 记录失败计数，后续孤儿扫描仍可发现并清理该 thread

### Requirement: 孤儿检查点必须被清理

系统 SHALL 定期删除三张检查点表中 thread 在会话数据中已不存在的记录，每批至多 500 个 thread；清理 MUST 幂等，重复执行 MUST NOT 产生额外影响；系统 MUST 暴露当前孤儿 thread 数量。

#### Scenario: 孤儿检查点归零

- **WHEN** 检查点表中存在会话已删除的 thread
- **THEN** 清理后该 thread 的三表记录为 0，孤儿数量为 0

#### Scenario: 正常会话的 thread 保留

- **WHEN** thread 仍被某个会话引用
- **THEN** 清理不删除该 thread

#### Scenario: 重复执行无副作用

- **WHEN** 同一批孤儿连续清理两次
- **THEN** 第二次不产生额外删除或错误

#### Scenario: backlog 可观测

- **WHEN** 存在尚未清理的孤儿 thread
- **THEN** 孤儿数量指标反映当前积压值

### Requirement: 注销与最后一人退群必须解除检查点绑定

注销账号时系统 SHALL 清理该用户个人 AI 会话对应的检查点；群聊仅剩最后一名成员退出而解散时 SHALL 清理该会话检查点。清理 MUST 在会话数据事务提交后执行；失败 MUST NOT 回滚或阻断注销与退群主流程，且 MUST 留下可观测信号。仍有其他成员的会话 MUST NOT 清理。

#### Scenario: 注销清理个人会话检查点

- **WHEN** 用户注销且其个人 AI 会话被删除
- **THEN** 对应 thread 的检查点被清理

#### Scenario: 最后一人退群清理检查点

- **WHEN** 群聊最后一名成员退出导致会话解散
- **THEN** 该会话的检查点被清理

#### Scenario: 共享会话不清理

- **WHEN** 用户注销或退群后会话仍有其他成员
- **THEN** 该会话的检查点与其他成员的上下文保持不变

#### Scenario: 清理失败不影响主流程

- **WHEN** 检查点清理在事务提交后抛错
- **THEN** 注销或退群仍返回成功，失败被记录并可观测

### Requirement: 清理必须并发安全、可观测且可一键关闭

每日任务 MUST 通过分布式锁保证同一时刻仅一个实例执行；系统 SHALL 提供默认关闭的开关，关闭时每日任务与注销/退群清理入口 MUST 完全 no-op；checkpointer 处于内存降级时 MUST no-op。删除数与失败数 MUST 可按清理范围聚合，孤儿数量 MUST 以 gauge 暴露。

#### Scenario: 多实例只执行一份

- **WHEN** 多个实例同时触发每日任务
- **THEN** 同一轮只有一个实例执行清理，其余直接跳过

#### Scenario: 开关关闭完全停止

- **WHEN** 保留清理开关为关闭
- **THEN** 每日任务与注销/退群清理均不删除任何检查点

#### Scenario: 内存降级时跳过

- **WHEN** checkpointer 降级为内存实现
- **THEN** 清理直接跳过，不访问检查点表

#### Scenario: 指标可聚合

- **WHEN** 一轮清理完成
- **THEN** 按清理范围统计的删除数、失败数与孤儿数量均可被指标系统读取
