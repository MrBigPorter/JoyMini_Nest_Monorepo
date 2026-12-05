# admin-ai/kb-regression Specification

## Purpose
规定知识库变更如何被识别为一次可回归的差异，如何只跑受影响的用例，以及发布前如何用一次可核验的运行证明「当前语料上的回归达标」。

## Requirements

### Requirement: 语料指纹必须只反映服务中内容

系统 SHALL 对每篇正在服务的文档取 `docId`、`locale`、`activeVersion`、活跃分块哈希与分块数，排序后计算整体指纹；MUST NOT 把时间戳、名称、关键词或更新时间计入哈希。存在未激活新版本或索引未完成的文档 MUST 单独标记为待激活，不进入服务中语料指纹。

#### Scenario: 相同状态幂等

- **WHEN** 连续两次请求且期间无写入
- **THEN** 两次返回的语料指纹相同

#### Scenario: 只改元数据

- **WHEN** 文档名称或关键词被修改而正文与激活版本未变
- **THEN** 语料指纹不变

#### Scenario: 上传未激活

- **WHEN** 新版本已落库但尚未激活
- **THEN** 该文档出现在待激活列表，服务中语料指纹暂不变化

#### Scenario: 激活新版本

- **WHEN** 新版本完成激活并成为服务中版本
- **THEN** 语料指纹随活跃分块变化

### Requirement: 指纹查询必须只读且不暴露正文

系统 SHALL 提供只读的语料指纹查询，返回整体指纹、逐文档指纹明细、待激活标记与生成时间；MUST NOT 返回文档正文、密钥或内部存储路径。

#### Scenario: 查询指纹

- **WHEN** 管理员打开知识库回归状态
- **THEN** 能读到整体指纹与每篇文档的版本、分块数与哈希

#### Scenario: 响应不含正文

- **WHEN** 任意角色调用该查询
- **THEN** 响应中不存在正文或分块内容字段

### Requirement: 变更文档必须映射到受影响用例

系统 SHALL 用上一次全量运行的用例快照建立 `docId` 到用例的映射：知识题按期望文档取交集，多轮题按已生成用例的期望文档并集取交集。负样本 MUST NOT 默认纳入；被删除文档对应的用例 MUST 纳入，作为最有价值的信号。

#### Scenario: 只改两篇文档

- **WHEN** 变更集合为两篇文档
- **THEN** 只返回期望文档落在该集合内的知识与多轮用例

#### Scenario: 删除文档

- **WHEN** 某文档被删除或停用
- **THEN** 期望该文档的用例全部纳入受影响集合

#### Scenario: 没有全量基线

- **WHEN** 尚不存在带用例快照的全量运行
- **THEN** 系统明确返回「需先跑一次全量」，不得猜测映射

### Requirement: 子集运行必须与全量隔离

系统 SHALL 通过文档集合与环境标记执行子集，子集结果 MUST 落在以本次用例集合指纹命名的独立数据集；子集运行 MUST NOT 被登记为基线，MUST NOT 与全量运行直接计算跨运行差值。

#### Scenario: 执行子集

- **WHEN** 指定变更文档并标记为子集运行
- **THEN** 只执行受影响用例，并写入独立数据集

#### Scenario: 尝试把子集登记为基线

- **WHEN** 对子集运行调用基线登记
- **THEN** 登记被拒绝，并说明子集不能作为基线

### Requirement: 回归状态必须实时反映与上次全量的差异

系统 SHALL 提供状态查询，实时比较当前语料指纹与上次全量运行记录的知识库快照，返回变更文档、受影响用例数、待激活文档与最近一次子集结果。发布事件 MUST 只作为通知，MUST NOT 作为状态来源。

#### Scenario: 激活后查看状态

- **WHEN** 知识库完成一次激活
- **THEN** 状态显示变更文档与需要重跑的用例数

#### Scenario: 无变化

- **WHEN** 当前指纹与上次全量一致
- **THEN** 状态显示「已覆盖」，受影响用例为 0

### Requirement: 发布证据必须可核验

