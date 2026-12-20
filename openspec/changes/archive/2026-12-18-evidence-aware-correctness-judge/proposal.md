# Proposal

## Why

当前 `kbAccuracy` 判官只拿到 `QUESTION / ANSWER / EXPECTED_ANSWER`，无法区分「预期答案没写但文档里存在的额外事实」和「真正编造的额外事实」，于是把 r82、rz24 中的真实额外事实判成幻觉；同时预期答案把「回答必需事实」和「可选补充信息」混在一段文本里，导致漏答非必需补充也可能被判错。需要把答案正确性判定升级为**证据感知、证据分角色、规则可版本化**的口径，避免继续靠单个用例调 prompt 或改 `expectedAnswer` 打补丁。

## What Changes

- **BREAKING（指标口径）**：`kbAccuracy` 判官输入升级为证据感知的 `judgeSpecVersion = v6`：`EXPECTED_ANSWER` 仍是唯一 ground truth，另按角色提供 golden 文档 chunk 与回答实际引用 chunk；额外事实被 golden 或引用文档支持时不扣分，无任何证据支持才判为错误。
- 正确性提示词升级为 `correctness-v2`：明确矛盾优先、必需事实按用户问题范围判定、额外事实按证据核验、文档与预期答案冲突以预期答案为准。
- 证据不可用时显式返回 `judge_error`（新增 `evidence_unavailable` 分类），不进入准确率分母，不静默退化为只看预期答案；输入截断、去重与来源角色可追溯。
- 版本链同步：`JUDGE_INPUT_SPEC_VERSION` v5→v6、`CORRECTNESS_PROMPT_VERSION` correctness-v1→correctness-v2、`METRIC_SPEC_VERSION` 4→5；保留 v5 作为离线对照，旧基线不可直接比较。
- 外部 harness 修复补判路径缺失 `citedChunkIds`、`referenceKind` 判断与版本展示/重判；`METRICS.md` 与旧 v3 文档描述同步修正。
- 内部质量控制台新增内置 `rag-answer-correctness` v2，与外部端点复用同一证据装配与提示词；v1 不原地修改，保留给历史规则，明确为 legacy 口径。
- 不修改任何用例 `expectedAnswer`、golden 文档或数据集指纹；r82 等真实缺失不强行翻绿。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `ai-customer/quality-loop`：修改「答案准确率必须以预期答案为参照」和「判官失败必须与回答错误分账」，新增证据角色与 `evidence_unavailable` 要求。
- `admin-ai/quality-loop`：修改内置判官预置与变量映射要求，支持答案正确性判官 v2 及内置 v6 证据输入，v1/v5 继续保留。

## Impact

- `apps/api/src/admin/rag/`：判官输入规范、提示词、服务、DTO/controller 及单测。
- `apps/api/src/admin/ai-eval/`：内置 evaluator seed、变量映射、内部 assignment judgement 证据装配及单测。
- `tools/eval/e2e/`：judge/admin/run/rejudge/report/metrics 与指标文档、版本一致性测试。
- 版本与基线：`METRIC_SPEC_VERSION` 升至 5；旧 v4 基线不可直接比较，需离线重判验证后重新跑全量基线。
- 评分与成本：判官输入增加文档证据，单次输入长度/成本上升；沿用既有来源预算并在重判中统计一致率、失败率与耗时。
