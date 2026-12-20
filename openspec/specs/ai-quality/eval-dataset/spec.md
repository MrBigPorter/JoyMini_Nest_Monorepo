# ai-quality/eval-dataset Specification

## Purpose
为所有 AI 评测套件定义统一的题集用例契约、数据集治理、人性化创建与导入、发布差异以及按已发布版本的只读缓存消费行为，使 DB 成为唯一配置源且不同套件不再各自维护题集文件。

## Requirements

### Requirement: 评测用例必须使用公共归一化信封

所有评测用例 SHALL 使用统一信封字段：`externalKey`、`question`、`tags`、`expect`、`expected`、`expectedAnswer`、`metadata`。套件差异 MUST 只体现在 `expect`、`expected`、`metadata` 的内容和数据集 schema 中；读取、校验、导入、导出与缓存 MUST 遵循同一信封，MUST NOT 按套件名写死专用分支。

#### Scenario: 多套件共用同一契约

- **WHEN** 一条 RAG 用例与一条任务用例进入公共校验与缓存流程
- **THEN** 两者 MUST 使用同一信封字段，套件特有内容只出现在扩展 JSON 字段中

#### Scenario: 未知扩展字段不被丢弃

- **WHEN** 用例的 `metadata` 含有当前 schema 未声明的键
- **THEN** 读取、缓存、编辑与重新导出 MUST 原样保留该键，MUST NOT 静默删除

#### Scenario: 手写用例缺省标识

- **WHEN** 管理员手写一条未提供 `externalKey` 的用例
- **THEN** 系统 MUST 自动生成稳定唯一的标识，后续编辑 MUST NOT 改变该标识

### Requirement: 数据集 schema 必须支持递归结构与中文元信息

数据集 schema SHALL 在现有 `string`、`number`、`boolean`、`string[]` 与 `{fields}` 格式基础上，支持 `object`（`properties`/`required`/`additionalProperties`）、`array`（`items`/`minItems`/`maxItems`）的递归嵌套，并支持 `title`、`description`、`placeholder`、`example` 中文展示元信息。旧 `{fields}` schema MUST 继续按原语义校验与读取，MUST NOT 因扩展而破坏存量数据集。

#### Scenario: 旧格式兼容

- **WHEN** 数据集仍使用 `{fields}` 形式声明 schema
- **THEN** 用例写入、编辑与校验 MUST 保持原有行为与默认值

#### Scenario: 嵌套对象与数组

- **WHEN** 数据集 schema 在 `metadata` 下声明嵌套对象与数组字段
- **THEN** 校验 MUST 递归检查其类型、必填项、数量边界与枚举，错误 MUST 指向完整字段路径

#### Scenario: 中文标签与帮助

- **WHEN** schema 字段提供 `title`、`description`、`placeholder` 与 `example`
- **THEN** 管理端表单 MUST 展示这些中文标签、帮助、占位与示例

### Requirement: 用例写入必须按 schema 校验并给出结构化错误

用例新增、编辑、导入与提升 MUST 按所属数据集 schema 校验 `question`、`answer`、`expectedAnswer`、`expect`、`expected`、`metadata`、`tags`。不合法 MUST 拒绝并返回包含行号（导入时）、字段路径、稳定错误码与可读中文原因的结构化结果，MUST NOT 截断、静默丢弃或只返回首个模糊错误。

#### Scenario: 嵌套字段缺失必填项

- **WHEN** 导入行中的嵌套对象缺少 schema 声明的必填字段
- **THEN** 该行 MUST 被判为不合法，错误包含行号、完整字段路径与「必填字段缺失」中文原因

#### Scenario: 字段类型或长度错误

- **WHEN** 字段值类型不符、超出长度上限或不在枚举内
- **THEN** 错误 MUST 标明该字段路径与对应错误码，且该条数据 MUST NOT 写入

#### Scenario: schema 变更只影响后续写入

- **WHEN** 数据集更新 schema 后查看历史版本与历史运行
- **THEN** 历史快照与历史运行 MUST 仍按其原 schema 解释，新写入 MUST 按新 schema 校验

### Requirement: 数据集必须具有治理元数据与冻结保护

数据集 SHALL 记录用途、状态（`active`/`frozen`/`archived`）、负责人、系统来源标记与规范主集标识等治理信息。状态为 `frozen` 的数据集 MUST 拒绝所有用例写入、导入、编辑、删除、恢复与 schema 修改；MUST NOT 以只在前端隐藏按钮代替后端拒绝。

