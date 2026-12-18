# Tasks

## 1. 判官输入规范与变量映射（v7）

- [x] 1.1 在 `judge-input-spec.ts` 新增 `v7` 类型与默认解析，复用 v6 证据装配并保留 v7 版本标识；验证输入 hash 与 v6 可区分、旧 v5/v6 行为不变的单元测试通过 [Req: 判官输入必须由变量映射驱动]
- [x] 1.2 在 `variable-mapping.definitions.ts` 新增 `BUILTIN_JUDGE_INPUT_MAPPING_V7` 并在规范构建中识别 v7 映射；验证内置 v7 映射装配出五类角色变量且 v5/v6 映射不变的测试通过 [Req: 判官输入必须由变量映射驱动]

## 2. 正确性判官 v3 与分层判定

- [x] 2.1 在 `judge-prompts.ts` 新增 `CORRECTNESS_V3_PROMPT_VERSION` 与 `CORRECTNESS_V3_SYSTEM_PROMPT`（KB 唯一权威、四分类、reference_gap 规则），`correctnessPromptForSpecVersion('v7')` 指向 v3，保留 v1/v2 文本不变；验证提示词版本与 hash 契约测试通过 [Req: 答案准确率必须以预期答案为参照]
- [x] 2.2 在 `rag-faithfulness.service.ts` 扩展判官结果、解析与多数聚合支持 `verdict` / `missingFacts` / `gapFacts` 与 `reference_gap`（非 judge_error、faithful=null），并让 v7 走 v3 链路；验证分类、聚合与旧 v6 行为不变的单元测试通过 [Req: 判官失败必须与回答错误分账]
- [x] 2.3 更新 `dto/judge-rag.dto.ts` 与 controller 说明使 v7 可用；验证 DTO 字段与既有调用兼容的测试通过 [Req: 判官输入必须由变量映射驱动]

## 3. 内置判官预置与指标版本（后端）

- [x] 3.1 在 `BUILTIN_EVALUATORS` 追加 `rag-answer-correctness` v3 与 v7 映射输出定义，`eval-config-seed.service.ts` 幂等预置且不修改 v1/v2；验证 seed 单测（版本数、激活版本、幂等）通过 [Req: 内置判官必须以可追踪的内置版本预置]
- [x] 3.2 将 `ai-eval-dataset.service.ts` 的 `CURRENT_METRIC_SPEC_VERSION` 升至 6，并在 `quality-contract.registry.ts` 登记 `answer_accuracy-v4` 指标族；验证版本对齐与注册表单测通过 [Req: 答案指标必须按维度分账且版本化]

## 4. 评测 harness 指标与报告

- [x] 4.1 更新 `metrics-spec.mjs`：规范版本 6，新增 `answerCompleteness`、`groundedCorrectRate`、`kbGapCount`、`referenceGapRate`、`verdictCounts`，排除 `reference_gap`/`missing_reference`/`judge_error` 分母；验证 `metrics-spec` 相关测试通过 [Req: 答案指标必须按维度分账且版本化]
- [x] 4.2 更新 `judge.mjs`、`rejudge.mjs`、`run.mjs` 默认 `v7` / `correctness-v3`，透传持久化 `verdict`、`missingFacts`、`gapFacts`；验证 judge/rejudge/run 测试通过 [Req: 答案准确率必须以预期答案为参照]
- [x] 4.3 更新 `report.mjs` 与 `external-sync.mjs` 展示新指标族的四列对比与 `kbGap` 单列，阻止与旧族混比；验证 report/external-sync 测试通过 [Req: 答案指标必须按维度分账且版本化]
- [x] 4.4 更新 `METRICS.md` 至规范版本 6 并记录新指标定义与旧口径不可比说明；验证 `version-alignment.test.mjs` 通过 [Req: 答案指标必须按维度分账且版本化]

## 5. golden 溯源审计

- [x] 5.1 新增 `tools/eval/e2e/audit-golden-grounding.mjs`，读取激活数据集、复用判官证据接口输出 `kb_grounded`/`kb_gap` 清单（问题、缺口事实、文档/章节），不写库不改 md；验证脚本测试覆盖有出处、缺出处与不改用例三种情况 [Req: 预期答案目标事实必须可溯源到知识库]

## 6. 集成验证

- [x] 6.1 运行后端类型检查与相关 jest、harness node 测试、版本对齐测试全绿 [Req: 判官失败必须与回答错误分账]
- [x] 6.2 用新口径离线重判最近全量基线报告，确认 `r82`/`rz54 → incomplete`、`rz06 → reference_gap` 且缺口清单产出，并给出四列对比表 [Req: 答案指标必须按维度分账且版本化]
