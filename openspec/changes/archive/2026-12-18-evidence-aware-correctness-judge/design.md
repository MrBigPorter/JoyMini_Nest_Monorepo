# Design

## Context

动机与范围见 `proposal.md`；可观察行为以本 change 的 delta specs 为准。当前实现有三个耦合点必须一起处理，否则会留下口径漂移：

- `judge-input-spec.ts` 的 `v5` 在存在 `expectedAnswer` 时只拼 `QUESTION / ANSWER / EXPECTED_ANSWER`，文档来源完全不进判官输入；`resolveSources()` 只在 `v4` 精确解析 `citedChunkIds`。
- `rag-faithfulness.service.ts` 把「正确性」和「忠实度」共用一套来源解析与 `referenceKind`；`judgeCorrectness()` 不解析任何证据。
- 内置判官通过 `eval-config-seed.service.ts` 按 `(key, version)` 幂等写入；当前按定义顺序逐条「新建判官才激活」，新增同 key 的 v2 在空库上不会自动成为激活版本。内部 `runAssignmentJudgements()` 只把 `{ answer }` 交给变量映射，没有证据上下文。

外部 harness 的补判路径（`run.mjs`）还漏传 `citedChunkIds`，`judge.mjs` 以 `referenceKind !== "expected_answer"` 推断是否来源判定，版本与文档散落在 `metrics-spec.mjs`、`METRICS.md`、`report.mjs`、`rejudge.mjs`。

## Goals / Non-Goals

**Goals:**

- 用单一证据装配实现 v6 正确性输入：golden 证据优先、cited 证据补充、预期答案始终为唯一 ground truth；证据不可用有显式错误语义。
- 保留 v5 / correctness-v1 可重放，使旧报告可离线对照；新默认口径统一到 v6 / correctness-v2 / metric 5 / rejudge v5。
- 内部 `rag-answer-correctness` v2 与外部端点共享提示词和证据装配，v1 只读保留。
- 让每个翻案都能在看板/报告中追溯到证据角色、截断与版本。

**Non-Goals:**

- 不改 `expectedAnswer`、golden 文档或数据集指纹；不为任何用例「翻绿」调参照。
- 不重写忠实度判官的 strict-v2 口径，也不把判官证据回流到产品回答链路。
- 不引入新的外部服务、新 env 必填项或数据库 schema 迁移；不改变评测运行/判分的队列与存储模型。

## Decisions

### 1. 一个证据装配器，两套角色

在 `apps/api/src/admin/rag/` 新增共享模块（例如 `judge-evidence.ts`），输入 `{ question, answer, expectedAnswer, referenceSources, citedSources }` 或 `{ expectedDocIds, citedDocIds, citedChunkIds }`，输出带角色的已解析证据与统计。`RagFaithfulnessService` 与内部评测路径共用它；内部路径直接把本轮 `RagCitation` 转成已解析 cited 证据，golden 仍按 `expectedDocIds` 从 `RagService` 取 chunk。

- 角色固定为 `golden`（`REFERENCE_SOURCES`）与 `cited`（`CITED_SOURCES`）。同一 chunk 同时命中两侧时归入 `golden`，从 cited 去重，避免同一事实重复占预算。
- `expectedDocIds` 非空但解析不到任何 golden chunk → 不调用模型，返回 `judge_error` + `errorKind: 'evidence_unavailable'`。
- 没有提供 `expectedDocIds` 时不要求 golden 证据；cited 缺失、单条解析失败只计数并继续判定，不升级为 `judge_error`。
- 忠实度判定（`strict-v2`）继续只使用本轮引用 chunk；证据装配器角色字段对它是不可用的旁路，防止与准确率证据混用。

**替代方案**：直接在 `judgeCorrectness()` 里拼 `sources` 文本。被否决——内部 v2 需要复用同一装配规则，且 golden/cited 去重、预算与缺失统计散在两处必然漂移。

### 2. 判官输入 v6 的文本格式与预算