#### Scenario: 冻结数据集写入被拒

- **WHEN** 管理员对冻结数据集提交新增、编辑、删除、恢复、导入或 schema 修改
- **THEN** 请求 MUST 返回 400 与可读原因，数据集内容保持不变

#### Scenario: 规范主集可识别

- **WHEN** 管理员查看数据集列表
- **THEN** 列表 MUST 能区分规范主集、冻结留出集、归档集与系统临时集

#### Scenario: 系统临时集默认收起

- **WHEN** 管理员打开默认数据集列表
- **THEN** 系统 `e2e:*` 临时集 MUST 收起到独立分区，MUST NOT 与主评测集混排

### Requirement: 数据集必须支持克隆派生

系统 SHALL 支持克隆已有数据集为新数据集，复制其 schema 与已发布版本的用例，并要求新数据集使用不同名称。克隆 MUST NOT 修改源数据集；冻结/留出集 MUST 只能通过克隆派生新集后编辑。

#### Scenario: 克隆冻结集

- **WHEN** 管理员克隆一个冻结数据集并填写新名称、用途与负责人
- **THEN** 系统 MUST 创建可写的新数据集，其 schema 与用例内容与源集一致，源集保持不变

#### Scenario: 克隆名称冲突

- **WHEN** 克隆请求的目标名称已存在
- **THEN** 系统 MUST 返回 409，MUST NOT 创建重复数据集

### Requirement: 数据集必须支持受保护的软删除

数据集 SHALL 支持软删除：管理员确认后仅标记删除，管理端数据集列表 MUST 不再展示已删除数据集；历史运行、版本快照与审计 MUST 保持可读。冻结数据集、规范主评测集与系统 `e2e:*` 数据集 MUST 拒绝删除。已删除数据集 MUST 拒绝编辑、导入、发布与克隆。重复删除 MUST 幂等成功且 MUST NOT 重复写审计。

#### Scenario: 确认软删除

- **WHEN** 管理员在管理端点击删除并在确认框确认（确认框显示数据集名称与用例数）
- **THEN** 数据集 MUST 被标记为已删除，列表 MUST 不再展示，历史运行、版本与审计仍可读

#### Scenario: 取消删除

- **WHEN** 管理员在确认框点击取消
- **THEN** 数据集状态与列表 MUST 保持不变，且 MUST NOT 产生审计记录

#### Scenario: 受保护数据集拒绝删除

- **WHEN** 管理员尝试删除冻结集、规范主评测集或系统 `e2e:*` 数据集
- **THEN** 后端 MUST 返回 400 与可读原因，数据集内容与状态 MUST 保持不变

#### Scenario: 已删除数据集拒绝后续写入

- **WHEN** 管理员对已删除数据集提交编辑、导入、发布或克隆请求
- **THEN** 后端 MUST 拒绝请求且 MUST NOT 修改数据

#### Scenario: 重复与并发删除幂等

- **WHEN** 多次删除同一数据集，或两个管理员并发删除
- **THEN** MUST 仅生效一次并只记录一次删除审计，后续重复请求 MUST 返回成功且无额外副作用

#### Scenario: 删除失败不留半状态

- **WHEN** 软删除写入数据库失败
- **THEN** 请求 MUST 返回明确错误，数据集 MUST 保持删除前状态

### Requirement: 数据集列表必须支持分类内分页

管理端数据集列表 SHALL 在每个分类与搜索结果内分页展示，默认每页 10 条，并显示当前页、总页数与当前筛选结果总数；支持上一页与下一页且边界按钮不可用。切换分类或修改搜索 MUST 回到第 1 页；当前页因删除或筛选变空时 MUST 自动回退到最后一个有效页。列表加载失败时 MUST 显示明确错误并支持重试，MUST NOT 展示不完整旧页数据。

#### Scenario: 分类内翻页

- **WHEN** 当前分类下数据集超过 10 个
- **THEN** 列表 MUST 每页展示 10 条并显示页码与总数，点击下一页 MUST 展示下一批数据

#### Scenario: 筛选重置页码

- **WHEN** 管理员在第 2 页切换分类或输入搜索词
- **THEN** 列表 MUST 回到第 1 页并展示新筛选结果

