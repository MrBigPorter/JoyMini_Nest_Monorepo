# admin-ai/quality-loop Specification

## Purpose

规定 admin 端反馈分诊、评测集批量跑分与 Prompt 真测试的契约，让线上质量信号能回流为可重复评测。

## Requirements

### Requirement: 反馈必须可分诊

系统 SHALL 为反馈提供 PENDING/REVIEWED/IGNORED 状态，并记录 reviewedBy/reviewedAt；分诊更新 SHALL 在同一事务内完成状态派生、状态写入与评分写入，并以版本或旧值条件检测并发冲突；认领 SHALL 记录 claimedBy/claimedAt，并与处理完成分开呈现。MUST NOT 写出互相矛盾的状态与处置组合，MUST NOT 静默覆盖负责人，MUST NOT 吞掉评分写入失败。

#### Scenario: 标记已处理

- **WHEN** 管理员点击 Reviewed
- **THEN** 记录状态与操作者，列表可筛选

#### Scenario: 并发分诊同一反馈

- **WHEN** 两个管理员同时提交对同一反馈的分诊
- **THEN** 一个成功，另一个 MUST 收到 409 并提示重读，MUST NOT 写出矛盾组合

#### Scenario: 认领但不处理

- **WHEN** 管理员认领一条反馈但未提交分诊
- **THEN** 记录认领者与时间，处理状态 MUST 保持 PENDING，MUST NOT 写入 reviewedBy

#### Scenario: 仅修改备注

- **WHEN** 管理员只修改备注而未改变判定
- **THEN** reviewedBy/reviewedAt MUST NOT 被刷新

### Requirement: 评测集必须可批量运行

系统 SHALL 支持创建评测集、批量导入用例、启动运行并查询结果；运行 MUST 异步执行，不阻塞请求。

#### Scenario: 启动评测

- **WHEN** 管理员点击启动
- **THEN** 返回 RUNNING run，UI 轮询结果

### Requirement: Prompt 测试必须真实调用模型

系统 SHALL 使用 active version 的 prompt 调用 LLM，并落 actualOutput/latencyMs。

#### Scenario: 测试 Prompt

- **WHEN** 管理员提交测试问题
- **THEN** 返回模型输出与耗时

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

### Requirement: 评测用例输入必须限长且查重

评测用例的题干、答案、标签与判分条件 SHALL 有长度上限（题干 2000 字符、答案 8000 字符、标签 20 个且每个 32 字符、必含关键词 20 个且每个 500 字符、判分条件序列化后 8KB），批量导入 MUST 按端点分档（用例 100 条以内，运行与外部结果 500 条以内），规范化后的题干 MUST 在同一数据集内查重。MUST NOT 无上限落库，MUST NOT 只对单个 DTO 设限。

#### Scenario: 超长用例

- **WHEN** 导入的题干超过上限
- **THEN** 请求 MUST 返回参数错误并指明字段，MUST NOT 截断后落库

#### Scenario: 重复题干

- **WHEN** 同一数据集内导入规范化后相同的题干
- **THEN** 系统 MUST 拒绝或标记跳过，并在结果中说明

### Requirement: 判分条件必须唯一且编辑无损

判分条件 SHALL 以 `expect` 为唯一权威字段；页面展示与编辑 MUST 以 `expect` 为准，编辑 MUST 保留 `confirmAction`、`forbidExecution`、`intent` 等非文本条件；`expected` 仅作只读兼容保留。MUST NOT 展示 `expected` 而判分读取 `expect`，MUST NOT 让一次编辑把判分条件重写为只剩关键词。

#### Scenario: 编辑期望答案

- **WHEN** 管理员编辑某用例的期望
- **THEN** 判分条件中的动作与意图字段 MUST 保留，判分读取结果与编辑内容一致

#### Scenario: 兼容字段

