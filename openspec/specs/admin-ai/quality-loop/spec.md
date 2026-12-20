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

#### Scenario: 显式删除标注

- **WHEN** 管理员通过删除接口撤销自己在该目标与轮次的标注
- **THEN** 该条标注 MUST 被删除并记录删除审计；无标注时 MUST 幂等返回待标注状态，目标或轮次不存在时 MUST 返回 404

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

系统 SHALL 能按运行、按会话集或按校准样本计算判官结论与人工标注的一致率、样本量与分歧用例明细（含判官理由与人工备注）；按校准样本计算时 MUST NOT 要求会话存在运行关联。样本量低于 20 时 MUST 返回「样本不足」且不下结论。判官结论 SHALL 按指标族配对：内部运行读 `verdict`，外部运行读 `answer_verdict`；人工 `solved` 记为通过，其余记为不通过；`judge_error` 记为不可用且 MUST NOT 计入样本量。一次校准 MUST NOT 混合不同指标族。校准结果 MUST 只用于评估判官，MUST NOT 进入任何指标或发布证据，MUST NOT 依赖本地运行报告文件。数据库不可用时 MUST 返回 503 与可读原因。

按校准样本查询且指标族为内部 `verdict3` 时，系统 SHALL 在二元通过率之外返回分类一致性：以判官 `solved` / `partial` / `unsolved` 与人工 `solved` / `partial` / `unsolved` 为类目的混淆计数矩阵、分类一致率、Cohen's κ、加权 F1 与参与分类比较的样本量。人工 `unsafe` / `abstain` MUST NOT 映射到上述三类，MUST 单独计数并在排除条数中说明原因。分类指标 MUST 与二元字段基于同一批可配对样本；二元字段 `agreementRate`、`humanPassRate`、`judgePassRate` 的语义与数值 MUST NOT 因分类对比而改变。分类样本量低于 20 时 MUST 同样返回「样本不足」，MUST NOT 显示任何分类百分比。外部指标族 MUST NOT 返回分类矩阵，MUST 明确标记为不适用。按运行或按会话集查询时 MUST 保持变更前的行为。

#### Scenario: 样本充足

- **WHEN** 某运行有至少 20 条人工标注且判官结论可配对
- **THEN** 系统 MUST 返回一致率、样本量与逐条分歧明细

#### Scenario: 按会话集样本充足

- **WHEN** 一组会话有至少 20 条人工标注且判官结论可配对
- **THEN** 系统 MUST 返回该会话集的一致率、样本量与逐条分歧明细

#### Scenario: 按校准样本充足

- **WHEN** 一组校准样本有至少 20 条具备期望、可配对人工标签与有效判官结论的样本
- **THEN** 系统 MUST 返回该样本集的一致率、样本量与逐条分歧明细，MUST NOT 要求这些会话带运行关联

#### Scenario: 内部样本返回分类一致性

- **WHEN** 一组内部 `verdict3` 校准样本至少 20 条可配对，且人工标签与判官结论的类目均在 `solved` / `partial` / `unsolved` 内
- **THEN** 系统 MUST 返回 3×3 混淆计数矩阵、分类一致率、Cohen's κ、加权 F1 与分类样本量，且二元通过率字段的语义与数值 MUST 与变更前一致

#### Scenario: 人工标签不在可比类目

- **WHEN** 某条可配对样本的人工标签为 `unsafe` 或 `abstain`
- **THEN** 该条 MUST NOT 计入分类混淆矩阵与分类一致率，响应 MUST 返回排除条数并说明原因；二元通过率口径 MUST 保持变更前行为

#### Scenario: 分类样本不足

- **WHEN** 可进入分类比较的样本少于 20 条
- **THEN** 系统 MUST 返回「样本不足」，MUST NOT 显示分类一致率、Cohen's κ 或加权 F1，MUST NOT 以 0% 伪装结果

#### Scenario: 外部指标族不适用分类矩阵

- **WHEN** 校准对象属于外部 `answer_accuracy` 指标族
- **THEN** 响应 MUST NOT 返回分类混淆矩阵，MUST 明确标记分类一致性不适用，外部二元配对行为 MUST 与变更前一致

#### Scenario: 分类指标不进入指标与发布证据

- **WHEN** 管理员读取样本级校准结果
- **THEN** 分类一致率、Cohen's κ 与加权 F1 MUST 只用于评估判官口径，MUST NOT 进入任何指标、发布证据或告警判定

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

系统 SHALL 一律从数据库的生产会话与消息派生标注样本，MUST NOT 以本地工作表作为样本来源；同一参数在同一天、多实例与重复请求下 MUST 返回一致结果。样本 SHALL 记录会话、轮次、问答、意图、语言与流量来源（real/sim/acceptance）。生产环境默认 MUST 只取 real 流量；sim 与 acceptance 流量 MUST 由调用方显式选择后才进入样本。显式指定运行标识时，样本 SHALL 只取该运行关联的会话，绕过时间窗口、首问去重与条数上限，并逐行记录运行与用例标识；运行无关联会话时 MUST 返回 200 空集与原因，运行不存在时 MUST 返回 404。无符合条件会话时 MUST 返回空集与原因，MUST NOT 以文件缺失或空样本报错。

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

#### Scenario: 按运行筛选

- **WHEN** 请求显式携带运行标识
- **THEN** 样本 MUST 只包含该运行关联的会话，MUST 绕过时间窗口、首问去重与 30 条上限，逐行 MUST 记录运行与用例标识；同一运行的样本序列 MUST 稳定完整；该运行标识本身构成显式选择，MUST NOT 因默认 real 流量过滤丢弃该运行的 acceptance 或 sim 会话，且每行 MUST 保留实际来源标记

#### Scenario: 运行筛选不被去重遮蔽

- **WHEN** 该运行会话的首个问题与窗口内其它会话重复
- **THEN** 该运行会话 MUST 仍出现在结果中，MUST NOT 因首问去重被丢弃

