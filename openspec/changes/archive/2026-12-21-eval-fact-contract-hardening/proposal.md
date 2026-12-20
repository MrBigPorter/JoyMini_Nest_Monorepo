# Proposal

## Why

评测用例的 `requiredFacts` 目前只校验结构，不区分「必须答到」与「答到更好」，也不强制来源可核验，导致可选/相邻事实被登记为必答事实后，判官严格按契约判 `incomplete`，把用例契约错误算成模型漏答。2026-12-19 对 15 条抽样用例的只读审计发现：7/15 用例含可选或相邻事实被标为必需（至少 13/52 条事实约 25% 属可选/混合），1/15 含知识库不支持的内容，3/15 的来源 `sourceRefs` 章节/分块写错，5/15 仅有 `docKey` 级别来源；修正范围与来源后，已知 5 条 `incomplete` 预计全部可通过。问题不在单条用例，而在契约没有把「事实是否必答」和「证据是否精确」变成发布前可验证的约束。

## What Changes

- **BREAKING** 评测用例 `requiredFacts` 升级为契约 v2：每条事实新增 `essentiality`（`must_have` | `supporting`）；一个用例至少有一条 `must_have`；`must_have` 必须携带可解析到当前激活知识库的精确来源（`documentVersionId`、`docKey`、`chunkId`、`sectionPath`），仅 `docKey` 或文档级来源不再算有效精确来源；`supporting` 可省略但不得影响完整度结论。
- 发布闸门从结构校验升级为确定性契约校验：缺失/非法 `essentiality`、无 `must_have`、`must_have` 来源不精确、分块/章节不存在或与文档不匹配、文档不在 `expectedDocIds` 内均以字段级错误拦截发布；`e2e:` 数据集旁路不再跳过知识用例契约校验（确需跳过仅允许显式声明）。
- Golden 语义审计扩展：除现有 `kb_grounded` / `kb_gap` 外，输出事实作用域与来源一致性告警（可选事实标成 `must_have`、来源错配、KB 不支持），确定性错误硬拦截，语义可疑项标记待人工复核；审计保持只读，不写 KB/用例/数据集。
- 判官与输入规范升级：新增判官输入规范 v9 与提示词 `correctness-v5`，完整度只按 `must_have` 判定；`supporting` 漏答记入诊断字段 `omittedSupportingFactIds`，不导致 `incomplete`；`reference_gap` 只针对 `must_have`；内置判官追加 v5 并与 v9 成对绑定，旧版本（v7/v8、`correctness-v3`/`correctness-v4`、内置 v1–v4）只读保留。
- 指标体系升级：新增指标族 `answer_accuracy-v6` / 指标规范版本 8，把放行指标（`mustHaveCompleteness`、`mustHaveGroundedCorrectRate`、`hitAt3`）与诊断指标（`supportingCoverage`、`factCoverage`）分账；旧指标族保留用于历史运行解释，跨族/跨契约比较被拒绝并说明原因。
- 版本与基线一致性：报告元数据记录数据集契约版本、判官输入/提示词版本与指标规范版本；基线登记只接受同指标族且同 `requiredFacts` 契约指纹的运行；知识库版本变化使旧来源引用进入待复核清单。
- 当前数据集执行一次性迁移：以审计结果和人工复核为准补齐 `essentiality` 与精确来源，不静默把旧事实默认升级为 `must_have`；迁移形成新的数据集版本，旧版本与旧运行保持不可变。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `ai-quality/eval-dataset`: `requiredFacts` 契约升级为带 `essentiality` 与精确来源的 v2；发布闸门新增确定性来源/作用域校验与 `e2e:` 旁路收紧；版本快照、内容指纹与迁移规则更新。
- `ai-customer/quality-loop`: 判官按 `must_have` / `supporting` 分账判分；指标族升级为 `answer_accuracy-v6` / 指标规范版本 8 并拆分放行与诊断指标；golden 审计扩展作用域/来源校验；基线与报告记录并校验契约与版本一致性。
- `admin-ai/quality-loop`: 新增判官输入规范 v9 变量映射、`correctness-v5` 与内置判官 v5；数据治理表单/接口支持 `essentiality` 与来源字段校验提示；旧判官与映射保持不可变。

## Impact

- 后端 API：`required-facts.ts`、`eval-dataset-version.service.ts`、`ai-eval-dataset.service.ts`、`judge-input-spec.ts`、`variable-mapping.definitions.ts`、`judge-prompts.ts`、`rag-faithfulness.service.ts`、`eval-config-seed.service.ts` 及质量契约注册表/报告服务。
- 评测工具：`tools/eval/e2e/metrics-spec.mjs`、`judge.mjs`、`run.mjs`、`rejudge.mjs`、`judge-normalization.mjs`、`audit-golden-grounding.mjs`、`METRICS.md` 及对应测试。
- 管理端：`apps/admin-next/src/components/ai-ops/dataset-governance/` 的 `requiredFacts` schema、表单与展示。
- 数据：`requiredFacts` 存放在既有 JSON 列中，无需新增数据库表；需发布新的数据集版本并重建/重算基线；旧版本、旧判官与旧指标族保持只读可查。
- 不涉及检索链路、意图路由、工具调用、回答生成模型、知识库内容改写、环境变量、nginx 或部署配置。
