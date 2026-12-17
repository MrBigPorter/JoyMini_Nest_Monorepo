# Design

## Context

现有链路：`judge-input-spec.ts` 的 `v6` 把 `QUESTION / ANSWER / EXPECTED_ANSWER / REFERENCE_SOURCES / CITED_SOURCES` 按角色装配后交给 `correctness-v2`；`rag-faithfulness.service.ts` 解析布尔 `faithful` 并做三次多数聚合；harness 的 `metrics-spec.mjs`（`METRIC_SPEC_VERSION = 5`）用 `faithful` 计算 `answerAccuracy`。`correctness-v1/v2`、`v5/v6` 已被历史运行引用，必须保持不可变。判官结构化输出走 `jsonMode`（DeepSeek 不支持 `jsonSchema`），格式约束由提示词与解析器共同保证。动机与需求见 `proposal.md` 与 delta specs。

## Goals / Non-Goals

**Goals:**

- 在不改回答链路与知识库文档的前提下，把「KB 是唯一权威、预期答案是参考」落到判官输入、提示词、结果结构与指标。
- 新旧口径并存：新运行默认 `v7` / `correctness-v3` / 指标规范 6；旧运行可读、不可重算、不可混比。
- `reference_gap` 与 `judge_error`、回答错误三者严格分账。
- 离线可重判与 golden 审计，产出 KB 缺口清单。

**Non-Goals:**

- 不改 `apps/api/src/client/ai-customer/**`、不改知识库 md、不改现有用例与数据集指纹。
- 不引入新模型供应商、不改判官超时/重试预算、不做部署。
- 不在本阶段做运行时答案覆盖补齐。

## Decisions

### D1. `v7` 复用 `v6` 的输入格式，只新增版本标识与内置映射

- `v7` 的输入段落与 `v6` 完全一致（五类变量、golden 优先、预算截断与去重逻辑复用 `buildV6Input`），但 `judgeSpecVersion` 与 `judgeInputHash` 记录为 `v7`，保证新旧运行哈希与快照可区分。
- 新增 `BUILTIN_JUDGE_INPUT_MAPPING_V7`（`judge-input-v7`），变量定义与 v6 相同；保留 `judge-input-v6` 供历史运行解释。
- 备选：直接在 v6 上改提示词。否决，因为 v6 已被 `correctness-v2` 历史运行钉住。

### D2. `correctness-v3` 输出分层 `verdict`，兼容保留 `faithful`/`score` 字段

- 结构化输出新增必填 `verdict`（`complete | incomplete | incorrect | reference_gap`），以及 `missingFacts: string[]`、`gapFacts: string[]`、`unsupportedClaims: string[]`、`reason`、`score`。
- 为兼容现有聚合与存储，服务端派生 `faithful`：`complete → true`；`incorrect → false`；`incomplete | reference_gap → null`（不完整不是不忠实，且 MUST NOT 记为 `faithful=false`）。`reference_gap` 记账为成功判定（非 `judge_error`），带 `verdict: 'reference_gap'`。
- 提示词规则：KB 是唯一权威；预期答案只用来提示用户期望的目标事实，目标事实须在 golden/cited 证据中找到出处；证据与预期答案冲突以证据为准并标注参考待修；漏掉 KB 可支持必答事实 → `incomplete`；与 KB 矛盾或无据实质断言 → `incorrect`；目标事实在 KB 无出处 → `reference_gap`。
- 三次重复采样聚合按 `verdict` 多数；`reference_gap` 与其它结论同样投票，平票/不足仍按既有规则记 `judge_error`。
- 备选：新增独立判官端点/字段。否决，现有端点、seed、harness 与快照字段已贯通，扩展现有结构改动面最小。

### D3. 指标拆分使用新指标族 `answer_accuracy-v4`，规范版本升至 6

- harness `metrics-spec.mjs` 新增：`answerCompleteness`（`complete/(complete+incomplete)`）、`groundedCorrectRate`（`complete/(complete+incomplete+incorrect)`）、`kbGapCount`、`referenceGapRate`、`verdictCounts`；`faithfulness` 仍来自严格忠实度判官独立展示。
- `METRIC_SPEC_VERSION` 5→6，`ai-eval-dataset.service.ts` 的 `CURRENT_METRIC_SPEC_VERSION`、`METRICS.md` 标题与 `quality-contract.registry.ts` 指标族登记同步；`version-alignment.test.mjs` 守住三者一致。
- 跨指标族比较在前端/报告沿用既有不可比守卫，不修改历史运行记录。
- 新运行默认 `EVAL_JUDGE_SPEC=v7`；`judgePromptVersionForSpec('v7') → 'correctness-v3'`；`rejudge.mjs` 升版到 `v6`，显式记录所用量规。

### D4. golden 溯源审计独立成脚本，复用判官证据装配

- `tools/eval/e2e/audit-golden-grounding.mjs` 读取 DB 激活数据集版本（复用 `dataset-source.mjs`），对每条带 `expectedAnswer` 与 `expectedDocIds` 的知识用例调用管理端判官接口（`answer = expectedAnswer`，携带 golden 证据、`judgeSpecVersion=v7`），把结果归类为 `kb_grounded`（`complete`/`incomplete` 且无缺出处事实）或 `kb_gap`（`reference_gap`），并把 `gapFacts`、文档/章节写入缺口清单。
- 只读数据集与知识库，输出到 `tools/eval/e2e/reports/golden-grounding-<ts>/`（json + md），不写库、不改 md。
- 备选：在判官服务里内置批量审计端点。否决，审计是离线运维工具，脚本复用现有端点即可，避免扩大 API 面。

### D5. 兼容与回滚

- 旧 `v5/v6`、`correctness-v1/v2`、内置 evaluator v1/v2、旧映射与旧指标族全部保留且不修改。
- 回滚方式：显式设置 `EVAL_JUDGE_SPEC=v6` 与使用旧版 harness；新指标族与旧口径不可并列比较，报告会标注版本。

## Risks / Trade-offs

- [判官需自行判断「KB 可支持的必答事实」，边界可能摇摆] → 提示词给出明确四分类定义与自洽约束；三次重复采样 + 多数聚合 + 一致性门槛；用离线重判 r82/rz06/rz54 与既有基线校准。
- [`reference_gap` 可能被滥用为「判官不想判」的逃逸口] → 仅当预期答案的目标事实在 golden/cited 证据中无出处时允许，必须列出 `gapFacts` 与查过的文档；无证据可用仍是 `judge_error`；指标单列 `referenceGapRate` 供人工复核。
- [旧基线不可直接比较会打断既有趋势] → 保留旧报告只读，用 `rejudge.mjs` 对最近基线离线重判按新口径出具对照，不重算历史 run。
- [judge 输入成本上升] → 复用 v6 的来源预算与截断记账，不扩大已有预算。

## Migration Plan

1. 后端先上线 v7/v3 与 seed，旧版本不受影响。
2. harness 默认切到 v7 与指标规范 6，同步 `METRICS.md` 与版本对齐检查。
3. 运行离线重判与 golden 审计，核对 `r82`/`rz54 → incomplete`、`rz06 → reference_gap`。
4. 确认后再跑全量新基线；旧基线保留只读，不可混比。

## Open Questions

无。
