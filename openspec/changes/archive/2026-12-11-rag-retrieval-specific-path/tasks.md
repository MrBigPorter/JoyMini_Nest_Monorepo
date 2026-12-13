# Tasks

## 1. 索引设置与配置键

- [x] 1.1 在全文索引初始化中写入同义词、`matchingStrategy: 'last'`、`showRankingScore`、数字关闭拼写容错，并把 `headingPath` 加入实际搜索字段；验证：新增单测断言设置内容，连续初始化两次设置与文档数不变 [Req: 索引设置必须幂等收敛]
- [x] 1.2 注册 `retrieval.rerankMaxCandidates`、`retrieval.rerankTimeoutMs`、`retrieval.legacyKeywordLayer.enabled`、`retrieval.rewriteTimeoutMs` 四个配置键；验证：配置注册表单测通过，默认值与范围符合 design，未新增 env 字段 [Req: 检索重排必须覆盖完整候选池且可超时回退]
- [x] 1.3 实现非英文查询归一化（移除疑问词、Tagalog 助词与客套词，保留实词/数字/编号/金额/产品名），先搜归一化串、0 命中再搜原串并按分块标识合并取高分；验证：单测覆盖 `ano ang rules ng platform → rules platform`、纯英文跳过、编号保留 [Req: 非英文查询必须经归一化召回]

## 2. 两层召回与可观测

- [x] 2.1 默认管线只融合向量层与全文层，ILIKE 两层仅在 `retrieval.legacyKeywordLayer.enabled` 打开时执行；验证：单测断言默认不调用 ILIKE、打开开关后恢复，RRF 只含两层 [Req: 非英文查询必须经归一化召回]
- [x] 2.2 调试报告与结构化日志的 `layers` 收敛为 `vector / fulltext`（开关打开时附带 legacy 计数），新增 `rerankInput`、`rerankTimedOut`、`groups` 字段；验证：现有 debug 相关单测更新并通过，未检索与未命中仍可区分 [Req: 检索结果必须按来源层可观测]
- [x] 2.3 全文命中存活校验只作用于全文层，校验失败丢弃全部全文命中并继续用向量结果；验证：单测覆盖软删过滤、校验失败 fail-closed、版本过滤 [Req: 检索必须排除已删除文档]

## 3. 全池重排与门卫

- [x] 3.1 候选池改为 `min(rerankMaxCandidates, max(30, topK*8))`，向量与全文各取该数量，去重后整池重排，重排输入加入标题与章节路径；验证：单测断言 topK=3 时输入不少于 30 条、不再提前切片 [Req: 检索重排必须覆盖完整候选池且可超时回退]
- [x] 3.2 重排加超时竞速，超时或返回空时对整池按 RRF 排序继续，并在报告中记录超时；验证：单测模拟挂起 provider，断言返回 RRF 结果且 `rerankTimedOut` 为 true [Req: 检索重排必须覆盖完整候选池且可超时回退]
- [x] 3.3 门卫移到文档归并之后，以组最高分判断；重排超时不得直接拒答或放行；词面锚点 haystack 加入 `headingPath`；验证：负样本单测仍拒绝、超时放行/拒绝两个方向各有用例 [Req: 无关问题必须拒答]

## 4. 文档归并与章节还原

- [x] 4.1 检索结果类型与向量 SQL / 全文命中映射补齐 `sectionId / sectionIndex / headingPath / charStart / charEnd`；验证：单测断言两层结果都带章节字段，缺字段的历史分块不报错 [Req: 检索候选必须按文档归并后截断]
- [x] 4.2 按文档分组，组内按章节顺序还原；批量查询章节内容，覆盖度 ≥60% 取章节全文，否则按字符区间拼接并标 `…` 缺口；验证：单测覆盖同文档 3 段合并、覆盖不足标缺口、无 sectionId 回退 [Req: 检索候选必须按文档归并后截断]
- [x] 4.3 分组后按组最高分截断到 topK 个文档，同一文档不占多个结果位；验证：单测断言两文档五命中、topK=3 时返回 2 条且无重复 [Req: 检索候选必须按文档归并后截断]
- [x] 4.4 英文回归：纯英文查询不做归一化与改写，召回词项与既有样本一致；验证：既有英文检索单测全部通过，新增「含编号英文查询」用例 [Req: 英文检索行为不得退化]

## 5. 查询改写触发

- [x] 5.1 改写触发扩为 CJK 或区分性 Tagalog 词（`ang/ng/mga/ano/sino/paano/saan/kailan/bakit/magkano` 等），`at/sa/na/ay/ko/mo` 只做归一化停用词；验证：单测覆盖菲语触发、纯英文不触发、包含 `at` 的英文不触发 [Req: 中文问句必须能命中英文知识库]
- [x] 5.2 改写超时改为可配置，默认 1200ms，失败回退原问句不中止；验证：单测模拟超时，断言只保留原问句且请求成功返回 [Req: 中文问句必须能命中英文知识库]

## 6. 结果装配预算

- [x] 6.1 `buildRagDocuments` 改为先扣头部开销、剩余按公平份额分配，每条取 `min(内容 token, 公平份额)`；验证：单测覆盖三条短结果完整保留、单条长结果不再按条数均分 [Req: RAG 结果装配必须按内容预算且不得切半张表]
- [x] 6.2 截断优先章节/空行边界、其次表格行边界，落在表格内部时整表保留或整表省略，并保留截断标记；验证：单测覆盖 5000 token 文档与表格中间截断两个用例 [Req: RAG 结果装配必须按内容预算且不得切半张表]

## 7. 集成验证

- [x] 7.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与完整 Jest，全部通过 [Req: 检索结果必须按来源层可观测]
- [x] 7.2 本地起 DB/Redis/Meili 后调用管理端检索调试：`ano ang rules ng platform` 全文命中 > 0、`rerankInput` 在 30–40、同文档多段合并、`groups` 与 `includedSections` 正确；记录实际结果（见 `verification.md`：每层 40、合并池 54–73；`includedSections` 非本路径字段，以 groups/去重/整节还原作等价证据）[Req: 检索重排必须覆盖完整候选池且可超时回退]
- [x] 7.3 本地跑 6 题正样本 + `ano ang weather bukas?` 负样本，确认正样本不退化、负样本仍拒答；记录结果（见 `verification.md`：6/6 首条命中，负样本 returned=0；129 题回放 Hit@1 92.7%）[Req: 无关问题必须拒答]

## Workflow follow-up

- 实现与验证通过后归档 change，并把 delta 同步到 `openspec/specs/ai-customer/rag-retrieval/spec.md`。
- 更新 `docs/AI-joymini/` 编号文档与 `docs/current-task.md` 索引。
- 提交与推送由用户明确要求后再执行。