#### Scenario: 页码自动回退

- **WHEN** 管理员位于最后一页且该页数据集被删除或筛选后为空
- **THEN** 列表 MUST 自动回退到最后一个有效页，MUST NOT 出现空白页

#### Scenario: 列表加载失败

- **WHEN** 数据集列表请求失败
- **THEN** 页面 MUST 显示明确错误与重试入口，MUST NOT 展示半页旧数据

### Requirement: 数据集创建必须提供模板化向导

管理端创建数据集 SHALL 提供向导：填写基本信息、选择预置模板或复制已有数据集、预览并编辑字段定义，并提供高级模式直接编辑 schema。预置模板 MUST 仅预填 schema 与中文说明，MUST NOT 绑定运行分支或绕过公共契约。

#### Scenario: 使用预置模板创建

- **WHEN** 测试工程师选择「RAG 知识问答」模板并填写名称与负责人
- **THEN** 系统 MUST 创建带对应 schema、中文字段标签与示例的数据集，无需手写 JSON

#### Scenario: 从空白创建

- **WHEN** 测试工程师选择空白模板创建
- **THEN** 系统 MUST 生成包含 `question` 等公共字段的最小可用 schema，可继续编辑字段

#### Scenario: 高级模式非法 schema

- **WHEN** 管理员在高级模式提交非法 schema
- **THEN** 系统 MUST 返回字段级校验错误，MUST NOT 创建数据集

### Requirement: 用例编辑必须提供 schema 驱动表单与来源展示

管理端写用例 SHALL 按数据集 schema 动态渲染表单，支持对象与数组的嵌套子表单，并为复杂字段提供原始 JSON 模式与即时校验。用例 MUST 展示来源（手工、导入、反馈、标注提升等）与变更历史，编辑 MUST 生成行级新版本，删除为软删并可恢复。

#### Scenario: 嵌套字段表单编辑

- **WHEN** 管理员编辑含嵌套对象与数组字段的用例
- **THEN** 表单 MUST 按 schema 展示中文字段并可保存，服务端校验失败时错误定位到字段

#### Scenario: 来源可追溯

- **WHEN** 管理员查看一条由反馈或标注提升生成的用例
- **THEN** 系统 MUST 展示其来源标识与关联对象

#### Scenario: 编辑保留未提交字段

- **WHEN** 管理员只修改用例的部分字段并保存
- **THEN** 未提交的 `expect` 键与 `metadata` 未知键 MUST 被保留，同时产生新版本

### Requirement: 数据集导入必须提供模板、模板下载与多格式上传

管理端导入 SHALL 支持下载当前数据集模板与当前版本快照，并支持上传或粘贴 CSV、JSONL、JSON。模板 MUST 包含中文字段说明与示例行；CSV 中复杂字段以 JSON 单元格表示并有示例。导入 MUST 仍以幂等业务标识去重，重复导入 MUST NOT 产生重复用例或覆盖历史版本。

#### Scenario: 下载模板并导入

- **WHEN** 管理员下载数据集 CSV 模板、填写两行后上传
- **THEN** 系统 MUST 正确解析简单字段与 JSON 单元格，并展示待确认的导入预览

#### Scenario: 重复导入幂等

- **WHEN** 管理员对同一数据集重复提交同一批用例
- **THEN** 命中相同 `externalKey` 且内容未变的条目 MUST 记为跳过，MUST NOT 产生新版本或重复用例

#### Scenario: 导入内容变更产生新版本

- **WHEN** 同一 `externalKey` 的导入内容与现有版本不同
- **THEN** 导入 MUST 产生新的用例行版本，旧版本保持可查

### Requirement: 导入必须先预校验且不写库

系统 SHALL 提供导入预校验能力，在不写入任何用例的前提下返回：逐行逐字段错误（行号、字段路径、错误码、中文原因）、同数据集重复、跨数据集重复与留出集泄露提示、以及预计新增/更新/跳过数量。管理端 MUST 先展示预览并由人工确认后才提交写入。

#### Scenario: 预校验不产生副作用

- **WHEN** 管理员上传含错误行的文件并执行预校验
- **THEN** 响应 MUST 返回结构化错误与预计计数，且数据库 MUST NOT 新增或修改任何用例

#### Scenario: 留出集泄露提示

