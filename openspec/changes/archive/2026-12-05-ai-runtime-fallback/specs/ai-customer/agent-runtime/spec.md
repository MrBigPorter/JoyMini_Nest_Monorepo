# Spec Delta

## ADDED Requirements

### Requirement: 模型提供方故障必须自动降级且可观测

系统 SHALL 在主模型提供方超时、返回 5xx 或触发限流时，自动切换到已配置的备用提供方完成本轮推理；全部提供方都失败时 MUST 返回固定兜底话术并转人工，MUST NOT 向用户返回空回复或通用错误。每轮 MUST 记录实际服务的提供方与降级原因，记录 MUST 可按时间聚合。

#### Scenario: 主提供方返回 5xx

- **WHEN** 主模型提供方在一次调用中返回 5xx
- **THEN** 本轮改由备用提供方完成回答，并记录主提供方故障类型与所用备用方

#### Scenario: 主提供方超时

- **WHEN** 主提供方调用超过配置的超时时间
- **THEN** 本轮切换到备用提供方继续，并记录超时降级

#### Scenario: 全部提供方失败

- **WHEN** 主提供方与所有已配置备用提供方都调用失败
- **THEN** 返回固定兜底话术并转入人工，记录本轮失败；MUST NOT 返回空回复

#### Scenario: 主提供方恢复

- **WHEN** 主提供方在后续轮次恢复可用
- **THEN** 后续轮次优先使用主提供方，不长期停留在备用提供方

### Requirement: 推理迭代必须受限并如实标注

系统 SHALL 限制单轮工具调用循环的迭代次数；达到上限仍未收敛时 MUST 停止继续调用工具并返回明确说明，该轮 MUST 记录 `maxIterationsReached`，MUST NOT 把因触顶而截断的结果当作正常完成。

#### Scenario: 工具循环触顶

- **WHEN** 单轮工具调用循环达到上限仍未给出最终回答
- **THEN** 系统停止继续调用工具，回复中说明未能完成，并记录 `maxIterationsReached=true`

#### Scenario: 正常结束

- **WHEN** 模型在限额内给出最终回答
- **THEN** 该轮不标记 `maxIterationsReached`，按正常完成处理

## MODIFIED Requirements

### Requirement: 会话状态可从持久化存储重建

系统 SHALL 把会话级状态持久化到数据库，进程内存仅作缓存；重启后同一会话的既有状态 MUST 可恢复。无数据库环境允许降级到内存实现，但 MUST 显式告警。checkpointer 初始化失败、运行中写入失败或数据库不可达时，MUST 以 ERROR 级别告警并暴露可聚合的降级状态，MUST NOT 静默回退到内存实现继续运行；确需使用内存实现时 MUST 由显式配置开启并在启动时告警，降级运行期间 MUST 在健康检查或运行状态中可见。

#### Scenario: 重启后继续对话

- **WHEN** 服务重启后用户在同一会话继续发消息
- **THEN** 既有意图上下文、流程状态与消息历史均可用，不重新开始

#### Scenario: 无持久化能力时的降级

- **WHEN** 系统以内存实现运行
- **THEN** 启动时打出明确告警，说明重启会丢失状态

#### Scenario: 持久化初始化失败

- **WHEN** 数据库不可达导致 checkpointer 初始化失败
- **THEN** 系统以 ERROR 级别告警并暴露降级状态，MUST NOT 静默使用内存实现

#### Scenario: 运行中状态写入失败

- **WHEN** 会话状态写入 checkpointer 失败
- **THEN** 系统告警并将该轮标记为状态未持久化，MUST NOT 当作成功

#### Scenario: 显式内存模式

- **WHEN** 通过显式配置选择内存实现
- **THEN** 启动时告警，且降级状态在健康检查或运行状态中可见