v6 在任何包含文档证据的调用中生成如下块（顺序固定、块名唯一，便于判官与审计定位；实际内容先按现有 `redactForJudge()` 脱敏）：

```text
QUESTION:
...
ANSWER:
...
EXPECTED_ANSWER:
...
REFERENCE_SOURCES:
[GOLDEN docId=<docId> chunkId=<chunkId>]
...
CITED_SOURCES:
[CITED docId=<docId> chunkId=<chunkId>]
...
```

- 某一角色零条证据时省略该块，不写空块；输入中保留信息来源标识与 chunk 标识。
- 预算沿用 `JUDGE_MAX_SOURCE_CHARS=2000`、`JUDGE_MAX_TOTAL_SOURCE_CHARS=8000`、`JUDGE_MAX_ANSWER_CHARS=4000`、`JUDGE_MAX_EXPECTED_ANSWER_CHARS=4000`；**先分配 golden，再分配 cited 剩余预算**，同角色内按问题/回答词面相关度排序，同分按原始顺序 tie-break，保证 hash 稳定。
- `JudgeInputTruncation` 在既有 `truncatedSources / droppedSources / answerTruncated / expectedAnswerTruncated` 之上增加可选计数：`goldenSources / citedSources / missingCitedSources`（解析失败或找不到的引用证据数），并区分 `truncatedGoldenSources / droppedGoldenSources / truncatedCitedSources / droppedCitedSources`，供报告和审计读取。新增字段不参与 `judgeInputHash`。
- v6 的输入 hash 覆盖证据正文；同一输入必须得到同一 hash。`buildJudgeInputFromMapping` 识别内置 v6 映射时委托同一个构建函数，避免「端点一套、映射一套」。

**替代方案**：把 golden 与 cited 混在一个 `SOURCES` 块，只加个 tag。被否决——判官容易被 cited 文档中的冲突说法带跑，块级角色区分让提示词规则和审计都更明确。

### 3. `correctness-v2` 提示词与版本选择

新增 `correctness-v2` 提示词常量，保留 `correctness-v1` 常量供内置 v1 版本与离线对照，不原地修改 v1 文本或 hash。v2 规则：

1. `EXPECTED_ANSWER` 是唯一 ground truth；`REFERENCE_SOURCES` / `CITED_SOURCES` 只用于核验回答中的额外事实，不能推翻、放宽或改写预期答案。
2. 矛盾优先：回答与预期答案在事实、数字、日期、费用、路径、政策、范围上冲突即判 `faithful=false`，即使某份证据支持该错误表述。
3. 缺少回答问题所必需的预期答案事实判 `faithful=false`；预期答案中超出问题范围的邻近补充信息省略不算错。
4. 额外事实被任一角色证据支持且不与预期答案冲突，不扣分、不写入 `unsupportedClaims`；无证据支持的额外事实判 `faithful=false` 并引用该短语。
5. `unsupportedClaims` 只引用回答中的短语；`reason` 标注预期答案句或缺失事实/证据句。

服务层按判官输入规范版本选取配对：`v6 → correctness-v2`，`v5` 环境显式回退时仍返回 `correctness-v1`，保证 `EVAL_JUDGE_SPEC=v5` 的离线回归输入与提示词都可重放。默认 `resolveJudgeSpecVersion()` 回落 `v6`，并允许显式 `v1–v6`。响应新增 `evidenceRoles`（可选，`{ golden: number; cited: number }`）与 `missingCitedSources`，并保持 `referenceKind` 为 `expected_answer`（v6 的 ground truth 没变，变化的是证据），避免 harness 把正确性判官误判成来源判定。

### 4. 证据不可用的错误语义

