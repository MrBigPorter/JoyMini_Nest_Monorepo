# Proposal

## Why

最新知识问答评测中的 3 条准确率失败（`knowledge:r82`、`knowledge:rz06`、`knowledge:rz54`）暴露的是系统性口径错误而非三个单点 bug：`correctness-v2` 把 `expectedAnswer` 当作唯一权威，证据与预期答案冲突时以预期答案为准，等于让 golden 压过知识库；同时 `kbAccuracy` 把「不编造」「检索/KB 是否覆盖」「回答是否完整」「是否与 golden 一致」合成一个布尔，导致漏答被记为不忠实、KB 缺内容被记为回答错误。

知识库文档才是权威。需要把评测契约改成「以 KB 为唯一真源」：预期答案降级为问题级目标事实，判定拆成 `complete / incomplete / incorrect / reference_gap`，指标按维度分账并新开指标族版本，KB 缺口进入内容待办而不是回答错误。本阶段只改评测契约、判官版本、指标与离线审计，不改回答链路、不改知识库文档、不改现有用例。

## What Changes

- **KB 为唯一真源**：预期答案降级为问题级参考与目标事实，每个目标事实必须能在 golden KB chunk 中找到支持；KB 与预期答案冲突时以 KB 为准并标记参考待修。
- **正确性判官升版**：新增输入规范 `v7`（沿用 v6 证据角色格式）与 `correctness-v3` 提示词，输出分层判定 `complete | incomplete | incorrect | reference_gap` 以及缺失事实/无据断言；`reference_gap` 不是回答错误也不是判官错误，不计入模型准确率分母。`correctness-v1/v2` 与 `v5/v6` 输入规范保持不可变，历史运行不重算。
- **指标拆分与版本化**：新增指标族 `answer_accuracy-v4` 与指标规范版本 `6`：`answerCompleteness`、`groundedCorrectRate`、独立 `faithfulness`、`kbGapCount` / `referenceGapRate` 单列；`METRIC_SPEC_VERSION`、服务端接受版本与 `METRICS.md` 同步；旧 `kbAccuracy` 与新口径不可直接比较。
- **golden 溯源审计**：新增离线审计脚本 `tools/eval/e2e/audit-golden-grounding.mjs`，对知识用例把预期答案拆为目标事实并对照 golden 文档 chunk 判 `kb_grounded` / `kb_gap`，产出 KB 缺口清单；不自动改文档、不判回答错。
- **内置判官与映射预置**：预置 `rag-answer-correctness` v3 与内置 `v7` 变量映射；旧版本与旧映射保留，供历史运行解释与对照。
- **BREAKING（指标口径）**：新运行默认使用 `v7` / `correctness-v3` 与指标规范版本 6；旧版本运行仍可查看但不得与新口径直接比较。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `ai-customer/quality-loop`：修改「答案准确率必须以预期答案为参照」「判官失败必须与回答错误分账」；新增「答案指标必须按维度分账且版本化」「预期答案目标事实必须可溯源到知识库」。
- `admin-ai/quality-loop`：修改「内置判官必须以可追踪的内置版本预置」「判官输入必须由变量映射驱动」，支持正确性判官 v3 与内置 v7 输入规范。

## Impact

- `apps/api/src/admin/rag/`：判官提示词、输入规范、变量映射、判官服务与 DTO 及单测。
- `apps/api/src/admin/ai-eval/`：内置判官预置、指标版本常量、质量契约指标族与单测。
- `tools/eval/e2e/`：`judge.mjs`、`metrics-spec.mjs`、`report.mjs`、`rejudge.mjs`、`run.mjs`、`external-sync.mjs`、`METRICS.md`、版本一致性测试；新增 `audit-golden-grounding.mjs` 及测试。
- 版本与基线：指标规范升至 6；旧基线需离线重判验证，不重算历史运行。
- 范围外：不改 `apps/api/src/client/ai-customer/**` 回答链路、不改知识库 md、不改现有用例、不做部署。