- **WHEN** 用例存在历史 `expected` 字段
- **THEN** 页面只读展示该字段，MUST NOT 用它替代判分

### Requirement: 评测与回归读取必须分页且有上限

运行结果与数据集用例的读取 SHALL 保留原数组字段作为当前页，并新增总数字段与页码/页大小参数（默认 50，上限 200）；运行中的结果 MUST 按创建时间倒序，使最新结果出现在第一页。MUST NOT 改变既有数组形状导致调用方破坏，MUST NOT 静默截断。

#### Scenario: 大运行读取

- **WHEN** 一次运行有 2000 条结果
- **THEN** 默认响应返回 50 条与总数 2000，页大小超过 200 MUST 返回参数错误

#### Scenario: 运行中的最新结果

- **WHEN** 运行进行中且结果持续写入
- **THEN** 第一页 MUST 包含最新结果

### Requirement: 反馈列表查询次数必须与页大小无关

反馈列表的数据库查询次数 SHALL 固定，不随页大小增长；系统 MUST 为消息上下文查询补充会话与时间的组合索引。MUST NOT 对每行执行独立查询，MUST NOT 拉取整段会话后在内存分组。

#### Scenario: 大页列表

- **WHEN** 以 100 条页大小请求反馈列表
- **THEN** 查询次数 MUST 与 10 条页大小相同

### Requirement: 日期筛选必须使用显式时区

日期筛选 SHALL 以本地日界转换为查询区间；筛选状态 MUST 在 URL 中保持日期格式。MUST NOT 把带时区的时间戳写入 URL，MUST NOT 让展示日期与查询区间相差一个时区。

#### Scenario: 本地日期筛选

- **WHEN** 中国区运营选择某一天
- **THEN** 查询区间 MUST 覆盖该本地日 00:00 到次日 00:00，刷新后筛选保持

### Requirement: 运行终态必须刷新且状态必须可解释

运行从 RUNNING 进入终态（含取消）后 SHALL 刷新数据集与基线下拉；运行卡 SHALL 展示运行标识、范围、指标族、已处理/总数与失败类别。MUST NOT 在每个渲染周期重复触发刷新，MUST NOT 只翻译状态词而不解释原因。

#### Scenario: 运行完成

- **WHEN** 轮询发现运行进入终态
- **THEN** 数据集卡片与基线下拉 MUST 各刷新一次

#### Scenario: 打开历史终态运行

- **WHEN** 管理员打开早已结束的运行
- **THEN** 系统 MUST NOT 触发刷新

### Requirement: 回归用例必须可解释

回归用例 SHALL 提供运行时间线与两次运行的差异（新增失败、修复、回退、仍失败四类）；`FIXED_PENDING_VERIFY` SHALL 由下一轮运行自动推进为关闭或打回。差异 MUST 为描述性结论，统计显著性 MUST 由配对检验负责。两次运行的差异 SHALL 附带可比性结论与判定翻转率；不可比时 MUST 明示原因并 MUST NOT 给出差异数字。MUST NOT 只提供新建规则与运行列表，MUST NOT 让人工口头确认修复，MUST NOT 在控制台声称显著改善。

#### Scenario: 查看用例历史

- **WHEN** 管理员打开某回归用例
- **THEN** 页面 MUST 展示每次运行的判定与两次运行的差异分类

#### Scenario: 待验用例

- **WHEN** 一轮运行完成且待验用例判定通过
- **THEN** 系统 MUST 自动关闭；判定失败 MUST 打回并记录回退时间

#### Scenario: 两次运行不可比

- **WHEN** 两次运行的数据快照、评估范围、指标版本、判官版本或运行模式不一致
- **THEN** 系统 MUST 列出不可比原因，MUST NOT 展示差异数字

#### Scenario: 同输入判定翻转

- **WHEN** 两次运行的判官输入与判官版本一致，但同一用例判定由通过变为失败或反之
- **THEN** 输出 MUST 给出翻转数、翻转率与方向，并 MUST 标注该翻转可能来自判官非确定性