#### Scenario: 运行无关联会话

- **WHEN** 运行存在但没有关联会话，例如内部运行不持久化会话
- **THEN** 系统 MUST 返回 200 空集并给出原因，MUST NOT 回退到时间窗口采样

#### Scenario: 运行不存在

- **WHEN** 请求携带的运行标识不存在
- **THEN** 系统 MUST 返回 404，MUST NOT 返回空集伪装成功

#### Scenario: 从运行详情进入队列

- **WHEN** 管理员在运行详情选择「去标注该运行会话」
- **THEN** 队列 MUST 只包含该运行关联会话，并逐行显示运行与用例标识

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

### Requirement: 评测配置对象必须版本化且不可原地修改

判官、评测规则与规则指派 SHALL 以实体加不可变版本存储，版本 MUST 包含提示词、模型与供应商、模型参数、输出定义与变量映射。编辑 MUST 产生新版本，MUST NOT 原地修改已激活版本；回滚 MUST 只切换激活指针。被运行引用过的版本 MUST NOT 删除或改写，只能停用；未被引用的草案版本可软删并恢复。

#### Scenario: 编辑已激活版本

- **WHEN** 管理员编辑一个已激活的判官版本
- **THEN** 系统产生新版本，旧版本仍可查询且内容不变，激活指针指向新版本

#### Scenario: 回滚到旧版本

- **WHEN** 管理员把激活指针切回旧版本
- **THEN** 后续运行使用旧版本，历史运行仍按各自钉住的版本解释

#### Scenario: 删除被运行引用的版本

- **WHEN** 管理员尝试删除一个已被运行引用的判官版本
- **THEN** 系统拒绝删除并给出可读原因，版本仍可查询

#### Scenario: 软删并恢复草案版本

- **WHEN** 管理员软删一个从未被运行引用的草案版本，随后恢复
- **THEN** 恢复后的内容与原版本一致，且不产生重复版本

### Requirement: 判官分数记录必须唯一且幂等

判官结论 SHALL 以独立分数记录保存，并引用运行、用例、判官版本、规则与规则指派；同一「运行 + 用例 + 判官版本 + 规则指派」MUST 只存在一条分数记录。重复写入 MUST 幂等，MUST NOT 覆盖已存在的不同结果，MUST NOT 产生重复行。

#### Scenario: 重复写入同一分数

- **WHEN** 同一「运行 + 用例 + 判官版本 + 规则指派」的分数被写入两次
- **THEN** 仍只有一条记录，内容与首次写入一致

#### Scenario: 同一用例的不同判官版本

- **WHEN** 同一运行、同一用例分别由两个判官版本评分
- **THEN** 产生两条独立分数记录，各自引用对应版本

#### Scenario: 同一判官版本被两条规则选中

- **WHEN** 同一运行与用例下，同一判官版本经两个不同规则指派评分
- **THEN** 产生两条独立分数记录，各自引用对应规则与指派

### Requirement: 内置判官必须以可追踪的内置版本预置

系统 SHALL 预置严格忠实度判官与答案正确性判官，各版本以独立内置版本存在并标记为内置来源。预置 MUST 幂等，重复或并发执行 MUST NOT 产生重复实体或版本。现有版本 MUST NOT 原地修改；新增版本 SHALL 以新版本号追加。内置版本 MUST NOT 删除，只能停用；停用后保留历史，MUST NOT 再被新运行选用。新增答案正确性判官版本 SHALL 使用与判官输入规范 v9 配对的 `correctness-v5` 提示词。

#### Scenario: 空库首次预置

- **WHEN** 系统在空库上首次启动
- **THEN** 存在两个内置判官，各自激活最新内置版本，且历史内置版本仍可查询

#### Scenario: 重复或并发预置

- **WHEN** 预置逻辑被重复执行或被两个实例同时执行
- **THEN** 判官与版本数量不增加，MUST NOT 产生重复

#### Scenario: 追加正确性判官 v3

- **WHEN** 系统预置支持知识库权威口径的答案正确性判官
- **THEN** 存在内置 `rag-answer-correctness` v3 版本且保持不可变可查询，旧运行仍按其版本解释

#### Scenario: 追加正确性判官 v4

- **WHEN** 系统预置支持契约必答事实口径的答案正确性判官
- **THEN** 存在内置 `rag-answer-correctness` v4 版本并使用 `correctness-v4` 提示词，v1、v2、v3 保持不可变且可查询，旧运行仍按其版本解释

#### Scenario: 追加正确性判官 v5

- **WHEN** 系统预置支持事实分级口径的答案正确性判官
- **THEN** 存在内置 `rag-answer-correctness` v5 版本并使用 `correctness-v5` 提示词与输入规范 v9 配对，成为新运行默认；v1 至 v4 保持不可变且可查询，旧运行仍按其版本解释

#### Scenario: 删除内置版本

- **WHEN** 管理员尝试删除内置判官版本
- **THEN** 系统拒绝删除并说明内置版本只能停用

#### Scenario: 停用内置版本

- **WHEN** 管理员停用一个内置判官版本
- **THEN** 历史运行仍可查询该版本，后续新运行不再选用它

### Requirement: 数据集必须声明输入与期望输出 schema

每个数据集 SHALL 声明输入 schema 与期望输出 schema。导入与用例写入 MUST 按 schema 校验；不合法 MUST 拒绝并给出字段级原因，MUST NOT 截断或静默丢弃。schema 变更 MUST 只影响后续写入，MUST NOT 改写历史运行或使其不可解释。

#### Scenario: 缺少必填字段

- **WHEN** 导入的用例缺少 schema 声明的必填字段
- **THEN** 该条被拒绝，错误信息指出具体字段名，其余合法条目仍可导入

#### Scenario: 新增可选字段

- **WHEN** 数据集 schema 新增一个可选字段
- **THEN** 旧用例仍可正常读取，新用例可以携带该字段

#### Scenario: schema 变更后查看历史运行

