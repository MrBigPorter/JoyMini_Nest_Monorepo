# Tasks

## 1. `requiredFacts` 契约 v2 与纯校验

- [x] 1.1 在 `apps/api/src/admin/ai-eval/required-facts.ts` 扩展契约 v2 类型与结构校验：`essentiality` 枚举、至少一条 `must_have`、`must_have` 精确来源四字段齐全、`expectedDocIds` 非空校验，并保留旧 `legacy_v1` 结构校验路径；验证单测覆盖合法 v2、缺等级、非法等级、无 `must_have`、`must_have` 缺任一精确字段、未知字段与旧结构兼容 [Req: 知识评测用例必须登记结构化必答事实]
- [x] 1.2 新增 `canonicalRequiredFactsV2` 与契约版本派生函数（`required_facts_v2` / `legacy_v1`，混合按 legacy），保持现有 v1 canonical 与历史哈希/指纹不变；验证单测断言 v1 输出逐字不变、v2 指纹随 `essentiality`/来源变化、混合版本判为 legacy [Req: 数据集版本必须记录事实契约版本与指纹]
- [x] 1.3 将数据集版本快照、内容哈希与 `requiredFacts` 指纹接入 v2 规范，并让运行元数据可读取 `datasetContractVersion`；验证单测覆盖新版本记录 `required_facts_v2`、历史版本按 `legacy_v1` 读取且哈希不变 [Req: 数据集版本必须记录事实契约版本与指纹]

## 2. 发布闸门与知识库来源解析

- [x] 2.1 实现批量来源解析校验（使用发布事务 `tx`、按 ID 集合分批查询）：解析 `documentVersionId`/`docKey`/`chunkId`/`sectionPath`，校验版本属于激活版本、分块属于同文档同版本、章节与 `headingPath` 一致、`docKey` 在 `expectedDocIds` 内，并输出字段级 `issues`；验证单测覆盖全部匹配、分块/章节错配、旧版本过期、越界文档、`expectedDocIds` 为空 [Req: 必答事实来源必须可解析到激活知识库]
- [x] 2.2 让 `supporting` 事实仅要求结构来源（携带精确字段时同样解析），确认其缺失不会触发发布字段级错误；验证单测覆盖 `supporting` 仅 `docKey` 可通过、携带错误精确字段仍被拦截 [Req: 必答事实来源必须可解析到激活知识库]
- [x] 2.3 移除 `eval-dataset-version.service.ts` 中按 `e2e:` 名称隐式跳过校验的分支，改为仅接受元数据显式 `requiredFactsContractExemption`（记录原因/批准人/时间）并在版本/运行中标记 `contractStatus: exempt`；验证单测覆盖名称前缀不再豁免、显式豁免可通过且不能登记基线 [Req: 数据集发布契约校验不得按名称隐式跳过]
- [x] 2.4 将发布校验接入事务前/事务内流程并保持错误汇总截断规则，确认不调用 LLM、批量查询次数有界；验证 `eval-dataset-version.service.spec.ts` 与新增解析测试通过 [Req: 必答事实来源必须可解析到激活知识库]
- [x] 2.5 检测知识库版本更新后的过期来源：提供按数据集版本列出待复核用例/来源的查询能力，并阻止沿用过期来源发布新版本；验证单测覆盖文档激活新版本后旧来源标待复核、历史版本仍可读、沿用旧来源发布被拦 [Req: 必答事实来源必须可解析到激活知识库]

## 3. 判官输入 v9、`correctness-v5` 与内置判官 v5