- **WHEN** 预校验发现某条题干与冻结留出集用例规范化后相同
- **THEN** 结果 MUST 以警告或阻断标明命中留出集与重复用例，MUST NOT 静默通过

#### Scenario: 错误修正后确认导入

- **WHEN** 管理员修正全部阻断错误并确认导入
- **THEN** 系统 MUST 按预览范围提交，返回新增、更新、跳过与失败计数；部分失败后重试 MUST 保持幂等

### Requirement: 数据集发布前必须展示相对激活版本的差异

管理端 SHALL 展示当前草稿相对激活版本的新增、修改、删除差异摘要，发布时 MUST 要求填写原因并确认。未发布草稿 MUST 不影响回归读取；发布 MUST 产生不可变新版本并更新激活指针，回滚 MUST 只切换激活指针。

#### Scenario: 查看未发布修改

- **WHEN** 管理员在数据集页修改或新增用例但未发布
- **THEN** 页面 MUST 显示未发布修改数量，回归入口 MUST 仍读取原激活版本

#### Scenario: 确认发布

- **WHEN** 管理员查看差异摘要、填写原因并确认发布
- **THEN** 系统 MUST 创建新版本快照并切换激活指针，差异内容与实际发布结果一致

#### Scenario: 回滚版本

- **WHEN** 管理员把激活指针切回旧版本
- **THEN** 后续运行 MUST 读取旧版本，历史运行 MUST 仍按各自钉住的版本解释

### Requirement: 评测运行必须只从已发布数据集版本读取

评测 harness SHALL 以数据库中的已发布版本为唯一配置源：默认解析数据集当前激活版本，或按显式版本标识钉住指定已发布版本。读取 MUST 只接受已发布版本，MUST NOT 读取草稿或仓库中的题集 JSONL 作为配置；缺失数据集或版本 MUST 明确报错。

#### Scenario: 默认读取激活版本

- **WHEN** 评测入口未指定版本标识
- **THEN** 系统 MUST 解析该数据集当前激活版本并在本次运行全程钉住

#### Scenario: 指定旧版本复现

- **WHEN** 调用方显式指定一个已发布旧版本标识
- **THEN** 系统 MUST 读取该版本内容，MUST NOT 被当前激活版本或后续发布影响

#### Scenario: 未发布草稿不可读

- **WHEN** 数据集仅有未发布用例修改而没有新版本
- **THEN** 运行 MUST 读取最近已发布版本，MUST NOT 包含草稿修改

#### Scenario: 不存在版本

- **WHEN** 调用方指定的版本标识不存在或未发布
- **THEN** 系统 MUST 返回明确错误并退出，MUST NOT 回退到本地文件或空数据集

### Requirement: 本地版本缓存必须是可删可校验的只读派生

harness SHALL 按数据集与版本标识缓存已发布用例到本地版本目录，缓存条目 MUST 包含版本标识、内容哈希与行内容校验值。缓存命中 MUST 校验版本与本地内容摘要一致才跳过下载；未命中或新版本 MUST 分页下载、按公共契约校验后以原子替换写入，MUST NOT 暴露半写文件；缓存可由用户手动删除重建。

#### Scenario: 首次下载与二次命中

- **WHEN** 首次运行读取某版本，随后再次运行读取同一版本
- **THEN** 首次 MUST 下载并写入缓存，第二次 MUST 校验摘要通过后直接使用缓存，不再下载用例

#### Scenario: 缓存损坏后重下

- **WHEN** 缓存文件内容摘要与记录不一致或文件缺失
- **THEN** 系统 MUST 重新下载并原子替换缓存，MUST NOT 使用损坏内容

#### Scenario: 并发写入同一版本

- **WHEN** 两个进程同时首次读取同一版本
- **THEN** 两者 MUST 读取到完整一致的用例，缓存目录 MUST NOT 出现半写或混合内容

#### Scenario: schema 变更不影响旧缓存

- **WHEN** 数据集发布新版本后再次读取旧版本
- **THEN** 旧版本隔离缓存 MUST 保持可用，内容与首次读取一致

### Requirement: 缓存获取失败必须显式且离线模式可追溯

未显式声明离线时，后端或网络失败 MUST 报错退出，MUST NOT 静默回退到旧缓存或仓库 JSONL；仅当调用方显式启用离线且目标版本存在完整合法缓存时才允许运行，并且报告 MUST 标记 `offline=true`。所有运行报告 MUST 记录数据集标识、名称、版本标识、版本号与内容哈希作为 provenance。