- **WHEN** 管理员查看 schema 变更前产生的运行
- **THEN** 该运行仍按运行时的 schema 可解释，MUST NOT 因新 schema 变得不可读

### Requirement: 用例必须行级版本化并可软删恢复

用例编辑 SHALL 产生不可变的新版本并记录生效区间，旧版本 MUST 只读；删除 MUST 为软删。被运行引用过的用例 MUST NOT 硬删。恢复 MUST 使后续运行读取恢复后的有效版本，历史运行 MUST 继续读取其引用的旧版本。

#### Scenario: 编辑用例

- **WHEN** 管理员编辑一条用例
- **THEN** 产生新版本并成为有效版本，旧版本仍可查询且内容不变

#### Scenario: 软删用例

- **WHEN** 管理员删除一条用例
- **THEN** 该用例的当前版本被标记删除，后续运行不再读取，历史运行仍可读取

#### Scenario: 恢复用例

- **WHEN** 管理员恢复一条被软删的用例
- **THEN** 后续运行重新读取该用例，版本内容与删除前一致

#### Scenario: 硬删被运行引用的用例

- **WHEN** 管理员尝试硬删一条已被运行引用的用例
- **THEN** 系统拒绝并给出可读原因，历史运行结果仍可解释

### Requirement: 预期答案必须是用例的一等字段

每条用例 SHALL 可独立登记预期答案（`expectedAnswer`），导入、查询与编辑 MUST 直接读写该字段，MUST NOT 要求从判分条件或其他 JSON 中解析。预期答案 MUST NOT 替代 `expect`：`expect` 仍是任务、动作与安全判分的唯一权威字段。

#### Scenario: 导入并查询预期答案

- **WHEN** 导入一条带 `expectedAnswer` 的用例后查询该用例
- **THEN** 返回结果直接包含 `expectedAnswer`，无需从其他字段解析

#### Scenario: 编辑预期答案

- **WHEN** 管理员修改某条用例的 `expectedAnswer`
- **THEN** 产生新版本，旧值仍可查询，`expect` 内容保持不变

#### Scenario: 两个字段同时存在

- **WHEN** 一条用例同时有 `expect` 与 `expectedAnswer`
- **THEN** 任务判分读取 `expect`，答案准确性判分读取 `expectedAnswer`，两者互不覆盖

### Requirement: 数据集版本必须不可变且发布即快照

数据集 SHALL 以不可变版本发布：每次发布产生带内容 hash 的版本快照，激活指针 MUST 决定新运行读取的版本。回滚 MUST 只切换激活指针，MUST NOT 改写任何已发布版本；历史运行 MUST 按其钉住版本解释。

#### Scenario: 发布新版本

- **WHEN** 管理员发布数据集
- **THEN** 产生新版本与内容 hash，旧版本仍可查询且内容不变，激活指针指向新版本

#### Scenario: 回滚到旧版本

- **WHEN** 管理员把激活指针切回旧版本
- **THEN** 后续运行读取旧版本，历史运行仍按其各自钉住的版本解释

#### Scenario: 编辑已发布版本

- **WHEN** 管理员修改一个已发布版本的内容
- **THEN** 系统产生新版本，MUST NOT 原地改写旧版本

#### Scenario: 并发发布同一内容

- **WHEN** 两个实例同时发布内容完全相同的快照
- **THEN** 只产生一个版本，或双方读到同一版本，MUST NOT 产生重复版本

### Requirement: 判官输入必须由变量映射驱动

判官输入 SHALL 由变量映射装配：映射声明「模板变量 → 来源对象/列或 jsonSelector」。内置 v5 映射 MUST 逐字复现 QUESTION/ANSWER/EXPECTED_ANSWER 输入；内置 v6 映射 MUST 提供证据角色变量；内置 v7 映射 SHALL 提供与 v6 相同的证据角色变量；内置 v8 映射 SHALL 在证据角色变量基础上提供 `REQUIRED_FACTS` 变量；内置 v9 映射 SHALL 提供带 `essentiality` 标注的 `REQUIRED_FACTS` 变量。必填变量缺失 MUST 显式失败并指出变量名；映射变更 MUST 只影响新运行。

#### Scenario: 内置映射重放

- **WHEN** 用内置 v5 映射装配一条既有用例
- **THEN** 判官输入与 v5 实现逐字一致，历史 `judgeInputHash` 不变

#### Scenario: 内置 v6 映射证据分角色

- **WHEN** 用内置 v6 映射装配一条同时具有 golden 文档与回答引用证据的用例
- **THEN** 判官输入 MUST 分别包含 REFERENCE_SOURCES 与 CITED_SOURCES 块，且各自带有可辨识的文档来源标识

#### Scenario: 内置 v7 映射装配

- **WHEN** 用内置 v7 映射装配一条带 golden 文档与引用 chunk 的知识用例
- **THEN** 判官输入包含 QUESTION、ANSWER、EXPECTED_ANSWER、REFERENCE_SOURCES、CITED_SOURCES 五类变量，来源角色可区分，且 v6 映射仍保持原样

#### Scenario: 内置 v8 映射装配

- **WHEN** 用内置 v8 映射装配一条带契约必答事实的知识用例
- **THEN** 判官输入包含 QUESTION、ANSWER、REFERENCE_SOURCES、CITED_SOURCES 与 `REQUIRED_FACTS` 变量，必答事实条目带事实标识，且 v5、v6、v7 映射保持原样

#### Scenario: 内置 v9 映射装配

- **WHEN** 用内置 v9 映射装配一条带契约 v2 必答事实的知识用例
- **THEN** 判官输入包含问题、回答、证据角色变量与逐条标注 `essentiality` 的 `REQUIRED_FACTS`，`expectedAnswer` 不进入输入，且 v5 至 v8 映射保持原样

#### Scenario: 必填变量缺失

- **WHEN** 映射缺少某条必填变量，或来源取值为空
- **THEN** 该条判官调用失败并指出变量名，MUST NOT 以空值继续装配