### Requirement: 标注必须可归属且不污染指标

人工标注 SHALL 落库并记录标注者、指南版本、来源（人工或预标注）与置信度，同一运行、用例与标注者 MUST 唯一；标注 MUST 只用于校准判官。MUST NOT 仅以本地文件存储，MUST NOT 让预标注与人工标注无法区分，MUST NOT 让标注进入任何质量指标。

#### Scenario: 两人标注同一用例

- **WHEN** 两名管理员标注同一运行的同一用例
- **THEN** 两条标注 MUST 并存且各自可归属

#### Scenario: 预标注

- **WHEN** 系统生成预标注
- **THEN** 其来源与置信度 MUST 被记录，人工修改后 MUST 可追溯

### Requirement: 知识质量分必须区分解析质量与有效性

知识侧 SHALL 分别呈现解析质量（结构检查通过情况）与有效性（检索命中与引用正确）；解析质量 MUST 展示通过与否及各项检查明细，分档 MUST 与通过判据同源；版本 MUST 区分生效版本与最新写入版本。MUST NOT 把解析分称作检索质量，MUST NOT 用分档阈值替代通过判据，MUST NOT 让「当前版本」有两种含义。列表一行 MUST 只呈现一个质量口径并标注量纲；解析检查未采集时 MUST 显示「未采集」，MUST NOT 显示 100 分。双源相似度与审核结果 MUST 带版本与生成时间；正文已更新而审核结果版本落后时 MUST 标记「已过期」，MUST NOT 作为当前质量展示。

#### Scenario: 文档解析检查

- **WHEN** 查看某知识文档
- **THEN** 页面 MUST 展示解析通过情况与四项检查明细，MUST NOT 只给一个百分制总分

#### Scenario: 版本语义

- **WHEN** 页面展示版本
- **THEN** 生效版本与最新写入版本 MUST 分别标注

#### Scenario: 解析检查未采集

- **WHEN** 文档没有解析检查明细
- **THEN** 质量列 MUST 显示「未采集」，MUST NOT 显示 100 分或绿色通过

#### Scenario: 单行单一口径

- **WHEN** 同一文档同时存在解析分与审核相似度
- **THEN** 列表 MUST 只显示其中一种并标注量纲，另一种 MUST 放在校对视图内展示

#### Scenario: 正文更新后审核结果过期

- **WHEN** 文档正文已更新，审核结果仍对应旧版本
- **THEN** 审核结果 MUST 标记「已过期」或不再展示，MUST NOT 继续作为当前质量分值

### Requirement: 枚举与摘要字段不得有幽灵值

每个枚举值 SHALL 有产出路径与消费方；无消费方的字段 MUST 在契约注册表登记为待接入或移除；同一评分字段的不同量纲 MUST 显式标记。MUST NOT 展示永不产生的枚举值，MUST NOT 写入没有产出路径的失败类别，MUST NOT 保留只写不读的字段。

#### Scenario: 展示运行状态

- **WHEN** 页面渲染运行状态
- **THEN** 只允许出现有产出路径的状态值

#### Scenario: 评分量纲

- **WHEN** 同一评分表存在不同量纲
- **THEN** 每条记录 MUST 带量纲标识，消费方 MUST 按量纲解释

### Requirement: 判官校准必须可计算且可见

系统 SHALL 能按运行或数据集计算判官结论与人工标注的一致率、样本量与分歧用例明细（含判官理由与人工备注）；样本量低于 20 时 MUST 返回「样本不足」且不下结论。校准结果 MUST 只用于评估判官。MUST NOT 在样本不足时给出百分比结论，MUST NOT 让校准结果进入任何指标或发布证据，MUST NOT 只存标注而不提供计算。

#### Scenario: 样本充足

- **WHEN** 某运行有至少 20 条人工标注
- **THEN** 系统 MUST 返回一致率、样本量与逐条分歧明细