- [x] 3.1 在 `judge-input-spec.ts` 追加输入规范 v9：`REQUIRED_FACTS` 逐条渲染 `essentiality` 并按 `must_have`/`supporting` 分组，来源引用保持展示；验证单测断言 v9 输入结构、v5–v8 输出逐字不变 [Req: 判官输入必须由变量映射驱动]
- [x] 3.2 在 `variable-mapping.definitions.ts` 追加 `judge-input-v9` 内置映射并扩展 `specVersion` 校验到 v9，预置幂等；验证映射单测断言 v9 变量来源、旧映射不变、必填变量缺失仍显式失败 [Req: 判官输入必须由变量映射驱动]
- [x] 3.3 在 `judge-prompts.ts` 追加 `correctness-v5` 提示词与输出定义（新增 `omittedSupportingFactIds`），明确 `must_have` 决定 `incomplete`/`reference_gap`、`supporting` 漏答只记诊断、`supporting` 无 KB 支持不触发 `reference_gap`，并更新配对表为 `v9 ↔ correctness-v5`；验证提示词/输出定义单测覆盖四类判决、可选漏答仍 `complete`、错配失败 [Req: 判官完整度只按契约必答事实判定]
- [x] 3.4 追加内置 `rag-answer-correctness` v5 版本并幂等预置为新运行默认，确保 v1–v4 不可变可查询；验证 `eval-config-seed.service.spec.ts` 覆盖空库/重复并发幂等、v5 使用 `correctness-v5`、旧版本不被修改 [Req: 内置判官必须以可追踪的内置版本预置]
- [x] 3.5 更新 `rag-faithfulness.service.ts`：默认开关开启时选 v9、关闭时维持 v7，显式 v8 仍可用于历史回放；v9 仅接受 `required_facts_v2`，遇到 `legacy_v1` 显式失败或标 `missing_reference`，不推断默认等级；结果解析/落库支持 `omittedSupportingFactIds`；验证服务单测覆盖版本选择、legacy 拒绝、可选漏答不判 `incomplete`、非法输出降级 [Req: 判官完整度只按契约必答事实判定]
- [x] 3.6 更新判官输出归一化与 `judge.mjs`/`run.mjs`/`rejudge.mjs` 对 v9、`correctness-v5` 与 `omittedSupportingFactIds` 的支持，确保报告记录实际配对版本；验证 harness 单测覆盖 v9 判决解析、旧 v8 输出兼容与版本字段 [Req: 评测运行必须记录并校验契约版本组合]

## 4. 指标族 `answer_accuracy-v6` / 指标规范版本 8

- [x] 4.1 在 `quality-contract.registry.ts` 与服务端口径文本新增 `answer_accuracy-v6`（spec 8）与放行/诊断指标定义，保留旧族注册；验证注册表与服务端版本/口径一致性单测通过 [Req: 答案指标必须按维度分账且版本化]
- [x] 4.2 更新 `metrics-spec.mjs` 与 `METRICS.md`：实现 `mustHaveCompleteness`、`mustHaveGroundedCorrectRate`、`hitAt3`、`supportingCoverage`、`factCoverage` 口径、排除项与 N/A 处理，映射 `v9 → spec 8`、`v8 → spec 7`；验证 harness 指标单测覆盖分层分母、可选诊断、无 supporting 时 N/A、跨族拒比 [Req: 答案指标必须按维度分账且版本化]
- [x] 4.3 统一运行上下文写入报告元数据（`metricFamily`、`metricSpecVersion`、`judgeSpecVersion`、`judgePromptVersion`、`datasetContractVersion`、`requiredFactsFingerprint`），修复旧版本/旧提示词漂移；验证报告单测断言所有字段来自同一上下文且与配对一致 [Req: 评测运行必须记录并校验契约版本组合]
- [x] 4.4 扩展基线登记与比较校验：要求同指标族、同 `datasetContractVersion`、同 `requiredFacts` 指纹、同源判官版本配对，存在过期来源时拒绝并给出可读原因；验证 `ai-eval-external.service.spec.ts` 覆盖跨族/跨契约/指纹不同/过期来源拒绝与满足条件允许 [Req: 评测运行必须记录并校验契约版本组合]
- [x] 4.5 在报告中展示 `omittedSupportingFactIds` 与诊断指标，确保不影响 verdict 统计与放行指标；验证报告单测断言字段可见且 `mustHaveCompleteness` 不受 supporting 遗漏影响 [Req: 答案指标必须按维度分账且版本化]