#### Scenario: 后端不可用且未离线

- **WHEN** 后端不可用且运行未启用离线模式
- **THEN** 评测 MUST 明确报错退出，MUST NOT 使用旧缓存冒充正常来源

#### Scenario: 显式离线且有合法缓存

- **WHEN** 后端不可用、调用方显式启用离线且目标版本缓存完整
- **THEN** 评测 MUST 使用缓存运行，报告 MUST 标记数据来源为离线缓存并记录版本与内容哈希

#### Scenario: 离线但无缓存

- **WHEN** 调用方启用离线但目标版本没有合法缓存
- **THEN** 评测 MUST 报错退出，MUST NOT 返回空数据集或回退仓库文件

#### Scenario: 报告记录 provenance

- **WHEN** 任一评测入口完成一次运行
- **THEN** 报告 MUST 包含数据集标识、数据集名称、版本标识、版本号与内容哈希

### Requirement: 所有评测入口必须统一消费数据集版本

e2e、RAG、意图回放与查重、任务、会话、校验与 benchmark 入口 SHALL 通过同一数据集客户端读取已发布版本，并统一支持数据集选择、版本钉住与离线开关参数。Python 与 Node 入口 MUST 复用同一套鉴权、下载、校验与缓存逻辑，MUST NOT 各自实现一套读取契约。

#### Scenario: 各入口参数一致

- **WHEN** 调用任一评测入口并传入数据集名、版本标识或离线开关
- **THEN** 各入口 MUST 以相同语义解析版本、缓存与离线行为

#### Scenario: 默认主集名称

- **WHEN** 某评测入口未指定数据集
- **THEN** 其默认 MUST 使用对应规范主集：RAG/e2e 为 `golden-kb`，意图为 `intent-golden`，任务为 `task-golden`，会话为 `conversation-golden`

#### Scenario: 运行路径不读取仓库题集

- **WHEN** 检查任一评测入口的运行读取路径
- **THEN** 其 MUST NOT 读取仓库中的在用题集 JSONL；JSONL 只允许作为导入导出格式

### Requirement: 存量题集迁移必须可校验且保留 git 历史

存量在用题集 SHALL 通过一次性迁移转换为公共契约，经管理端 API 幂等导入并发布；删除原 JSONL 前 MUST 完成规范化逐行比对且无差异。迁移 MUST 保留原业务标识为 `externalKey`，冻结集 MUST 标记冻结，`golden-kb` 既有数据与激活版本 MUST 保持不重建，历史运行与报告 MUST 仍可读。

#### Scenario: dry-run 校验

- **WHEN** 运行迁移 dry-run
- **THEN** 输出计划迁移的数据集、条数、schema 与全部校验错误，MUST NOT 写库

#### Scenario: 导入发布后规范化比对

- **WHEN** 迁移完成后对 DB 已发布版本与迁移前 JSONL 做规范化逐行比对
- **THEN** 两者 MUST 无差异才允许删除在用 JSONL；存在差异 MUST 停止并列出差异

#### Scenario: 冻结集迁移后只读

- **WHEN** 留出集迁移发布完成
- **THEN** 数据集 MUST 标记为冻结并拒绝后续写入

### Requirement: 数据集配置写操作必须受权限与审计约束

数据集创建与软删除、用例、导入、发布、克隆与治理元数据的写操作 SHALL 仅允许管理员及以上角色，只读角色 MUST 返回 403 且无写入；每次写操作 MUST 记录操作者、目标、动作、改前/改后与原因。预校验与读取 MUST 不写审计或业务数据；被拒绝的请求 MUST NOT 留下部分写入。

#### Scenario: 只读角色尝试写入

- **WHEN** 只读角色调用数据集创建、导入、发布或删除接口
- **THEN** 系统 MUST 返回 403，数据集与审计均无新增记录

#### Scenario: 删除留痕

- **WHEN** 管理员成功软删除一个数据集
- **THEN** 审计 MUST 记录操作者、数据集、删除动作与原因

#### Scenario: 发布留痕

- **WHEN** 管理员确认发布数据集版本并填写原因
- **THEN** 审计 MUST 记录操作者、数据集、版本与发布原因

### Requirement: 辅助能力只能通过管理端 API 操作