#### Scenario: 样本不足

- **WHEN** 人工标注少于 20 条
- **THEN** 系统 MUST 返回「样本不足」，页面 MUST NOT 显示一致率百分比

### Requirement: 批量排除必须逐条反馈结果

批量排除 SHALL 通过一次服务端批量接口完成，单次请求 MUST NOT 超过 50 条；响应 MUST 逐条给出成功标识与被跳过原因。MUST NOT 由前端并发逐条提交，MUST NOT 只返回成功数量，MUST NOT 默认排除判官失败（`MODEL_ERROR`）记录。

#### Scenario: 部分记录不可排除

- **WHEN** 一次批量排除包含已处理或不满足排除条件的记录
- **THEN** 响应 MUST 分别列出成功标识与被跳过记录的原因

#### Scenario: 超过单次上限

- **WHEN** 请求包含超过 50 条记录
- **THEN** 系统 MUST 返回参数错误，MUST NOT 截断后继续执行

#### Scenario: 包含判官失败记录

- **WHEN** 批量选择中包含判官失败记录
- **THEN** 该记录 MUST 被跳过并在结果中说明，MUST NOT 被静默排除

### Requirement: 收录判定必须状态穷尽

每条评测用例 SHALL 归入 `correct`、`incorrect`、`judge_error`（带失败类别）或 `not_applicable` 之一。失败类别 SHALL 只取既有失败枚举，MUST NOT 新增第六类。未调用过判官的用例 MUST NOT 记为判官失败，MUST NOT 伪造判官适用状态；判官给出结构化失败类别时 MUST 优先采用该类别，MUST NOT 从自由文本猜测。

#### Scenario: 无 golden 文档的负样本

- **WHEN** 用例没有期望命中文档，因而没有调用过 golden 判官
- **THEN** 收录结果 MUST 为 `not_applicable` 并记录原因，MUST NOT 为 `judge_error`

#### Scenario: 判官调用真实失败

- **WHEN** 判官端点返回超时、限流、鉴权或解析失败
- **THEN** 收录结果 MUST 为 `judge_error` 并带上对应失败类别

#### Scenario: 结构化失败类别优先

- **WHEN** 判官返回的结果同时带有结构化失败类别与自由文本原因
- **THEN** 系统 MUST 采用结构化失败类别，MUST NOT 依据文本重新归类

#### Scenario: 判官未给出结论

- **WHEN** 判官被调用但既未返回布尔结论，也未返回结构化失败类别
- **THEN** 收录结果 MUST 为 `not_applicable`，MUST NOT 归为 `output_format`

### Requirement: 评测覆盖率必须可见

每次运行 summary SHALL 含已判条数 `judgedCases` 与覆盖率 `coverage`。分母 MUST 为本次运行入库的用例条数；`coverage` MUST 等于 `judgedCases` 除以该条数并保留四位小数；条数为 0 时 MUST 返回 `null`，MUST NOT 返回 0。运行级数值 SHALL 由服务端单点计算，客户端副本 MUST 只用于对账。

#### Scenario: 部分用例被判

- **WHEN** 本次运行入库 225 条，其中 97 条得到布尔判定
- **THEN** summary MUST 含 `judgedCases: 97` 与 `coverage: 0.4311`

#### Scenario: 空运行

- **WHEN** 本次运行没有入库任何用例
- **THEN** `coverage` MUST 为 `null`，MUST NOT 为 0

#### Scenario: 历史运行缺少字段

- **WHEN** 读取改造前产生的运行
- **THEN** 覆盖率 MUST 呈现为「未记录」，MUST NOT 由其他字段推算

### Requirement: 判官原始输出必须可审计且受保留期约束

