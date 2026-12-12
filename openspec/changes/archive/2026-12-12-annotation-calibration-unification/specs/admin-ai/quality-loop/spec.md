# Spec Delta

## ADDED Requirements

### Requirement: 标注来源必须数据驱动且不得依赖本地文件

标注队列与判官校准 SHALL 只从数据库读取会话、消息、判官评分与运行结果；MUST NOT 依赖本地文件、文件名约定或代码内默认路径；工作表（JSONL）只允许作为可选的导出视图，MUST NOT 成为标注或校准的前置条件。新建一批标注 MUST NOT 需要修改代码或重启服务。

#### Scenario: 本地工具目录不存在

- **WHEN** 仓库工具目录被移走、未打包或部署镜像内不存在
- **THEN** 标注队列与判官校准 MUST 完整可用，MUST NOT 因缺少文件而报错或返回空集

#### Scenario: 新建一批标注

- **WHEN** 管理员开始新一批人工标注
- **THEN** 队列 MUST 直接返回数据库样本，无需修改代码、改默认路径或重启服务

#### Scenario: 本地存在旧工作表

- **WHEN** 服务器磁盘上仍存在历史工作表文件
- **THEN** 队列 MUST NOT 将其作为样本来源，数据库 MUST 仍是唯一来源

### Requirement: 评测会话必须持久化运行与用例关联

评测运行产生的会话 SHALL 持久化运行标识与用例标识；系统 MUST 能由一条标注直接回答其所属运行与用例；判官校准的配对 MUST NOT 依赖运行报告文件。

#### Scenario: 运行产生会话

- **WHEN** 评测运行创建会话与回答
- **THEN** 会话 MUST 记录运行标识与用例标识

#### Scenario: 标注可溯源

- **WHEN** 查询一条由会话派生的标注
- **THEN** 系统 MUST 返回其所属运行标识与用例标识，MUST NOT 要求人工翻阅报告文件

#### Scenario: 配对不依赖报告文件

- **WHEN** 运行报告文件不存在或已被清理
- **THEN** 判官校准 MUST 仍能按数据库中的运行与用例关联完成配对

## MODIFIED Requirements

### Requirement: 生产标注样本必须从生产会话派生且可复现

系统 SHALL 一律从数据库的生产会话与消息派生标注样本，MUST NOT 以本地工作表作为样本来源；同一参数在同一天、多实例与重复请求下 MUST 返回一致结果。样本 SHALL 记录会话、轮次、问答、意图、语言与流量来源（real/sim/acceptance）。生产环境默认 MUST 只取 real 流量；sim 与 acceptance 流量 MUST 由调用方显式选择后才进入样本。无符合条件会话时 MUST 返回空集与原因，MUST NOT 以文件缺失或空样本报错。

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

### Requirement: 会话级标注必须可归属且与质量口径隔离

会话级标注 SHALL 以「会话 + 轮次 + 标注者」为唯一键落库，并记录标注者、指南版本、来源与时间；样本由评测运行时产生的，MUST 同时记录所属运行与用例。有运行或用例关联的会话标注 SHALL 可作为判官校准输入；无运行关联的会话标注 MUST NOT 静默计入校准，页面 MUST 明示不可用。会话级标注 MUST NOT 进入任何质量指标或发布证据。导出 SHALL 覆盖完整已标注集，MUST NOT 因分页静默截断。

#### Scenario: 两名管理员标注同一会话

- **WHEN** 两名管理员标注同一会话的同一轮次
- **THEN** 两条标注 MUST 并存且各自可归属

#### Scenario: 保存不存在的轮次

- **WHEN** 保存的会话或轮次不在当前样本中
- **THEN** 系统 MUST 返回 404 且 MUST NOT 写入错误作用域

#### Scenario: 有运行关联的会话参与校准

- **WHEN** 会话由评测运行产生且已有该运行的人工标注
- **THEN** 判官校准 MUST 使用这些标注计算一致率，MUST NOT 因作用域是会话而排除

#### Scenario: 无运行关联的会话不参与校准

- **WHEN** 会话没有对应的评测运行或判官结论
- **THEN** 校准 MUST 明示该批标注不可用于校准，MUST NOT 静默计入分母

#### Scenario: 指标与校准隔离

- **WHEN** 系统计算质量指标或判官校准
- **THEN** 标注 MUST NOT 进入任何质量指标或发布证据；校准 MUST 只采用有运行关联的会话标注，无运行关联的标注 MUST NOT 静默计入一致率

#### Scenario: 导出已标注样本

- **WHEN** 管理员导出已标注样本
- **THEN** 导出 MUST 包含完整已标注集，MUST NOT 只导出当前分页

### Requirement: 标注必须可归属且不污染指标

人工标注 SHALL 落库并记录标注者、指南版本、来源（人工或预标注）、置信度与所属目标，同一目标、轮次与标注者 MUST 唯一；标注 MUST 只用于校准判官。MUST NOT 仅以本地文件存储，MUST NOT 让预标注与人工标注无法区分，MUST NOT 让标注进入任何质量指标。

#### Scenario: 两人标注同一用例

- **WHEN** 两名管理员标注同一运行的同一用例
- **THEN** 两条标注 MUST 并存且各自可归属

#### Scenario: 预标注

- **WHEN** 系统生成预标注
- **THEN** 其来源与置信度 MUST 被记录，人工修改后 MUST 可追溯

#### Scenario: 重复提交同一标注

- **WHEN** 同一管理员对同一目标与轮次重复提交相同标签
- **THEN** 系统 MUST 幂等处理，MUST NOT 产生第二条标注

#### Scenario: 撤销标注

- **WHEN** 管理员清空某条标注的全部标签并保存
- **THEN** 该条标注 MUST 被撤销，MUST NOT 保留为已完成状态

### Requirement: 判官校准必须可计算且可见

系统 SHALL 能按运行或按会话集计算判官结论与人工标注的一致率、样本量与分歧用例明细（含判官理由与人工备注）；样本量低于 20 时 MUST 返回「样本不足」且不下结论。校准结果 MUST 只用于评估判官。MUST NOT 在样本不足时给出百分比结论，MUST NOT 让校准结果进入任何指标或发布证据，MUST NOT 只存标注而不提供计算，MUST NOT 要求读取本地运行报告文件。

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
