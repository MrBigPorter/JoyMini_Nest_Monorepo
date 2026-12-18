# Tasks

## 1. Schema 与知识结构化事实集

- [x] 1.1 在 Prisma schema 增补 `KnowledgeFactSet`、`KnowledgeFact` 及 `AiEvalCase`、`AiEvalCaseVersion` 的 `requiredFacts` 可空 JSON 字段与迁移；验证 `yarn prisma validate` 与迁移生成成功、旧字段与旧数据读取不受影响 [Req: 知识文档必须生成结构化事实集]
- [x] 1.2 实现事实抽取流水线：按文档版本分块生成结构化事实（condition、conclusion、sourceChunkId、sourceSectionPath），全部写入成功后才在同一事务把事实集置为 ready，失败置 failed 并记录原因；验证单测覆盖成功、部分失败不激活、ready 实例可读取 [Req: 知识文档必须生成结构化事实集]
- [x] 1.3 实现稳定 `factId` 生成、版本内唯一约束、同版本重复/并发处理的幂等与复用逻辑；验证单测断言重复生成标识一致、并发只产生一份事实集、不同版本不复用标识 [Req: 结构化事实必须可追溯且标识稳定]
- [x] 1.4 实现文档版本回滚/激活切换时读取对应版本事实集的路径；验证单测覆盖回滚后读取旧版本事实集且旧事实集内容不变 [Req: 知识文档必须生成结构化事实集]
- [x] 1.5 增加事实集状态与失败原因的管理端可查询字段（或复用现有文档版本详情）；验证接口/查询单测返回 ready/failed 与失败原因 [Req: 结构化事实必须可追溯且标识稳定]

## 2. 评测数据集 requiredFacts

- [x] 2.1 在数据集 DTO、导入导出、用例编辑/行级版本与查询中接入 `requiredFacts` 字段，校验每项含唯一 `factId`、`factText`、`sourceRefs` 并给出字段级结构化错误；验证单测覆盖合法写入、缺字段/重复 factId 拒绝、编辑产生新版本且旧版本不变 [Req: 知识评测用例必须登记结构化必答事实]
- [x] 2.2 实现新数据集版本发布校验：新发布版本的知识用例缺 `requiredFacts` 时拦截并给出字段级原因；验证单测覆盖发布被拦与合法发布成功 [Req: 知识评测用例必须登记结构化必答事实]
- [x] 2.3 将 `requiredFacts` 纳入数据集版本快照/内容哈希与参照变化比较逻辑，并把运行时缺失场景兜底标为 `missing_reference`；验证单测覆盖旧版本哈希不变、`requiredFacts` 变化导致不可直接比较、缺失时单列且不进准确率分母 [Req: 知识评测用例必须登记结构化必答事实]
- [x] 2.4 确认数据集页面/编辑表单展示与编辑 `requiredFacts`（沿用既有 schema 驱动表单），并验证编辑用例保留 `expectedAnswer` 与 `requiredFacts` 各自无损 [Req: 知识评测用例必须登记结构化必答事实]

## 3. 运行时 AnswerPlan 与覆盖闸门

- [x] 3.1 实现 Planner：请求范围内从激活 KB 的 ready 事实筛选并产出 `AnswerPlan`，确保运行时数据流不读取用例 `expectedAnswer`/`requiredFacts`；验证单测覆盖有事实生成计划、无事实走既有降级、评测参照字段不在运行时输入 [Req: 知识回答必须先形成必答事实计划]
- [x] 3.2 调整回答生成提示：存在计划时注入必答事实清单并要求逐条覆盖，消解原指令 11/12 的宽窄冲突；验证提示构建单测覆盖有计划/无计划两种输出 [Req: 知识回答必须先形成必答事实计划]
- [x] 3.3 实现 Coverage Gate 校验器：逐 factId 输出 covered/not_covered，结构化结果并可解析；验证单测覆盖全覆盖、部分缺失、校验器返回畸形输出 [Req: 回答发布前必须完成事实覆盖校验]
- [x] 3.4 实现缺项一次受约束补写与二次校验：补写输入仅含缺失 factIds；仍缺项转 `degraded_missing_facts` 并走澄清/转人工，不发布草稿；验证单测覆盖补写成功（`repaired`）与补写后仍缺（降级且不发布） [Req: 回答发布前必须完成事实覆盖校验]
- [x] 3.5 实现校验依赖失败（不可用、超时、限流）的 fail-closed 降级原因区分；验证单测分别注入三类失败，断言降级原因不同且不被标记覆盖通过 [Req: 回答发布前必须完成事实覆盖校验]
- [x] 3.6 允许回答包含 KB 支持的额外事实而不触闸门失败；验证单测断言额外事实通过且不与缺项混淆 [Req: 回答发布前必须完成事实覆盖校验]
- [x] 3.7 在轮次元数据记录 `answerPlan`（factIds、gateStatus、missingFactIds、repairAttempts、degradedReason、checkerVersion）并确保评测可读取；验证单测与集成断言记录字段齐全、依赖失败与缺项可区分、不改变回答正文 [Req: 回答计划与覆盖闸门结果必须可观测]

## 4. 判官输入 v8 与 correctness-v4 / 内置判官 v4