每次判官尝试 SHALL 记录原始输出、解析结果、失败类别与判官版本；原始输出超过上限时 MUST 截断并标记截断状态。原始输出 MUST 在落库前脱敏，MUST NOT 写入应用日志。读取 MUST 限定 ADMIN 与 SUPER_ADMIN。记录 MUST 按保留期清理；记录写入失败 MUST NOT 改变判分结果或使运行失败。

#### Scenario: 解析失败可复盘

- **WHEN** 判官输出无法解析
- **THEN** 该次尝试 MUST 可回查截断后的原始输出

#### Scenario: 超过保留期

- **WHEN** 尝试记录超过保留期
- **THEN** 系统 MUST 清理该记录，且 MUST NOT 影响运行级汇总

#### Scenario: 留痕写入失败

- **WHEN** 尝试记录写入失败
- **THEN** 判分结果与运行状态 MUST 保持不变，仅记录告警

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

### Requirement: 评测用量必须区分真实与估算

运行用量 SHALL 标明来源 `real`、`estimated` 或 `mixed`，并按聊天与判官分账。服务提供方返回用量时 MUST 记为真实值；未返回时 MUST 标为不可得，MUST NOT 以 0 代替真实值。预算超限时，判定依据 MUST 记录在运行摘要中，使历史运行可解释。

#### Scenario: 服务提供方返回用量

- **WHEN** 模型响应包含用量信息
- **THEN** 运行摘要 MUST 以 `real` 记录并按角色分账

#### Scenario: 用量不可得

- **WHEN** 模型响应不包含用量信息
- **THEN** 对应调用 MUST 标为不可得，MUST NOT 记为 0 token

#### Scenario: 预算超限

- **WHEN** 运行因预算停止
- **THEN** 运行摘要 MUST 记录所用预算口径与阈值，使该次停止可解释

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

### Requirement: 运行存活必须由心跳判定

运行执行期间 SHALL 至少每条用例开始时更新心跳（可节流）；清扫 SHALL 按「最近心跳（缺失时回退开始时间）超过阈值」判定，并在后台定时任务中执行。MUST NOT 按开始时间绝对时长判死，MUST NOT 让读接口触发清扫。

#### Scenario: 长任务持续运行

- **WHEN** 一次运行超过 30 分钟但心跳持续更新
- **THEN** 运行 MUST 保持 RUNNING，MUST NOT 被轮询置为 FAILED

#### Scenario: worker 已死

- **WHEN** 心跳超过阈值未更新
- **THEN** 后台清扫 MUST 将其标为 FAILED 并记录失败类别

#### Scenario: 读接口被调用

- **WHEN** 管理员打开页面轮询运行状态
- **THEN** 读接口 MUST NOT 改变任何运行状态

### Requirement: 评测标准必须版本化且随运行留存

判官标准 SHALL 为带版本号的工件；每次运行 MUST 记录判官标准版本、prompt 哈希、判官模型与供应商、采样次数、指标族与指标版本。MUST NOT 用未版本化标准产出可比较分数，MUST NOT 让缺版本的运行登记基线。

#### Scenario: 运行完成

- **WHEN** 一次运行结束
- **THEN** 上述六个字段 MUST 齐全，且 prompt 哈希可由标准文本复算

#### Scenario: 版本缺失

- **WHEN** 运行记录缺少判官标准版本
- **THEN** 该运行 MUST 被拒绝登记为基线并给出可读原因

### Requirement: 基线必须按数据集界定且仅 EXTERNAL 可登记

基线 SHALL 按数据集界定，同一数据集至多一条基线；登记 SHALL 校验运行模式为 EXTERNAL、范围为全量、数据集快照与对比基线同源、知识快照稳定、版本字段齐全且样本量达标。MUST NOT 在登记时清空其他数据集的基线，MUST NOT 让内部运行混入。

#### Scenario: 内部运行登记基线

- **WHEN** 对内部诊断运行发起基线登记
- **THEN** 系统 MUST 拒绝并说明仅 EXTERNAL 全量运行可登记

