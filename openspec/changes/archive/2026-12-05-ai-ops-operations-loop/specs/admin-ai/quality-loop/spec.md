# Spec Delta

## ADDED Requirements

### Requirement: 评测晋升与取消必须可审计

系统 SHALL 对评测基线晋升（promote）与运行取消（cancel）写入审计，记录 actor、run 标识、from/to 状态、reason（请求携带时）、createdAt。promote MUST 只对合法状态的运行执行（已完成、外部来源、全量、语料稳定、版本齐全、样本与一致性达标）；同一运行已是基线时再次 promote MUST 幂等成功，MUST NOT 改变其他基线，MUST NOT 产生第二条审计。cancel MUST 幂等，重复取消 MUST NOT 产生第二条审计。审计写入失败 MUST NOT 阻塞操作，但 MUST 以 ERROR 告警并计入可聚合指标。

#### Scenario: promote 成功留痕

- **WHEN** 管理员对合法的外部全量运行执行 promote
- **THEN** 基线更新，审计记录操作者、run、from/to 状态与时间

#### Scenario: 重复 promote 幂等

- **WHEN** 管理员对已是基线的运行再次执行 promote
- **THEN** 基线状态不变，MUST NOT 产生第二条审计记录

#### Scenario: cancel 成功留痕且进入终态

- **WHEN** 管理员取消一个 RUNNING 运行
- **THEN** 运行进入 CANCELLED，审计记录操作者、run 与状态变化

#### Scenario: 重复 cancel 幂等

- **WHEN** 管理员对已取消的运行再次执行 cancel
- **THEN** 运行状态不变，且 MUST NOT 产生第二条审计记录

#### Scenario: 审计写入失败

- **WHEN** 审计存储写入失败
- **THEN** promote/cancel 仍然完成，系统 ERROR 告警并增加失败计数