系统 SHALL 为指定运行输出发布证据，至少校验：运行已完成、来源为外部 harness、scope 为全量、运行期间语料指纹稳定、记录的指纹等于当前指纹、判官错误率达标、实际执行用例数达到数据集用例数、证据携带完整版本清单。`codeSha` MUST 以服务端健康检查返回值为准；清单中的 `kbVer`、`promptVer`、`indexVer` 与当前语料、生效提示词、索引激活版本不一致时 MUST 判定不通过。任一不满足 MUST 返回不通过及可读原因。运行报告 MUST 声明自身有效（`valid`）；全量请求失败（全 403、超时或 0 有效样本）MUST 标 `valid=false` 并让 harness 非零退出，MUST NOT 产出 0 命中结论作为证据；部分失败但有效样本大于 0 时 MUST 标 `valid=true` 且失败数可见。

#### Scenario: 合法证据

- **WHEN** 一次全量外部运行在稳定语料上完整完成、指标达标且版本清单齐全一致
- **THEN** 证据返回通过，并列出运行、指纹、服务端版本与版本清单

#### Scenario: 语料在运行中变化

- **WHEN** 运行期间激活了新版本导致快照不稳定
- **THEN** 证据不通过，要求重跑

#### Scenario: 大量跳过

- **WHEN** 运行只执行了数据集中的一部分用例
- **THEN** 证据不通过，不得用剩余用例的高通过率代替全量

#### Scenario: 全量请求失败

- **WHEN** 离线回归的全部请求失败（例如 129/129 为 403）或有效样本为 0
- **THEN** 报告 MUST 标 `valid=false` 且 harness 以非零退出，该报告 MUST NOT 作为证据

#### Scenario: 部分请求失败

- **WHEN** 部分请求失败但有效样本大于 0
- **THEN** 报告 MUST 标 `valid=true` 且失败数可见，证据仍需满足其余校验

#### Scenario: 版本清单缺失

- **WHEN** 证据未携带版本清单，或清单中的任一项与当前服务不一致
- **THEN** 证据不通过，并列出缺失或不一致的版本项

### Requirement: 发布必须绑定完整版本清单

系统 SHALL 在每次发布时生成并持久化版本清单，至少包含 `codeSha`、`kbVer`、`promptVer`、`indexVer` 四项，并随发布证据返回。版本清单 MUST 以「环境 + `codeSha`」为幂等键：同一环境同一代码版本重复发布 MUST 得到一致清单，MUST NOT 产生两份并存清单。任一版本缺失、读取失败（不可达、超时、结构不符）或与实际服务不一致时，enforce 模式 MUST 阻断部署，advisory 模式 MUST 报告不通过并列出异常项，MUST NOT 跳过该项或填入默认值。清单 MUST 随发布记录持久化；回滚到缺少清单的旧版本 SHALL 允许，但发布记录 MUST 显式标记「清单缺失」。

#### Scenario: 四元组齐全

- **WHEN** 发布的 `codeSha`、`kbVer`、`promptVer`、`indexVer` 均可读取且与实际服务一致
- **THEN** 版本清单写入发布记录，发布证据返回该清单并判定通过

#### Scenario: 版本与证据不一致

- **WHEN** 任一项版本与实际服务或证据记录的值不同
- **THEN** 证据不通过，并列出不一致的版本项与两侧取值

#### Scenario: 版本读取失败

- **WHEN** 任一版本来源不可达、超时或返回结构不符
- **THEN** 校验失败并给出原因，MUST NOT 跳过该项，MUST NOT 以默认值或缓存值代替

#### Scenario: 重复发布同一代码版本

- **WHEN** 同一环境用同一 `codeSha` 再次发布
- **THEN** 生成的版本清单与首次一致，且 MUST NOT 并存两份清单

#### Scenario: 回滚到缺少清单的版本

- **WHEN** 回滚到没有版本清单的旧发布
- **THEN** 允许回滚，且发布记录 MUST 显式标记「清单缺失」，MUST NOT 静默当作完整清单

### Requirement: 证据门禁必须区分告警与阻断

部署流程 SHALL 在 advisory 模式下只报告证据不通过，在 enforce 模式下阻止部署；默认 MUST 为 advisory。运行标识 MUST 来自本次部署输入或提交信息中的显式标记。