#### Scenario: 跨数据集互不影响

- **WHEN** 数据集 A 登记新基线
- **THEN** 数据集 B 的既有基线 MUST 保持不变

#### Scenario: 范围缺失

- **WHEN** 运行记录的 scope 为空或非全量
- **THEN** 登记 MUST 被拒绝

### Requirement: 写操作样本不得真实执行

涉及写操作的评测样本 SHALL 以「确认卡片是否正确生成」为通过判据，执行标志 MUST 为禁止执行。MUST NOT 在生产库对写操作样本真实下单核验；需要真实执行验收时 MUST 另立隔离环境的评测。

#### Scenario: 动作样本运行

- **WHEN** 评测样本涉及下单等写操作
- **THEN** 运行结束后 MUST NOT 存在对应的业务写操作记录

#### Scenario: 执行标志为允许

- **WHEN** 动作样本的执行标志为允许真实执行
- **THEN** 契约校验 MUST 失败并阻止该样本进入运行

### Requirement: 指标必须声明族且消费方按族分流

每次运行的 summary SHALL 声明指标族与其版本；同名 key SHALL 按族解释，消费者 MUST 按族读取。既有任务成功率语义 MUST 保持不变，并并列提供有效通过率（分子 `solved`、分母为排除判官与执行失败后的有效判定数）。MUST NOT 让界面用一族的 key 读取另一族的数字。

#### Scenario: 内部运行 summary

- **WHEN** 内部评测运行完成
- **THEN** summary MUST 带 `metricFamily=verdict3` 与 `verdict3-1`，并同时给出任务成功率与有效通过率

#### Scenario: 外部运行展示

- **WHEN** 页面展示 EXTERNAL 运行
- **THEN** 指标 MUST 以 `answer_accuracy-v3` 解释，基线下拉 MUST 显示准确率而非空值

#### Scenario: 跨族同名 key

- **WHEN** 同一 key 名在两族中含义不同
- **THEN** 返回结果 MUST 带族标识，缺标识时消费方 MUST 拒绝展示

### Requirement: 知识库回归状态必须可见

系统 SHALL 在管理端展示当前语料指纹、与上次全量的差异文档、受影响用例数与待激活文档，并区分「已覆盖」「有变更」「需先跑全量」三种状态；MUST NOT 只显示一个无法解释的分数。

#### Scenario: 有知识库变更

- **WHEN** 当前语料与上次全量不一致
- **THEN** 页面列出变更文档与受影响用例数，并提供可复制的子集执行入口

#### Scenario: 无变更

- **WHEN** 当前语料与上次全量一致
- **THEN** 页面显示「已覆盖」，受影响用例为 0

#### Scenario: 缺少全量基线

- **WHEN** 没有任何带用例快照的全量运行
- **THEN** 页面提示先执行一次全量，而不是显示空列表

### Requirement: 运行证据必须可从管理端查看

系统 SHALL 为评测运行提供证据查看入口，展示是否可用于发布及各校验项结果；不通过的项 MUST 附可读原因，不得只显示状态码。

#### Scenario: 证据通过

- **WHEN** 管理员查看一次合法全量运行的证据
- **THEN** 页面展示通过结论、运行标识、知识库指纹与服务端版本

#### Scenario: 证据不通过

- **WHEN** 运行是子集、语料不稳定或指纹与当前不一致
- **THEN** 页面逐项说明不通过原因，并提示下一步动作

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

### Requirement: 标注变更历史必须可按目标追溯

系统 SHALL 在每次标注创建或修改时写一条审计，记录目标、变更前后值与操作者；管理端 SHALL 能按标注目标查询其历史。MUST NOT 用覆盖写替代历史记录。

#### Scenario: 查询一条标注的历史

- **WHEN** 运营在标注详情中查看历史
- **THEN** 返回按时间倒序的变更记录，至少包含操作者、时间、from/to