后续 AI 辅助能力 SHALL 复用与管理端相同的 API、schema 校验、查重、权限与审计；辅助写入前 MUST 经预校验与人工确认，MUST NOT 直接连接数据库、绕过权限、自动发布版本或自动登记基线，产出 MUST 标记为辅助来源且不得伪造人工标签。本期 MUST NOT 引入模型调用或自动写入。

#### Scenario: 辅助能力提交用例

- **WHEN** 后续辅助能力提交一批候选用例
- **THEN** 其 MUST 走预校验与人工确认流程，写入后标记辅助来源并保留审计

#### Scenario: 本期范围

- **WHEN** 本期交付完成时检查系统
- **THEN** 系统 MUST NOT 包含自动发布、自动登记基线或模型辅助写入路径

### Requirement: 政策类评测参照必须与知识库和策略真源一致
政策或知识库变更时，受影响 golden 用例的 `expectedAnswer` SHALL 从 canonical 知识库与策略真源推演并同步；政策类用例集 MUST 至少覆盖「无券泛问」「有券问叠加」「闪购+券」三类场景。用例更新 MUST 先经管理端导入预校验，再通过管理端 API 导入并发布新数据集版本，MUST NOT 直接写数据库；本治理变更 MUST NOT 修改判官口径或 metric spec 版本。

#### Scenario: 政策用例对齐并发布
- **WHEN** 优惠策略与知识库完成收敛
- **THEN** 受影响用例的参照答案已更新、三类新用例已创建、新数据集版本已发布，且判官与 metric 版本保持不变

### Requirement: 知识评测用例必须登记结构化必答事实

新发布的数据集版本中，知识类评测用例 SHALL 登记结构化必答事实列表 `requiredFacts`（契约 v2），每项包含`factId`、`factText`、`sourceRefs` 与 `essentiality`（`must_have` 或 `supporting`）。每个用例 MUST 至少有一条 `must_have`；`must_have` MUST 带可解析到激活知识库的精确来源，`supporting` 缺失不影响完整度判定。`expectedAnswer` 仅保留展示与参考用途，MUST NOT 在运行时决定判分范围。缺少 `requiredFacts` 或契约 v2 必填字段的新知识用例 MUST 在发布校验被拦截，或在该用例运行结果中标为 `missing_reference` 并单列，MUST NOT 进入准确率分母；旧数据集版本 MUST 保持不变并仍可查询。

#### Scenario: 新版本登记必答事实

- **WHEN** 管理员在新数据集版本中登记一条知识用例并提供契约 v2 的 `requiredFacts`
- **THEN** 发布后的该用例包含结构化必答事实，每项带事实标识、文本、等级与来源引用，且至少一条为 `must_have`

#### Scenario: 缺少必答事实

- **WHEN** 新数据集版本中的知识用例未登记 `requiredFacts`
- **THEN** 发布校验 MUST 拦截并给出字段级原因，或该用例运行标为 `missing_reference` 且不进入准确率分母

#### Scenario: 缺少事实等级

- **WHEN** 新数据集版本中的知识用例有 `requiredFacts`，但任一条目缺少 `essentiality` 或取值非法
- **THEN** 发布校验 MUST 以字段级错误拦截

#### Scenario: 没有必答事实

- **WHEN** 新数据集版本中的知识用例所有事实均为 `supporting`，没有 `must_have`
- **THEN** 发布校验 MUST 拦截并指出至少需要一条 `must_have`

#### Scenario: 可选事实不改变完整度

- **WHEN** 用例的 `must_have` 事实全部被回答覆盖，但某条 `supporting` 事实未提及
- **THEN** 该遗漏 MUST 仅作为诊断信息记录，MUST NOT 使判决变为 `incomplete`

#### Scenario: 旧版本不可变

- **WHEN** 数据集引入契约 v2 后查看既有已发布版本
- **THEN** 旧版本内容、哈希与运行解释保持不变，不会被自动回填或改写

#### Scenario: 预期答案不再决定判分范围

- **WHEN** 用例同时登记 `expectedAnswer` 与 `requiredFacts`
- **THEN** 判分范围 MUST 仅取自 `requiredFacts` 中的 `must_have` 事实，`expectedAnswer` 仅用于展示与参考

### Requirement: 必答事实来源必须可解析到激活知识库