门禁模式 MUST 由应用侧显式发布开关控制，并作为单一真源：开关关闭（默认）时门禁为 advisory，开启时为 enforce。发布证据 MUST 返回当前发布开关值（`releaseGateMode`）；开关缺失时证据 MUST 返回 `advisory`。部署判定 MUST 优先使用证据中的合法值；证据不可达或字段缺失时才按「本次部署输入 → 仓库变量 → advisory」回落；证据中的值非法时 MUST 按 advisory 并告警，MUST NOT 回落到更严格的输入。开关状态变更 MUST 写入审计（操作者、from/to、时间），并从下一轮发布起生效。

#### Scenario: advisory 模式

- **WHEN** 证据不通过且门禁为 advisory
- **THEN** 部署继续，并输出不通过原因

#### Scenario: enforce 模式

- **WHEN** 证据不通过且门禁为 enforce
- **THEN** 部署失败，并指向证据端点

#### Scenario: 应用开关优先

- **WHEN** 证据返回合法的 `releaseGateMode`，且与部署输入或仓库变量不一致
- **THEN** 部署按证据中的应用开关值判定

#### Scenario: 开关关闭

- **WHEN** 应用开关未开启
- **THEN** 证据返回 advisory，部署按 advisory 执行，证据不通过只告警

#### Scenario: 开关开启

- **WHEN** 应用开关已开启且证据不通过
- **THEN** 下一轮部署被阻断，并给出不通过原因

#### Scenario: 开关配置非法

- **WHEN** 应用开关值无法识别
- **THEN** 回落 advisory 并告警，MUST NOT 阻断部署，MUST NOT 回落到部署输入或仓库变量

#### Scenario: 证据或开关值读取失败

- **WHEN** 证据端点不可达，或证据中没有可识别的 `releaseGateMode`
- **THEN** 按部署输入、仓库变量、advisory 的顺序回落，MUST NOT 阻断部署，并记录回落原因

#### Scenario: 开关切换可追溯

- **WHEN** 管理员切换发布开关
- **THEN** 审计记录操作者、from/to 与时间，切换对下一轮发布生效

### Requirement: 被测服务端必须暴露代码版本标识

被测服务端 SHALL 在健康检查中返回本次运行的代码版本；harness MUST 优先记录服务端返回的版本，并在与待发布版本不一致时使证据无效。

#### Scenario: 采集服务端版本

- **WHEN** harness 开始运行
- **THEN** 运行记录包含服务端返回的代码版本

#### Scenario: 版本不一致

- **WHEN** 证据中的服务端版本与待发布版本不同
- **THEN** 证据不通过，不得证明待发布代码已被验证

### Requirement: 回归子集必须可由管理端受控触发

管理端 SHALL 允许 ADMIN/SUPER_ADMIN 在存在变更文档时触发子集回归。触发参数 MUST 由服务端从当前回归状态与服务端配置派生，MUST NOT 接受客户端提供的 `docIds`、`baseRunId`、仓库、分支或 API 基址。同一目标 API MUST 同时只允许一个在途触发；每次触发 MUST 写操作日志；开关关闭时 MUST NOT 派发。

#### Scenario: 管理员触发子集

- **WHEN** ADMIN 在存在变更文档时触发子集回归
- **THEN** 返回 202、触发记录与对应 GitHub 运行链接

#### Scenario: 只读角色触发

- **WHEN** VIEWER 调用触发接口
- **THEN** 返回 403，且不产生触发记录

#### Scenario: 客户端试图指定参数

- **WHEN** 请求携带自定义的 `docIds`、`baseRunId` 或 API 基址
- **THEN** 这些值被忽略，实际输入全部来自服务端派生

#### Scenario: 已有在途触发

- **WHEN** 同一目标 API 已存在进行中的触发
- **THEN** 返回 409，并给出该触发与对应 GitHub 运行信息

#### Scenario: 前置条件不满足

- **WHEN** 没有全量基线、当前无变更、存在待激活文档或受影响用例为 0
- **THEN** 返回 400，并给出对应的可读原因

#### Scenario: GitHub 派发失败

- **WHEN** GitHub API 超时或返回错误
- **THEN** 触发记录标记为失败并释放在途占位，返回 502，管理员可立即重试

#### Scenario: 开关关闭

- **WHEN** `EVAL_TRIGGER_ENABLED` 未开启
- **THEN** 触发接口返回 403，管理端不渲染触发按钮

#### Scenario: 运行完成

- **WHEN** 触发的 GitHub 运行结束
- **THEN** 触发记录进入成功或失败终态，操作日志包含操作人、运行链接与结论