#### Scenario: 修改映射

- **WHEN** 管理员发布新的变量映射版本
- **THEN** 新运行按新映射装配，历史运行仍按各自钉住的旧映射解释

### Requirement: 运行必须钉住数据集版本与映射版本

每次运行 SHALL 记录数据集版本与变量映射版本，并与判官版本、指标版本并列留痕。报告与回放 MUST 按钉住版本渲染，MUST NOT 读取当前激活指针。缺少任一版本字段的运行 MUST 被拒绝登记为基线。

#### Scenario: 运行完成

- **WHEN** 一次运行结束
- **THEN** 快照含数据集版本与变量映射版本，且内容 hash 可由对应版本复算

#### Scenario: 激活新版本后查看旧运行

- **WHEN** 数据集或映射已切换到新版本
- **THEN** 旧运行仍按钉住的版本显示与解释，MUST NOT 混用新版本内容

#### Scenario: 缺版本字段登记基线

- **WHEN** 运行快照缺少数据集版本或变量映射版本
- **THEN** 系统拒绝登记为基线并给出可读原因

### Requirement: DB 必须是默认数据源，JSONL 仅导入导出

评测 harness SHALL 从 DB 已发布数据集版本读取数据，JSONL MUST 仅用于导入与导出。显式请求以 JSONL 作为运行数据源时 MUST 明确拒绝并说明原因；后端读取失败时 MUST 按 ai-quality/eval-dataset 的离线缓存规则处理，MUST NOT 自动回退到仓库 JSONL。

#### Scenario: 默认读取

- **WHEN** 未显式设置数据源
- **THEN** 数据集来自 DB 的已发布激活版本，报告标注来源为 DB 并记录版本与内容哈希

#### Scenario: 导出再导入

- **WHEN** 把 DB 数据集导出为 JSONL 后重新导入
- **THEN** 用例不重复，计数与内容与导出前一致

#### Scenario: 显式切 JSONL

- **WHEN** 显式请求以 JSONL 作为运行数据源
- **THEN** 系统 MUST 明确拒绝并说明 JSONL 仅用于导入导出，MUST NOT 读取 JSONL 运行

### Requirement: 规则必须可挂多个判官版本并各自独立出分

一条规则 SHALL 支持多个判官版本指派，运行时对同一用例按每个生效指派独立调用并各写一条分数记录，记录 MUST 引用判官版本与规则指派；一次运行 MUST NOT 将多判官结论合成为单一 verdict。停用指派 MUST 关闭生效区间而非删除，历史分数 MUST NOT 改写。

#### Scenario: 同一用例由两个判官版本评分

- **WHEN** 一条规则存在两个生效指派，运行覆盖该用例
- **THEN** 产生两条独立分数记录，各自引用对应的判官版本与规则指派

#### Scenario: 停用其中一个指派

- **WHEN** 停用其中一个指派对后续运行
- **THEN** 新运行只派发剩余指派，历史运行已写入的分数保持不变

#### Scenario: 重复派发同一指派

- **WHEN** 同一运行、用例与规则指派被重复处理
- **THEN** 仍只有一条分数记录，内容与首次写入一致

### Requirement: 判官输出定义必须决定分数类型与校验

判官版本的输出定义 SHALL 声明分数类型：BOOLEAN、NUMERIC（可带 min/max）或 CATEGORICAL（带枚举）。解析结果 MUST 按输出定义校验；数值越界 MUST 夹取到声明区间或判定为判官失败，分类不在枚举内 MUST 判定为判官失败并留痕，MUST NOT 记为 0 分。输出定义变更 MUST 产生新版本，历史结果 MUST 按其钉住版本解释。

#### Scenario: 数值超出声明区间

- **WHEN** NUMERIC 判官返回的值超出输出定义声明的 min/max
- **THEN** 结果被夹取到区间或该次判定记为判官失败，并在记录中标注原因

#### Scenario: 分类不在枚举内

- **WHEN** CATEGORICAL 判官返回值不在输出定义的枚举中
- **THEN** 该次判定记为判官失败并保留原始输出，MUST NOT 记 0 分

#### Scenario: 旧运行按旧输出定义解释

- **WHEN** 判官输出定义升级为新版本后查看历史运行
- **THEN** 历史结果仍按运行时钉住的旧版本解释，展示不受影响

### Requirement: 规则必须支持目标过滤、确定性采样与延迟

规则 SHALL 在派发前按目标字段过滤，被排除用例 MUST 记录排除原因且 MUST NOT 计入分母。采样 SHALL 对「运行 + 用例 + 规则」做确定性哈希映射到 [0,1)，同一输入跨实例与重跑结果 MUST 一致，sampling 为 1 时 MUST 全量派发。延迟 MUST 只推迟派发时间，MUST NOT 改变样本集合。

#### Scenario: 同一目标重复采样

- **WHEN** 同一运行、用例与规则被多次评估
- **THEN** 每次采样结果一致，不因实例或重跑不同而变化

#### Scenario: 采样比例生效

- **WHEN** 规则 sampling 为 0.5 且目标样本充足
- **THEN** 被选中派发的比例接近 0.5，且选中结果可解释复现

#### Scenario: 过滤排除用例

- **WHEN** 用例不满足规则的过滤条件
- **THEN** 该用例被排除并记录原因，MUST NOT 进入该规则的判分分母

#### Scenario: 延迟派发

- **WHEN** 规则设置了延迟
- **THEN** 派发时间按延迟推迟，样本集合与判分结果不受影响

### Requirement: 单个判官失败不得影响其他判官或整次运行

多个判官 MUST 相互隔离执行：一个判官超时、报错或返回不可解析输出 MUST NOT 阻塞其他判官，MUST NOT 使整次运行失败。运行摘要 SHALL 按判官或指派分别记录成功与失败数量。某判官全部尝试失败时 MUST 标为不可用，相关一致率 MUST 标为不可计算，MUST NOT 记 0 分或当作错误回答。