`JudgeErrorKind` 增加 `'evidence_unavailable'`；这是一个不发起 LLM 调用的确定性 `judge_error`，`faithful=null`、`reason='judge_error'`，带 `judgeSpecVersion`/`judgePromptVersion`/`evidenceRoles`。/api/v1/admin/rag/judge 收到 `expectedDocIds` 且 v6 模式下无任何 golden chunk 时返回该结果；缺失 `expectedAnswer` 仍沿用 `missing_reference` 路径，不归入 `evidence_unavailable`。内部 `EvalAssignmentJudgeService` 已有 JudgeErrorKind 分类映射，直接透传分类；不得把它写到 `unsolved`。

**替代方案**：降级为不看证据直接判。被否决——正是本 change 要消灭的静默口径漂移。

### 5. 内部 evaluator v2、变量映射与 seed 激活

- `judge-prompts.ts` 的 `BUILTIN_EVALUATORS` 保留 `rag-answer-correctness` v1 原样，新增同 key 的 v2：`correctness-v2` 提示词、相同输出 schema 与 judge 模型默认值（temperature 0、jsonMode）。
- 新增内置变量映射 `judge-input-v6`（独立 key，不覆盖 `judge-input-v5`）：`QUESTION ← case.question`、`ANSWER ← result.answer`、`EXPECTED_ANSWER ← case.expectedAnswer`、`REFERENCE_SOURCES ← result.referenceSources`、`CITED_SOURCES ← result.citedSources`。`REFERENCE_SOURCES`/`CITED_SOURCES` 由共享装配器预先渲染成带角色标注的块文本，映射层不再二次解析 DB；必填变量取不到值时沿用 `JudgeMappingError` 并指出变量名。v5 映射与 `buildV5Input` 的逐字节测试保持不动。
- `runAssignmentJudgements()` 增加证据参数：从 `runLiveCase()` 的 `sources` 生成 cited 证据，从用例 `expectedDocIds`（经 `dispatchCaseFields` 保留/传入）取 golden 证据，调用共享装配器得到两段文本，放进 `result.referenceSources / result.citedSources`。没有证据时传空字符串；v2 映射仅对带 `expectedAnswer` 的用例由规则派发，缺必填变量的失败按要求记入该 evaluator 失败统计，不折算为 `unsolved`。
- Seed 调整：先把 `BUILTIN_EVALUATORS` 按 key 分组，逐组幂等创建 evaluator 与所有版本，再写激活指针：
  - 该 evaluator 在本次运行前不存在（空库首次预置）或原本没有激活版本 → 激活该 key 的「默认版本」（答案正确性为 v2，忠实度为 v1）；并发下唯一键回读后的 same-run created 标记仍以「组内任一新版本且原 evaluator 无激活」为准。
  - 已有 evaluator 且已有激活版本 → 不静默改指针，除非修复入口显式 `activate: true`；v1 版本本身不改写。
  - 所有创建仍按 `(key, version)` 唯一键幂等，提示词 hash 不一致只 warn。

**替代方案**：直接给 v1 写新提示词。被否决——违反版本内容不可变，历史运行无法解释。

### 6. 外部 harness 与版本链

- `tools/eval/e2e/metrics-spec.mjs` 的 `METRIC_SPEC_VERSION = 5`；`METRICS.md` 标题同步为 5，§1.1 改写为「v5 只给预期答案；v6 增加分角色证据」，版本历史追加 v6/correctness-v2/metric 5 与旧基线不可比说明；`README.md` 清理仍声称 v3/v5-only 的过时描述。
- `judge.mjs`：正确性判定始终传 `expectedAnswer / expectedDocIds / citedDocIds / citedChunkIds`；`sourceBased` 只按「没有预期答案、走来源判定」判断，`referenceKind === 'expected_answer'` 的 v6 响应仍按正确性口径记账；报告展示 `judge.promptVersion` 与 `evidenceRoles`。
- `run.mjs` 的补判路径补齐 `citedChunkIds`（与主判一致）；run metadata/summary 记录实际 `judgeSpecVersion`、`judgePromptVersion`（不再写死或缺失）。
- `rejudge.mjs` 的 `REJUDGE_VERSION = 'v5'`，补判路径同样传全字段；`E2E_RESUME=1` 复用旧缓存时校验版本组合，旧 v5 结果不得混入 v6 汇总。
- `report.mjs` / `external-sync.mjs`：识别 v6 版本链与 `evidence_unavailable` 分类计数，summary 单列判官错误率。
- 测试：`metrics-spec.test.mjs`、`run.test.mjs`、`version-alignment.test.mjs` 等同步到 5 / v6 / correctness-v2；新增判官请求体与 `referenceKind` 断言。