知识用例的 `must_have` 事实 SHALL 至少有一条 `sourceRefs` 同时包含 `documentVersionId`、`docKey`、`chunkId` 与 `sectionPath`，并 MUST 在发布时解析到当前激活知识库：版本标识属于对应文档的激活版本，分块属于该文档版本且章节路径与分块标题路径一致，文档标识属于用例 `expectedDocIds`。`supporting` 事实的来源引用 MUST 至少满足结构校验；提供精确字段时同样 SHALL 可解析。知识库版本变化后，旧数据集版本保持不可变，但过期来源 MUST 被标记为待复核。

#### Scenario: 精确来源解析成功

- **WHEN** 知识用例的 `must_have` 事实提供四项精确来源，且版本、文档、分块与章节均匹配当前激活知识库
- **THEN** 发布校验通过

#### Scenario: 仅文档级来源被拦截

- **WHEN** 知识用例的 `must_have` 事实仅提供 `docKey`，或缺少 `documentVersionId`、`chunkId`、`sectionPath` 中任一项
- **THEN** 发布校验 MUST 以字段级错误拦截

#### Scenario: 来源与知识库不匹配

- **WHEN** `must_have` 来源的分块不存在、属于其他文档版本，或 `sectionPath` 与分块标题路径不一致
- **THEN** 发布校验 MUST 拦截并指出不匹配的事实与来源字段

#### Scenario: 文档不在期望文档范围

- **WHEN** `must_have` 来源的 `docKey` 不在用例 `expectedDocIds` 中
- **THEN** 发布校验 MUST 拦截并指出越界文档

#### Scenario: 知识库版本更新后来源过期

- **WHEN** 文档产生并激活新版本，使已发布数据集版本中的来源引用不再指向激活版本
- **THEN** 系统 MUST 将该来源标记为待复核，历史数据集版本保持可读；沿用过期来源发布新版本 MUST 被拦截

### Requirement: 数据集版本必须记录事实契约版本与指纹

每个数据集版本 SHALL 可判定其事实契约版本：`required_facts_v2` 或历史 `legacy_v1`。内容哈希与 `requiredFacts` 指纹 MUST 包含 `essentiality` 与来源引用的规范值；仅修改等级或来源引用 MUST 改变指纹并使跨运行直接比较失效。迁移到契约 v2 MUST 显式逐条确认，MUST NOT 自动为旧事实补默认等级。

#### Scenario: 新版本记录契约 v2

- **WHEN** 发布包含契约 v2 知识用例的数据集版本
- **THEN** 版本快照与运行元数据 MUST 记录 `required_facts_v2`

#### Scenario: 历史版本按 legacy 读取

- **WHEN** 读取引入契约 v2 之前发布的数据集版本
- **THEN** 该版本 MUST 按 `legacy_v1` 读取且内容不变，不回填 `essentiality`

#### Scenario: 等级或来源变化影响指纹

- **WHEN** 某条事实从 `supporting` 改为 `must_have`，或精确来源字段发生变化
- **THEN** 数据集版本指纹 MUST 变化，与该版本之前运行的直接比较 MUST 被拒绝并说明参照已变化

#### Scenario: 迁移不得静默升级

- **WHEN** 将历史 `legacy_v1` 用例迁移为契约 v2
- **THEN** 每条事实的 `essentiality` 与精确来源 MUST 来自显式确认，未确认的事实 MUST NOT 被默认标为 `must_have`

### Requirement: 数据集发布契约校验不得按名称隐式跳过

发布契约校验 SHALL 适用于所有知识用例。隐式按数据集名称或前缀跳过校验 MUST NOT 存在；仅在数据集元数据显式声明豁免并记录原因与批准人时 MAY 跳过，且该数据集版本 MUST 标记为契约未验证、其运行 MUST NOT 登记为基线。

#### Scenario: 名称前缀不豁免校验

- **WHEN** 名称以前缀形式命名的数据集包含缺少契约 v2 必答事实的知识用例且未显式声明豁免
- **THEN** 发布校验 MUST 拦截并给出字段级错误

#### Scenario: 显式豁免可见且不可登记基线

- **WHEN** 数据集元数据显式声明契约豁免并记录原因与批准人
- **THEN** 发布 MAY 跳过必答事实契约校验，版本 MUST 标记为契约未验证，其运行 MUST NOT 登记为基线