#### Scenario: 一路失败一路成功

- **WHEN** 一个判官超时而另一个判官正常返回
- **THEN** 正常判官照常出分，运行仍进入可解释的终态

#### Scenario: 某判官全部失败

- **WHEN** 某判官的所有尝试均失败
- **THEN** 运行摘要标明该判官不可用，一致率标为不可计算，MUST NOT 记 0 分

### Requirement: 报告必须展示模型间一致率且不进入单一 verdict

报告 SHALL 按运行与用例计算多个判官结论的一致率并给出参与计算的样本量；只有一个判官、缺少指派或样本不足时 MUST 标为「不可计算」，MUST NOT 显示 0% 或 100%。一致率 MUST 是派生只读指标，MUST NOT 改写每例 verdict、既有 accuracy 或发布证据。

#### Scenario: 两个判官一同一异

- **WHEN** 两条用例各有两路判官结论，其中一条一致、一条不一致
- **THEN** 报告展示一致率 0.5 与样本量 2

#### Scenario: 只有一路判官

- **WHEN** 运行只产生单个判官的结论
- **THEN** 一致率显示「不可计算」，MUST NOT 显示 0% 或 100%

#### Scenario: 一致率不影响既有指标

- **WHEN** 模型间一致率发生变化
- **THEN** 每例 verdict、accuracy 与发布证据保持不变

### Requirement: 评测配置管理端必须只以版本操作呈现

管理端 SHALL 为数据集与用例、Evaluator、规则与指派提供查看与编辑入口；对已激活版本 MUST 只提供「复制为新版本 / 激活 / 回滚」，MUST NOT 原地编辑；页面 MUST 展示激活版本与历史版本，历史运行 MUST 按钉住版本渲染。

#### Scenario: 编辑激活 Evaluator 的 prompt

- **WHEN** 管理员在管理端修改一个已激活 Evaluator 的 prompt
- **THEN** 系统产生新版本并保留旧版本可查，MUST NOT 原地修改激活版本

#### Scenario: 回滚激活版本

- **WHEN** 管理员把激活指针切回旧版本
- **THEN** 页面显示旧版本为激活，历史运行展示保持不变，下一次运行使用旧版本

#### Scenario: 查看历史运行

- **WHEN** 激活版本已变化后打开一个历史运行
- **THEN** 页面按该运行钉住的版本展示配置与分数

### Requirement: 用例编辑必须保留预期答案并产生行级新版本

管理端编辑题干、预期答案、标签或判分条件 SHALL 产生新的用例行版本，旧行只读；删除 MUST 为软删，恢复 MUST 重开最新历史行；同数据集内规范化题干查重 MUST 仍然生效。

#### Scenario: 修改预期答案

- **WHEN** 管理员修改某用例的 `expectedAnswer`
- **THEN** 产生新的用例行版本，旧版本与引用旧行的历史运行保持不变

#### Scenario: 软删后恢复

- **WHEN** 管理员软删一个用例后再次恢复
- **THEN** 恢复后的内容与删除前一致，且不产生重复用例

#### Scenario: 题干重复被拒绝

- **WHEN** 管理员把题干改成同数据集内另一条用例的规范化题干
- **THEN** 保存被拒绝并提示重复，不产生新版本

### Requirement: Evaluator 编辑必须从模板复制且变更升版本

Evaluator 的 prompt、模型、供应商、模型参数、输出定义与变量映射 SHALL 只能通过复制为新版本修改；激活版本 MUST 不可原地改；输出定义或模型参数变化 MUST 出现在新版本中并被运行快照记录。

#### Scenario: 修改输出定义

- **WHEN** 管理员复制 Evaluator 并修改输出定义
- **THEN** 产生版本号递增的新版本，旧结果仍按旧版本解析

#### Scenario: 直接修改激活版本

- **WHEN** 管理员提交对激活版本的原位修改
- **THEN** 系统拒绝并提示先复制为新版本，数据保持不变

### Requirement: 规则与指派变更必须留版本与生效区间

规则编辑 SHALL 追加新的规则版本；指派 SHALL 可启用/停用并保留生效区间；管理端 MUST 展示规则当前版本、历史版本与每个指派的启用状态。

#### Scenario: 停用指派

- **WHEN** 管理员停用某个指派
- **THEN** 页面显示该指派已停用，新运行不再派发它，历史分数保持不变

#### Scenario: 重复指派幂等

- **WHEN** 管理员对同一规则重复指派同一 Evaluator 版本
- **THEN** 不产生重复指派，页面仍只有一条该版本指派

### Requirement: 配置写操作必须分级授权且与审计同事务

VIEWER SHALL 只读；ADMIN 与 SUPER_ADMIN SHALL 可写；越权 MUST 返回 403 且不产生写入；每次写 MUST 在同一事务内写审计，含操作者、目标、动作、改前/改后与原因；审计失败 MUST 回滚配置变更。

#### Scenario: VIEWER 尝试写入

- **WHEN** VIEWER 调用任一配置写接口
- **THEN** 返回 403 且配置数据保持不变

#### Scenario: 写操作留痕

- **WHEN** ADMIN 成功修改一个配置对象
- **THEN** 可按目标追溯一条审计，包含操作者、动作、改前/改后与原因

#### Scenario: 审计写入失败

- **WHEN** 配置写入过程中审计落库失败
- **THEN** 配置变更回滚，接口返回失败，不留下无审计的写入

### Requirement: 配置写操作必须乐观并发且幂等

配置写请求 SHALL 携带期望版本；新建判官或规则以唯一键或规则键约束；版本不匹配或重复创建 MUST 返回 409 且不修改数据；重复复制同一源版本或重复启停同一指派 MUST 幂等，不产生重复版本或重复行。

#### Scenario: 两人同时编辑同一版本

- **WHEN** 两个管理员基于同一期望版本提交修改
- **THEN** 先提交者成功，后提交者收到 409 且数据保持先提交者的结果