### 7. 验证与基线

1. **后端单测**：`judge-input-spec.spec.ts` 覆盖 v5 逐字节重放、v6 证据块/角色/去重/预算/截断计数/hash 稳定；`rag-faithfulness.service.spec.ts` 覆盖 golden 优先、cited 缺失不中断、golden 不可用返回 `evidence_unavailable` 且零模型调用、冲突仍按预期答案判负、v5 回退仍用 correctness-v1；`judge-prompts`/`eval-config-seed` 覆盖 v1 不可变、空库激活 v2、已有库 v1 激活不被改写、幂等；`ai-eval-dataset.service.spec.ts` 覆盖 v6 映射与内部证据装配。
2. **Harness 测试**：`node --test tools/eval/e2e/*.test.mjs`，包含版本对齐、v6 请求带全字段、`evidence_unavailable` 不入分母。
3. **离线重判对照**：对 `tools/eval/e2e/reports/20261217-204232` 的原始回答分别以 v5 与 v6 重判，逐条审查翻案（重点 r82、rz24）；统计一致率、`judge_error` 分类、耗时与 token。再跑一小组对抗样本：证据支持的额外事实通过、无证据额外事实失败、缺必需事实失败、与预期答案冲突失败、问题外补充省略通过、golden 缺失显式错误。
4. **新基线**：v6 口径下连续三轮全量 e2e 通过后再登记新基线；旧 v4 基线不可直接对比。跳过项按既定口径单列，不计通过。

## Risks / Trade-offs

- [提示词放宽导致误放行] → 矛盾优先 + 必需事实规则 + 三次多数聚合；用对抗样本与逐条翻案审查守住边界，任何翻绿都需证据句支撑。
- [证据变长导致成本/延迟上升或截断偏差] → golden 优先分配预算、单源与总量沿用现有上限；记录截断/丢弃统计并在重判中比较耗时与 token，超预算时优先耗尽 golden 再给 cited。
- [cited 引用了错误或冲突文档] → 提示词明确预期答案优先，冲突表述仍判负；审核规则中增加「文档与预期答案冲突」用例。
- [内部 seed 误改已有库激活版本] → 以 evaluator 原激活状态为守卫；空库场景与已有库升级各有单测，并发由唯一键 + 回读兜底。
- [旧版本结果混入新基线] → 版本链 v6/correctness-v2/metric 5/rejudge v5 全部显式落盘并在报告/续跑校验中拒绝混算。
- [引用 chunk 已被更新或删除] → 缺失 cited 只计数不中断；golden 缺失才显式失败，避免静默失参照。

## Migration Plan

1. 先发布后端：新增 v6/correctness-v2/evidence_unavailable 与内置 v2（Additive，不改表结构）。已有库 seed 只新增 v2 版本，不切换激活版本；新库首次预置激活 v2。需要立刻启用 v2 的已有环境通过配置修复入口显式激活。
2. 发布 harness 与文档：升级 metric 5 / rejudge v5，跑测试后对旧报告做离线 v5/v6 对照并人工审查翻案。
3. 验证通过后按默认 v6 跑三轮全量，登记新基线并声明与 metric 4 基线不可直接比较。
4. 回滚：代码回退后默认口径恢复 v5；数据库仅多出未使用的 builtin version 行，不影响 v1 运行。若只回滚内部判官，把激活指针切回 v1 即可；golden、expectedAnswer 与数据集指纹全程未变。
