# Design

## Context

- 判官端点现状：`resolveSources` 按 `expectedDocIds`/`citedDocIds`/`citedChunkIds` 取 chunk，`buildJudgeInput` 拼 `QUESTION / ANSWER / SOURCES`，再重复采样聚合。v4（A 口径）已把被引文档收窄到 citation 的 `chunkId`，但 B 口径仍把 golden 文档全部 chunk 拼进输入。
- 数据集：`tools/eval/rag/golden.jsonl` + `golden.realistic.jsonl` 共 195 行，其中正样本 163 条（提案已按实际数据修正，简报里的「50 条」是旧口径）。
- Langfuse correctness 的变量映射是 `query + output + ground_truth`；判官只看到预期答案，不看到知识文档。
- 约束：不动 DB schema；历史运行不可变；DeepSeek 配额按 UTC 日切，全量重判另排。

## Goals / Non-Goals

**Goals:**
- B 判官输入只含问题、回答、预期答案；任何文档正文/chunk 不得进入准确率判定。
- A 忠实度保持 v4 行为：只喂回答实际引用的 chunk。
- 缺预期答案的用例可解释：`missing_reference`、不进分母、报告单列。
- 判分参照可追溯：预期答案随数据集快照记录版本与哈希。

**Non-Goals:**
- 不改 A 的输入规则与 `strict-v2` 忠实度提示词。
- 不重判历史运行；不做 claim-level 拆句；不改判官模型供应商。

## Decisions

1. **新增输入规范 v5，B 走独立分支**。`expectedAnswer` 存在时，判官输入为 `QUESTION / ANSWER / EXPECTED_ANSWER`，不调用 `resolveSources`；`sources`/docId 参数在 v5 下不参与 B。`EVAL_JUDGE_SPEC=v4` 仍可切回旧口径做对照，默认 v5。
2. **B 使用独立的 correctness 提示词（`correctness-v1`）**，而不是把预期答案当作一条 source 喂给 `strict-v2`。理由：`strict-v2` 只检查「声明是否被来源支持」，会把遗漏判为不违规；correctness 要求回答与预期答案一致且不遗漏关键事实。A 继续使用 `strict-v2`，两套提示词分开版本化。
   - 备选：复用 `strict-v2` + 预期答案作为单一 source。改动更小，但语义退化为「回答被标准答案支持」，遗漏无法判负，与 Langfuse correctness 不一致，因此不采用。
3. **`missing_reference` 不是判官失败**。用例缺 `expectedAnswer` 时端点直接返回 `faithful: null`、`reason: missing_reference`、`errorKind: not_applicable`，不发起模型调用；指标侧从准确率分母排除并单列。沿用既有 `not_applicable` 语义，避免污染判官错误率。
4. **数据字段与校验**。golden 行新增 `expectedAnswer`（非空字符串、≤4000 字符）；loader 只透传该字段，不改既有 `expectedDocIds`（检索指标仍用）。数据集指纹纳入 `expectedAnswer`，参照变化时运行不可比。
5. **版本与留痕**。`JUDGE_INPUT_SPEC_VERSION` → v5；B 的 `judgePromptVersion` 记为 `correctness-v1`；`METRIC_SPEC_VERSION` → 4（分母排除 `missing_reference`，参照物定义变更）。响应新增 `referenceKind: expected_answer | missing`，报告与运行快照原样保存。
6. **兼容旧调用方**。仍传 `sources` 的调用按既有行为判定；未传 `expectedAnswer` 且未传 `expectedDocIds` 时行为不变（`no_sources`）。现存 A 口径的 `citedChunkIds` 路径保留。

## Risks / Trade-offs

- [预期答案质量决定判分上限] → 每条 2–4 句、只写可核事实；人工复核后再用于基线；抽样与旧口径对照。
- [新提示词使分数与历史运行不可比] → 版本号齐全才允许比较；历史运行标为诊断，不登记新基线。
- [缺参照比例高导致分母过小] → 报告单列 `missing_reference`；分母 <20 沿用「样本不足」规则，不下结论。
- [预期答案超长再次触发截断] → 数据侧 4000 字符上限 + 输入侧兜底并记录截断标记。
- [判官把「未提及」误判为「不一致」] → correctness 提示词明确区分「矛盾」与「未提及」；五例验收覆盖 r24/r47/r96/rz16/rz20 的翻转原因。

## Migration Plan

1. 代码与五例验收用例先行：v5 输入、correctness 提示词、`missing_reference` 通路。
2. 为 163 条正样本补 `expectedAnswer`，人工复核；未补的用例自动落入 `missing_reference`，不阻塞运行。
3. 本地重判五例，确认判官输入不含文档、无来源截断；全量 50 例以上重判另排（配额按日切）。
4. 回滚：`EVAL_JUDGE_SPEC=v4` 恢复旧口径；数据字段为新增，不影响旧读取。