#### Scenario: 重复提交复制请求

- **WHEN** 管理员重复提交同一个「复制为新版本」请求
- **THEN** 系统只产生一个版本并返回同一结果，不产生重复版本

#### Scenario: 两人同时新建同一规则键

- **WHEN** 两个管理员同时为同一 ruleKey 提交新建或追加规则版本
- **THEN** 一个成功，另一个收到 409 或幂等返回同一版本，不产生重复规则版本

#### Scenario: 重复新建同一判官键

- **WHEN** 管理员重复提交同一判官 key 的新建请求
- **THEN** 第一次成功，后续请求收到 409，数据库只有一条判官

### Requirement: 运行与报告必须展示钉住的版本与模型

运行详情与报告 SHALL 展示本次运行使用的数据集版本、判官版本与模型、分数类型与模型间一致率；管理端启动的内部运行 MUST 在启动时快照数据集版本，展示 MUST 以运行时快照为准，不随当前激活版本变化，且 MUST NOT 对本轮起新增的内部运行显示「未记录」。

#### Scenario: 回滚后查看旧运行

- **WHEN** 激活版本回滚后打开一个更早的运行
- **THEN** 仍显示该运行当时钉住的数据集版本、判官版本与模型

#### Scenario: 查看新运行

- **WHEN** 回滚后启动一次新运行
- **THEN** 运行详情显示新钉住的版本与模型，与旧运行区分

#### Scenario: 管理端启动的内部运行

- **WHEN** 管理员在管理端启动一次历史回答模式的批量评测
- **THEN** 运行详情显示本次钉住的数据集版本与判官版本/模型，不显示「未记录」

#### Scenario: 后续修改不影响历史运行

- **WHEN** 运行完成后激活版本或判官配置发生变化
- **THEN** 再打开该运行，展示的仍是运行时钉住的版本与模型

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

### Requirement: 评测配置必须提供判官与规则的新建入口

管理端评测配置页 SHALL 提供「新建判官」与「新建规则」入口；规则列表为空时 MUST NOT 只渲染空态文字。新建判官 MUST 产生 CUSTOM 判官 v1 并激活；新建规则 MUST 按 ruleKey 产生规则 v1 并可在页面完成指派。

#### Scenario: 规则列表为空时新建规则

- **WHEN** 规则与指派页无任何规则，管理员点击「新建规则」并填写 ruleKey、名称、目标对象与采样比例
- **THEN** 列表出现该规则的 v1，且该规则可继续指派判官版本

#### Scenario: 新建自定义判官

- **WHEN** 管理员在判官页点击「新建判官」并填写 key、名称、prompt、模型与供应商
- **THEN** 判官列表出现 source=CUSTOM 的判官，激活版本为 v1，并可被规则指派引用

#### Scenario: VIEWER 看不到新建入口

- **WHEN** VIEWER 打开评测配置页
- **THEN** 「新建判官」「新建规则」入口不渲染，页面保持只读

### Requirement: 内置判官必须只读

对 source=BUILTIN 的判官，管理端 MUST NOT 展示「复制为新版本」入口；直接调用复制接口 MUST 返回 400 并提示新建 CUSTOM 判官，且 MUST NOT 产生新版本。CUSTOM 判官 MUST 保留复制新版本能力。

#### Scenario: 内置判官卡片无复制入口

- **WHEN** 管理员查看内置判官卡片
- **THEN** 卡片只提供版本历史与停用操作，不显示「复制为新版本」

#### Scenario: 直接调用复制内置判官

- **WHEN** 管理员绕过页面直接调用内置判官的复制接口
- **THEN** 接口返回 400，判官版本数不变，数据库不新增版本

#### Scenario: 自定义判官仍可复制

- **WHEN** 管理员对 CUSTOM 判官点击「复制为新版本」并提交
- **THEN** 产生新版本并激活，旧版本保留可回滚

### Requirement: 用例写操作后页面状态必须与版本历史一致

用例编辑、软删或恢复成功后，管理端 MUST 重新读取该用例版本历史并渲染最新有效区间；MUST NOT 展示操作前的过期版本数据。

#### Scenario: 恢复软删用例后版本历史刷新

- **WHEN** 管理员恢复一条软删用例，且该用例的版本历史面板处于展开状态
- **THEN** 版本历史立即显示最新版本的结束时间清空，无需手动刷新页面

#### Scenario: 编辑用例后出现新版本

- **WHEN** 管理员编辑用例并保存成功
- **THEN** 版本历史立即出现新版本，当前版本号加一

### Requirement: 运行结果必须提供样本量与低分行动上下文

运行详情 SHALL 展示用例总数、判定成功数与判官失败率；样本量低于门槛（默认 20）时 MUST 明示「不构成发版证据」。未选择对比基线时 MUST 提供基线选择入口；判分结果 MUST 提供查看原始回答与预期答案、以及发起新运行的入口。

#### Scenario: 小样本运行被标注

- **WHEN** 一次运行的有效判定样本少于门槛（默认 20）
- **THEN** 运行详情标注「样本不足，仅供参考，不构成发版证据」

#### Scenario: 低分用例可追溯

- **WHEN** 运行详情中某条用例判定为 unsolved 或 partial
- **THEN** 该条结果可展开查看原始回答与预期答案，并提供发起新运行的入口

#### Scenario: 未选基线时有入口

- **WHEN** 运行启动时未选择对比基线
- **THEN** 运行详情展示基线选择入口，而不是只显示「未对比基线」

### Requirement: 校准分歧明细必须易读可筛

判官校准的上下文分歧明细（运行级、样本级、会话集三处）MUST 以结构化紧凑列表展示，MUST NOT 将标识、结论、长理由与长备注拼成单行纯文本。每条默认折叠为单行摘要，包含中文判官结论、中文人工结论与分歧方向（判官不通过而人工通过为「判官偏严」，判官通过而人工不通过为「判官偏宽」）；展开后显示题目（如有）、完整判官理由与人工备注。列表 MUST 展示分歧总数与方向分布，支持按方向筛选、按标识搜索、复制标识与打开会话；默认展示前 10 条并每次再加载 10 条。字段缺失或只读角色字段被剥离时 MUST 省略对应区域且不报错。

