# Spec Delta

## ADDED Requirements

### Requirement: 生产标注样本必须从生产会话派生且可复现

系统 SHALL 在无法解析本地工作表时，从生产会话与消息派生标注样本；同一参数在同一天、多实例与重复请求下 MUST 返回一致结果。样本 SHALL 记录会话、轮次、问答、意图、语言与流量来源（real/sim/acceptance）。无符合条件会话时 MUST 返回空集与原因，MUST NOT 以文件缺失或空样本报错。

#### Scenario: 生产镜像没有工作表

- **WHEN** 标注队列请求无法解析到任何本地工作表
- **THEN** 系统 MUST 返回 200，样本来自生产会话，且 MUST NOT 依赖镜像内文件

#### Scenario: 本地有工作表

- **WHEN** 本地存在可解析的日期型工作表
- **THEN** 队列 MUST 继续读取工作表，生产派生 MUST NOT 覆盖工作表模式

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

### Requirement: 会话级标注必须可归属且与质量口径隔离

会话级标注 SHALL 以 `conversation:<会话id>` 为作用域落库，同一会话、轮次与标注者 MUST 唯一，并记录标注者、指南版本、来源与时间。会话级标注 MUST 只用于运营复核与导出，MUST NOT 作为判官校准输入，MUST NOT 进入任何质量指标或发布证据。导出 SHALL 覆盖完整已标注集，MUST NOT 因分页静默截断。

#### Scenario: 两名管理员标注同一会话

- **WHEN** 两名管理员标注同一会话的同一轮次
- **THEN** 两条标注 MUST 并存且各自可归属

#### Scenario: 保存不存在的轮次

- **WHEN** 保存的会话或轮次不在当前样本中
- **THEN** 系统 MUST 返回 404 且 MUST NOT 写入错误作用域

#### Scenario: 指标与校准隔离

- **WHEN** 系统计算质量指标或判官校准
- **THEN** `conversation:` 作用域的标注 MUST NOT 参与分子、分母或一致率计算

#### Scenario: 导出已标注样本

- **WHEN** 管理员导出已标注样本
- **THEN** 导出 MUST 包含完整已标注集，MUST NOT 只导出当前分页