- [x] 4.1 扩展判官输入规范 v8：新增 `REQUIRED_FACTS` 变量并逐条渲染 factId、条件范围、结论与来源引用，判官输入不再含 `EXPECTED_ANSWER`；验证单测断言 v8 输入结构、`REQUIRED_FACTS` 必填、v5–v7 重放逐字不变 [Req: 判官输入必须由变量映射驱动]
- [x] 4.2 增加内置映射 `judge-input-v8` 及幂等预置；验证映射单测断言 `REQUIRED_FACTS` 来源装配、缺失变量报错含变量名、旧映射不变 [Req: 判官输入必须由变量映射驱动]
- [x] 4.3 增加提示词 `correctness-v4` 与配对解析（`v8 ↔ correctness-v4`），判定顺序按 incorrect → reference_gap → incomplete → complete，输出 `missingFactIds`/`gapFactIds`；验证提示词单测与解析单测覆盖四类结论、KB 额外事实不扩大范围、错配失败 [Req: 判官完整度只按契约必答事实判定]
- [x] 4.4 追加内置 `rag-answer-correctness` v4 预置并设为新运行默认，v1–v3 保持不可变可查、可停用；验证预置单测覆盖空库/重复并发幂等、v4 使用 `correctness-v4`、旧版本不被修改 [Req: 内置判官必须以可追踪的内置版本预置]
- [x] 4.5 判官结果解析与落库支持 `missingFactIds`/`gapFactIds`，并验证 `requiredFacts` 缺失时调用侧标 `missing_reference`、`reference_gap` 不进准确率分母 [Req: 判官完整度只按契约必答事实判定]
- [ ] 4.6 更新证据装配逻辑：仅按契约必答事实判完整度，KB 证据保留用于支持/矛盾/额外事实验证，golden 不可用仍按既有 `evidence_unavailable`；验证 `rag-faithfulness.service.spec.ts` 相关用例通过 [Req: 判官完整度只按契约必答事实判定]

## 5. 指标 answer_accuracy-v5 与报告分账

- [ ] 5.1 在质量契约注册表新增 `answer_accuracy-v5`（指标规范版本 7），同步服务端接受版本与口径文本，旧族保留注册用于历史读取；验证注册表与服务端版本单测通过 [Req: 答案指标必须按维度分账且版本化]
- [ ] 5.2 更新指标聚合与比较入口：v5 分维度计算、`reference_gap`/`missing_reference`/`judge_error` 不进准确率分母，新旧族比较拒绝并给原因，历史运行不重算；验证单测覆盖分层分母、跨族拒比、旧运行可读 [Req: 答案指标必须按维度分账且版本化]
- [ ] 5.3 更新外部 harness 指标族声明与报告输出（`tools/eval/e2e`），并单列 `coverageGate` 的通过/补写/缺项降级/依赖失败计数；验证 harness 单测与报告字段断言覆盖分母与分账 [Req: 答案指标必须按维度分账且版本化]
- [ ] 5.4 报告展示 `incomplete` 的 `missingFactIds` 与 `reference_gap` 的 `gapFactIds`；验证报告单测断言这些字段可见且不改变 verdict 统计 [Req: 答案准确率必须以预期答案为参照]
- [ ] 5.5 更新基线登记与比较门槛：要求同指标族且 `requiredFacts` 指纹同源，版本/一致率/判官错误率门槛保持；验证单测覆盖跨族拒绝、指纹不同拒绝、满足条件允许 [Req: 答案准确率必须以预期答案为参照]

## 6. Golden 溯源审计升级

- [ ] 6.1 改造 `tools/eval/e2e/audit-golden-grounding.mjs` 以 `requiredFacts` 为审计对象并对照激活 KB 判定 `kb_grounded`/`kb_gap`，输出缺口清单（caseId、factId、factText、文档/章节）；验证脚本测试覆盖 grounded、gap、重复运行结果一致 [Req: 预期答案目标事实必须可溯源到知识库]
- [ ] 6.2 增加候选 `requiredFacts` 草案生成选项（从 `expectedAnswer` + KB），输出到独立报告目录且不写 KB/用例/数据集指纹；验证测试断言草案不产生任何写请求且用例与指纹不变 [Req: 预期答案目标事实必须可溯源到知识库]

## 7. 集成、回填与切换验证

- [ ] 7.1 为当前激活知识文档执行事实抽取回填并输出成功/失败清单；验证回填后激活文档均有 ready 事实集或显式失败记录 [Req: 知识文档必须生成结构化事实集]
- [ ] 7.2 运行离线回放/集成测试验证生成→闸门→评测闭环：覆盖正常通过、缺项补写、补写仍缺降级、依赖失败分账、judge v4 四类结论；验证测试全绿且 `yarn workspace @lucky/api tsc --noEmit --pretty` 通过 [Req: 回答发布前必须完成事实覆盖校验]
- [ ] 7.3 为现有知识用例运行 golden 审计并人工确认一批 `requiredFacts`，发布一个新的数据集版本；验证新版本发布校验通过、旧版本哈希不变 [Req: 知识评测用例必须登记结构化必答事实]
- [ ] 7.4 在默认关闭开关下部署代码并做回滚演练：确认关闭时旧链路与旧指标不变、开启后新运行走 v8/correctness-v4/v5、关闭后可回退且历史 v4/v5 运行可查 [Req: 答案指标必须按维度分账且版本化]

## Workflow follow-up

- 归档本 change 并同步主 specs；`openspec validate --strict` 与全量相关测试/定向 e2e 报告作为收尾证据。