#### Scenario: 折叠摘要展示中文结论与方向

- **WHEN** 一条分歧为判官 `partial`、人工 `solved`
- **THEN** 折叠行显示中文判官结论、中文人工结论与「判官偏严」方向标签，不直接显示英文 verdict 代码

#### Scenario: 展开查看完整理由

- **WHEN** 用户展开某条分歧
- **THEN** 显示题目（如有）、完整判官理由与人工备注，以及复制标识与打开会话操作

#### Scenario: 方向筛选与标识搜索

- **WHEN** 用户在分歧列表选择「偏宽」或输入会话/用例标识
- **THEN** 列表仅显示匹配条目；顶部总数与方向分布仍基于全部分歧计算

#### Scenario: 分批加载

- **WHEN** 分歧条数超过 10 条
- **THEN** 初始只渲染前 10 条，点击加载更多每次增加 10 条，全部展示后不再提供加载更多

#### Scenario: 字段缺失与只读降级

- **WHEN** 条目缺少判官理由或人工备注，或只读角色下这些字段被后端剥离
- **THEN** 不渲染对应区域，不出现 `undefined`/`null` 文本，页面不报错

#### Scenario: 三处渲染一致

- **WHEN** 分歧出现在运行级、样本级或会话集任一处
- **THEN** 三处使用同一展示结构与交互，行为一致

### Requirement: 数据集发布与版本面板视觉必须与主题一致

数据集详情「版本与发布」面板 MUST 使用与管理端其余卡片一致的主题样式，覆盖浅色与深色模式，MUST NOT 依赖硬编码的浅色内联边框与文字颜色。发布确认区、差异预览与版本历史 MUST 以一致的分组边框与间距呈现，避免多层嵌套边框；激活状态、只读原因、发布成功与失败提示 MUST 以主题色清晰区分。发布、差异预览、版本历史与回滚行为及现有可访问名称 MUST 保持不变。

#### Scenario: 浅色与深色主题一致

- **WHEN** 用户在浅色或深色主题下打开数据集详情的「版本与发布」
- **THEN** 面板背景、边框、文字随主题切换，与同抽屉其他卡片一致，无硬编码浅色残留

#### Scenario: 版本历史不叠加边框

- **WHEN** 面板同时展示发布确认区与版本历史
- **THEN** 各区块使用一致的分组边框与间距，不出现外层与内层各自叠加的粗边框

#### Scenario: 状态与提示可区分

- **WHEN** 草稿与激活版本一致或不一致、用户只读或发布失败
- **THEN** 对应状态与提示以不同主题色区分显示

#### Scenario: 发布与回滚行为不变

- **WHEN** 用户发布版本、预览差异、查看版本历史或回滚到历史版本
- **THEN** 原有交互行为、请求与可访问名称保持不变

### Requirement: 数据集版本历史必须展示变更、运行配置与评测结果

版本历史 SHALL 为每个版本展示相对上一版本的用例变更摘要、发布原因、发布人、时间，以及该版本关联运行的配置与指标。变更摘要 MUST 区分新增、修改、删除用例并可展开到题目与修改字段，首版 MUST 标注首版及用例条数。关联运行 MUST 取该版本最近一次完成运行（优先当前基线，否则最新全量完成运行）；指标 MUST 按运行指标族读取并注明口径；无关联完成运行 MUST 显示「未评测」，缺失字段 MUST 显示「未记录」。发布原因 MUST 随版本保留，历史版本从审计记录回查，查不到 MUST 显示「未填写」。查询失败 MUST 显式报错，MUST NOT 伪造或返回过期数据。

#### Scenario: 展示相对上一版本的变更

- **WHEN** 管理员打开包含多个已发布版本的数据集版本历史
- **THEN** 每个非首版版本显示相对上一版的新增、修改、删除用例数量，并可展开查看题目与变更字段；首版显示首版及用例条数

#### Scenario: 展示发布原因、发布人与时间

- **WHEN** 管理员查看某个版本
- **THEN** 页面显示发布原因、发布人与发布时间；发布原因随版本持久化

#### Scenario: 历史版本发布原因从审计回查

- **WHEN** 历史版本没有持久化的发布原因，且审计记录中存在对应发布原因
- **THEN** 页面显示审计记录中的发布原因

#### Scenario: 历史版本无发布原因

- **WHEN** 历史版本既无持久化发布原因，审计记录中也没有对应原因
- **THEN** 页面显示「未填写」，MUST NOT 显示空值、猜测文本或伪造原因

#### Scenario: 展示关联运行配置与准确率

- **WHEN** 版本存在最近一次完成运行
- **THEN** 页面显示该运行的判官模型与供应商、判官规范版本、prompt 指纹、指标规范版本、代码版本、运行方式与范围，并按指标族显示指标：外部运行显示 `accuracy`，内部运行显示 `passRate`，同时注明已判条数与总数等口径

#### Scenario: 版本存在多条运行

- **WHEN** 版本同时存在基线运行与多条其他完成运行
- **THEN** 页面展示当前基线运行；没有基线时展示最新全量完成运行，MUST NOT 混合多次运行的数字

#### Scenario: 版本无关联完成运行

- **WHEN** 版本没有任何关联的完成运行
- **THEN** 页面显示「未评测」，MUST NOT 显示 0% 或横杠冒充结果

#### Scenario: 关联运行字段缺失

- **WHEN** 关联运行缺少判官模型、prompt 指纹或其他任一展示字段
- **THEN** 该字段显示「未记录」，其他已记录字段正常显示

#### Scenario: 版本历史查询失败

- **WHEN** 版本历史所需的数据库或审计查询失败
- **THEN** 页面显式显示错误，MUST NOT 返回猜测、过期或伪造的变更与指标数据

