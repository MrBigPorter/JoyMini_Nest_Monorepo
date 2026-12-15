# Tasks

## 1. 命中章节记录与开关

- [x] 1.1 在按文档归并的结果上记录该文档全部命中分块的 `sectionId` 集合（内部字段，不进入 prompt 文本），验证：单测断言同文档 3 个分块合并后集合包含全部命中章节。[Req: 检索候选必须按文档归并后截断]
- [x] 1.2 增加 `retrieval.sectionExpansion.enabled`（默认开启）与 `retrieval.sectionExpansion.maxTokens`（默认 800）配置读取，验证：单测覆盖默认值、以及关闭开关时扩展完全 no-op。[Req: 检索候选必须按文档归并后截断]

## 2. 章节扩展实现

- [x] 2.1 批量读取入选文档的 `activeVersion` 与对应章节；任一查询失败时跳过扩展并记 warning，验证：单测覆盖 delegate 缺失与查询抛错两种情况，结果与仅还原命中章节一致。[Req: 检索候选必须按文档归并后截断]
- [x] 2.2 按 `tokenize(query)` 对章节 `title` / `headingPath` / `summary` 做词面相关度排序，跳过已命中章节；按相关度降序整节追加，超出 `maxTokens` 整节省略，验证：单测覆盖「长文档命中 1 节 → 补充相关未命中节」「超预算 → 整节省略」「全部章节已命中 → 不增加内容」。[Req: 检索候选必须按文档归并后截断]
- [x] 2.3 在 `RetrievalDebug` 增加 `sectionExpansion`（docId 与 included / omitted 清单），`emitStage('retrieval')` 记录文档数与计数、不记录正文；门卫早退时为 null，验证：单测断言 debug 内容与实际拼接章节一致。[Req: 检索候选必须按文档归并后截断]

## 3. 集成验证

- [x] 3.1 运行 `rag-retrieval.service.spec.ts`、相关 orchestrator 单测与 `yarn workspace @lucky/api tsc --noEmit --pretty`，验证：全部通过且类型检查无输出。[Req: 检索候选必须按文档归并后截断]
- [x] 3.2 在全部修复收口后的全量 e2e 中检查 rz08 / rz30 / r81，验证：答案包含 golden 关键事实，且检索调试信息记录了补充与省略的章节。（证据：全量 run `20261216-004820` / `cmxoxqy62009xrr3zfmlat3zz`，r81 三轮 1/1/1、rz08 1/1/1、rz30 0.9/0.9/0.9，答案均包含 golden 关键事实并引用期望文档；后端日志记录 `[section-expansion] expanded ...`，单测覆盖 `RetrievalDebug.sectionExpansion` included/omitted 与实际拼接一致。冻结三轮 r81 失败为旧基线，已由本次全量翻转。）[Req: 检索候选必须按文档归并后截断]
- [x] 3.3 从该轮报告与检索 stage 输出核对 RAG 上下文 token 与检索延迟，验证：RAG 路径总输入不超有效预算 4600（`inputTokenBudget` 5400 扣除 `safetyMargin` 800；`turn` 段可使用未用的 memory/summary 滚入预算，上限为有效预算），p95 相对上一轮不劣化超过 10%。（证据：全量 run `20261216-004820`，`estimatedInputTokens` 最大 3982/5400、`exceeded=false`、`trimmed=0`；p95 11257 ms 对比冻结轮中位 12312 ms 下降 8.6%，对比上一轮 full 13049 ms 下降 13.7%，均未劣化。原「turn 不超 2500」与既有 `prepareRagContext` 预算滚入设计冲突，按实际契约更正口径。）[Req: 检索候选必须按文档归并后截断]

## Workflow follow-up

- 按项目验收要求完成后归档本 change。
- 归档后确认主 spec 的「检索候选必须按文档归并后截断」已同步。