## 5. Golden 审计 v3

- [x] 5.1 改造 `audit-golden-grounding.mjs` 升到 `AUDIT_VERSION="v3"`：先执行确定性前置检查（等级、`must_have`、精确来源、分块/章节、`expectedDocIds`），存在确定性错误时退出码非 0；验证脚本测试覆盖 grounded、kb_gap、错配/越界/无 must_have 确定性错误、重复运行结果一致 [Req: 预期答案目标事实必须可溯源到知识库]
- [x] 5.2 增加语义复核输出：可选/相邻事实标 `must_have`、`supporting` 无 KB 支持等输出 `scopeWarnings`，并保持只读（不写 KB/用例/数据集指纹）；验证测试断言告警字段、只读行为与报告写入范围 [Req: 预期答案目标事实必须可溯源到知识库]
- [x] 5.3 更新 `--propose-required-facts` 草案生成：为候选事实给出建议 `essentiality` 与可解析精确来源，未解析项留空并显式标注；验证测试断言草案仅是独立目录产物、不产生写请求、用例与指纹不变 [Req: 预期答案目标事实必须可溯源到知识库]

## 6. 管理端表单与校验展示

- [x] 6.1 更新 `dataset-governance-lib.ts` 的 `REQUIRED_FACTS_SCHEMA_NODE` 与相关类型，加入 `essentiality` 枚举与精确来源字段说明/校验提示；验证前端类型检查与表单 schema 单测通过 [Req: 数据集治理表单必须支持事实等级与精确来源]
- [x] 6.2 更新 `SchemaCaseForm.tsx` 等编辑/展示组件：支持选择 `essentiality`、显示四项来源字段、展示 `must_have` 至少一条/精确来源提示，并展示发布接口返回的字段级错误（含用例/事实/字段路径）；验证组件/页面行为测试或本地浏览器冒烟覆盖编辑保存与错误展示 [Req: 数据集治理表单必须支持事实等级与精确来源]
- [x] 6.3 历史 `legacy_v1` 用例在界面只读展示并提示需显式逐条确认迁移，不自动填 `must_have`；验证界面断言旧用例不显示自动升级结果、迁移保存产生行级新版本 [Req: 数据集治理表单必须支持事实等级与精确来源]

## 7. 迁移与集成验证

- [x] 7.1 编写/执行只读审计与草案导出流程，对当前激活数据集生成契约 v2 迁移清单（确定性错误、语义告警、精确来源候选），确认不直接写数据库；验证审计报告与草案落盘且数据集指纹不变 [Req: 数据集版本必须记录事实契约版本与指纹]
- [x] 7.2 通过管理端 API/表单完成一批真实用例的显式迁移并发布新的数据集版本，验证发布闸门通过、旧版本按 `legacy_v1` 可读、迁移后 `must_have` 与来源完整 [Req: 知识评测用例必须登记结构化必答事实]
- [x] 7.3 执行端到端/定向回放验证契约闭环：v9 判官对 `must_have` 漏答判 `incomplete`、仅漏 `supporting` 判 `complete`、无支持 `must_have` 判 `reference_gap`、`legacy_v1` 不被静默默认升级、`answer_accuracy-v6` 分层分母正确；验证相关 Jest 测试、harness 测试与 `yarn workspace @lucky/api tsc --noEmit --pretty` 通过 [Req: 答案准确率必须以预期答案为参照]
- [x] 7.4 用新数据集版本执行一次全量运行并尝试登记新基线，确认报告版本组合一致、无过期来源、旧基线族/旧运行仍可查；验证基线登记成功且跨族/跨契约比较被拒 [Req: 评测运行必须记录并校验契约版本组合]

## Workflow follow-up

- 归档本 change 并同步主 specs；生产部署与 `openspec validate --strict`、全量相关测试/回放报告另行确认。