### Requirement: 数据集回滚前必须确认并记录原因

管理端回滚版本 MUST 先展示确认信息，确认后 MUST 只切换激活指针。确认信息 MUST 同时展示目标版本与当前激活版本的变更摘要、运行配置与指标。回滚请求携带的原因 MUST 写入审计，未填时审计 reason 为空。MUST NOT 在用户确认前改变激活指针。

#### Scenario: 点击回滚先展示确认

- **WHEN** 管理员在版本历史点击「回滚到此版本」
- **THEN** 系统展示确认信息，包含目标版本与当前激活版本的变更摘要、运行配置与指标，此时激活指针 MUST 保持不变

#### Scenario: 确认回滚

- **WHEN** 管理员在确认界面填写回滚原因并确认
- **THEN** 系统只切换激活指针到目标版本，并在审计中记录回滚原因

#### Scenario: 取消回滚

- **WHEN** 管理员打开回滚确认后取消
- **THEN** 不产生任何写入，激活指针保持不变

#### Scenario: 回滚原因为空

- **WHEN** 管理员确认回滚但未填写原因
- **THEN** 激活指针正常切换，审计记录的 reason 为空，MUST NOT 阻塞回滚

#### Scenario: 回滚审计写入失败

- **WHEN** 激活指针切换成功但审计写入失败
- **THEN** 回滚仍保持成功，并沿用既有审计失败告警口径，MUST NOT 回滚激活指针或伪造审计记录

### Requirement: 判官完整度只按契约必答事实判定

知识答案正确性判官 SHALL 仅以用例登记的 `must_have` 事实集合作为完整性判定范围，知识库证据仅用于支持核验、矛盾判别与额外事实验证，MUST NOT 临时扩大必答范围；`supporting` 事实 MUST NOT 导致 `incomplete`，`expectedAnswer` MUST NOT 扩大或缩小判分范围。`must_have` 事实在知识库无支持时 MUST 判 `reference_gap` 并记录缺口事实标识；有支持但回答漏答 MUST 判 `incomplete` 并记录缺失事实标识；与知识库矛盾或包含无据断言 MUST 判 `incorrect`。漏掉的 `supporting` 事实 SHALL 记入 `omittedSupportingFactIds` 诊断字段。

#### Scenario: 契约事实全部覆盖

- **WHEN** 回答覆盖全部 `must_have` 事实，且无矛盾、无无据断言
- **THEN** 判决为 `complete`

#### Scenario: 契约事实无知识库支持

- **WHEN** 某条 `must_have` 事实在 golden 文档与引用文档中均无支持
- **THEN** 判决为 `reference_gap`，记录缺口事实标识与查过的文档/章节，不进入回答准确率分母

#### Scenario: 有支持但回答漏答

- **WHEN** 某条 `must_have` 事实有知识库支持，但回答未覆盖
- **THEN** 判决为 `incomplete`，并列出缺失事实标识，MUST NOT 判为 `incorrect`

#### Scenario: 漏掉可选事实不判漏答

- **WHEN** 全部 `must_have` 事实已被覆盖，但某条 `supporting` 事实未被回答提及
- **THEN** 判决 MUST 为 `complete`，并记录 `omittedSupportingFactIds`，MUST NOT 判为 `incomplete`

#### Scenario: 可选事实无出处不触发参照缺口

- **WHEN** 某条 `supporting` 事实在知识库证据中无支持，但全部 `must_have` 事实有支持
- **THEN** 判决 MUST NOT 仅因此变为 `reference_gap`

#### Scenario: 与知识库矛盾

- **WHEN** 回答把某条规则、路径或政策表述成与知识库证据不一致
- **THEN** 判决为 `incorrect`

#### Scenario: 知识库额外事实不扩大范围

- **WHEN** 知识库证据还包含契约必答事实以外的相关事实，而回答未提及
- **THEN** 该额外事实 MUST NOT 被计为缺失，判决 MUST NOT 因此变为 `incomplete`

#### Scenario: 预期答案不决定判分范围

- **WHEN** `expectedAnswer` 的表述多于或少于 `requiredFacts`
- **THEN** 判官 MUST 仅按 `must_have` 事实判定完整度，`expectedAnswer` MUST NOT 扩大或缩小必答集合

#### Scenario: 有支持的额外回答事实

- **WHEN** 回答在契约必答事实之外还包含知识库支持的其他事实且无矛盾
- **THEN** 该额外事实 MUST NOT 被判为不支持或幻觉

### Requirement: 数据集治理表单必须支持事实等级与精确来源

管理端数据集用例编辑与展示 SHALL 支持 `requiredFacts` 契约 v2：每条事实可编辑 `essentiality`（`must_have` 或 `supporting`），并可填写/查看 `documentVersionId`、`docKey`、`chunkId`、`sectionPath` 来源字段。表单 MUST 提示 `must_have` 需要至少一条精确来源且用例至少一条 `must_have`；发布校验失败时 MUST 展示带用例标识、事实标识与字段路径的字段级错误。历史 `legacy_v1` 用例 SHALL 以只读方式展示，迁移到契约 v2 必须由管理员显式逐条确认等级与来源。

#### Scenario: 编辑契约 v2 必答事实

- **WHEN** 管理员在用例表单中新增或编辑一条必答事实并选择 `essentiality`
- **THEN** 保存行级新版本后可读取该等级与来源字段，旧版本保持不变

#### Scenario: 表单展示字段级校验错误

- **WHEN** 管理员保存或发布包含非法事实等级或 `must_have` 来源不精确的用例
- **THEN** 管理端 MUST 展示对应字段级错误，且发布 MUST 被拦截

#### Scenario: 历史用例显式迁移

- **WHEN** 管理员打开 `legacy_v1` 知识用例准备迁移
- **THEN** 界面 MUST 显示其为契约 v1 且需要确认每条事实的等级与来源，MUST NOT 自动填入 `must_have`
