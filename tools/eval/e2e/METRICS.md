# 评测指标规范（METRIC_SPEC_VERSION = 5）

> 本文件是评测口径的唯一文本来源。任何指标含义、分母或排除项的变化，都必须同时提升 `METRIC_SPEC_VERSION`，否则历史结果不得与新结果直接比较。
>
> 代码实现见 `metrics-spec.mjs`；运行记录会把版本号写入 `AiEvalRun.metricSpecVersion`。
> 内部 run 的 `verdict3` 族见 §1.2，版本独立为 `verdict3-1`，不随本文件的 `METRIC_SPEC_VERSION` 变化。
>
> 判官口径由两个版本共同决定：`judgeSpecVersion`（输入规范：给哪些文档、预算、脱敏）与
> `judgePromptVersion`（提示词）。两者任一不同，`kbAccuracy` 不得直接跨轮比较；
> 离线重判报告头会同时打印这两个版本。

## 1. 指标定义

| 指标 | 含义 | 分母 | 排除项 | 数据来源 |
| --- | --- | --- | --- | --- |
| `answeredRate` | 真实回答率 | 全部评测轮次 | 命中固定兜底话术的轮次 | `ai_traces.output` + `isCannedReply()` |
| `kbAccuracy` | 知识问答与每条用例的预期答案（`expectedAnswer`）一致的比例 | `correct + incorrect` | `judge_error`；`missing_reference`（用例没有预期答案）；依据分型不是 `kb` 的用例 | `AiEvalResult.answerVerdict` + `referenceKind` |
| `judgeAgreement` | 判官重复采样的**运行汇总**一致性：全票一致用例 / 有 ≥2 次成功判定的用例（每例值见 §2.1，两层含义不同） | 有 `judgeSuccessfulAttempts >= 2` 的用例 | 只成功 1 次、没有逐次记录的旧数据 | `AiEvalRun.summary.judgeAgreement` + `detail.json` 的 `judgeAttempts` |
| `ungroundedRisk` | 无依据且发布事实断言的条数 | 知识类用例（`knowledge` + `multi`） | 纯澄清追问；兜底话术 | `ai_traces.metadata.grounding` + 门禁的 `factualAssertion` |
| `hitAt3` | 检索前三命中 golden 文档 | 带 golden 文档的用例 | 无 golden 文档的用例 | `ai_spans(type='rag')` |
| `judgeErrorRate` | 判官失败占全部判定的比例 | 实际调用过判官的判定 | 没调过判官的用例；`harness` / `not_applicable`（不是判官失败） | `AiEvalResult.answerVerdict == 'judge_error'` + `judgeErrorKind` |
| `p95Latency` | 单轮时延 95 分位 | 全部评测轮次 | 无 | `ai_traces.latency_ms` |

> **兜底判定**：先剥掉固定兜底话术，剩余只有空白/标点才算兜底；「实质答案 + 转人工通知」算回答。
> 这条是把实现对齐既有定义，未改变 `answeredRate` 的分子/分母含义，故不提升版本号。
>
> **等效 golden 文档**：`hitAt3` 允许组内任一命中——`coupon-rules` ↔ `coupon-faq`、
> `order-troubleshooting` ↔ `order-management`。只收录确证给出同一结论的文档；
> 组外文档仍视为未命中/无关引用。属于数据集注解口径，不改变指标定义。

### 1.1 `kbAccuracy` 的判官输入与参照（v5：证据感知正确性）

`expectedAnswer` 是唯一 ground truth；判官输入在其之上增加分角色证据，避免把文档中真实存在、
但预期答案未逐字列出的补充事实误判成幻觉：

- 输入顺序固定为 `QUESTION / ANSWER / EXPECTED_ANSWER / REFERENCE_SOURCES / CITED_SOURCES`，
  输入规范版本 `judgeSpecVersion = v6`。证据块按角色区分：`REFERENCE_SOURCES` 来自
  `expectedDocIds`（golden 文档整篇解析，每源上限 `JUDGE_MAX_SOURCE_CHARS = 2000`，总预算
  `JUDGE_MAX_TOTAL_SOURCE_CHARS = 8000`，golden 优先占用预算）；`CITED_SOURCES` 来自回答
  实际引用的 `citedChunkIds`（精确 chunk，`doc:` 前缀可回退到文档）与 `citedDocIds`，
  golden 文档下已出现的引用不重复进入 cited。截断/丢弃/缺失按角色分别统计。
- B 使用独立提示词 `correctness-v2`（A/忠实度仍用 `strict-v2`）。规则：
  矛盾优先；缺问题必需的预期事实判负；问题之外的补充信息省略不算错；额外事实有
  golden/cited 证据支持不扣分、无证据支持判负；文档与预期答案冲突时以预期答案为准。
  提示词按输入版本配对（v6→`correctness-v2`，显式 v5→legacy `correctness-v1`）；
  响应回传 `judgePromptVersion`、`referenceKind`、`evidenceRoles` 与 `missingCitedSources`。
- golden 证据不可用：请求了 `expectedDocIds` 但一个 golden chunk 都解析不到时，
  端点不发起模型调用，返回 `faithful: null`、`reason: golden_evidence_unavailable`、
  `errorKind: evidence_unavailable`。它属于判官失败，计入 `judgeErrorRate` 分子，
  **不进准确率分母**；不静默降级为纯预期答案判定。
- cited 证据缺失（`missingCitedSources`）只记录计数，不中断判定。
- 用例没有 `expectedAnswer` 时，端点不发起模型调用，返回 `faithful: null`、
  `reason: missing_reference`、`referenceKind: missing`、`errorKind: not_applicable`。
  这类用例**不进准确率分母**、报告单列计数；既不是判官失败，也不是回答错误。
- A（忠实度）不受本节影响：仍沿用 A 的 v4 口径，只看回答本轮实际引用的 chunk，
  与 `kbAccuracy` 是两个维度。
- 旧口径可显式回切做对照：v4 口径（只用预期答案）设 `EVAL_JUDGE_SPEC=v5`，
  v3 口径（golden 文档 ∪ 回答实际引用文档）设 `EVAL_JUDGE_SPEC=v4`。
  `judgeSpecVersion`、`judgePromptVersion` 或 `metricSpecVersion` 不同的运行
  （含 metric 4 旧基线）不得直接比较 `kbAccuracy`，需要先离线重判。
- 数据集指纹包含每条用例的 `expectedAnswer`：预期答案变化即视为不同数据集，
  不可跨快照直接比较。
- **严格 golden-only 口径只作离线诊断**（`rejudge --with-strict`，写入
  `rejudge.strictAgreement`），报告并列展示，但不得用于基线验收或决定 6.2 收口。

## 1.2 内部运行的 `verdict3` 族（版本 `verdict3-1`）

内部 run（控制台启动、服务端判官，不走 harness）用另一族指标，族名 `verdict3`，
版本 `verdict3-1`，写在 summary 的 `metricFamily` / `metricSpecVersion` 上。
本节只做跨族对照；外部 `answer_accuracy-v3`（指标族名沿用，当前规范版本为 5，
即第 1 节 `METRIC_SPEC_VERSION = 5`）的口径与版本见第 1 节。

| 指标 | 分子 | 分母 | 说明 |
| --- | --- | --- | --- |
| `passRate` | `solved` | `total`（全部用例） | 任务成功率，语义与 [113 §12](../../../docs/AI-joymini/113-AI质量运营-数据模型.md)、[114 §8](../../../docs/AI-joymini/114-AI质量运营-Admin设计.md) 的「回归通过率 = solved / total」一致，**不改** |
| `judged` | —（计数） | — | `solved + partial + unsolved`，真正判过的条数 |
| `validPassRate` | `solved` | `judged` | 判官失败、执行失败不进分母 |
| `processed` | —（计数） | — | `judged + judgeErrors + executionErrors`；小于 `total` 的部分是没处理到的用例 |
| `judgeErrorRate` | `judgeErrors` | `total` | 判官失败单独记账，不计入 `unsolved` |
| `executionErrorRate` | `executionErrors` | `total` | LIVE 调用失败单独记账 |
| `judgeErrorKinds` | —（计数） | — | 按 `judgeErrorKind` 分组（超时、格式、限流等） |
| `failureCategory` | —（枚举） | — | 整单失败归因：`enqueue` \| `budget` \| `unhandled` \| `heartbeat` \| `judge_unavailable` |

内部单次采样：`judgeSampleCount = 1`，结论随运行留存，不做多数聚合；
外部 `answer_accuracy-v3` 的重复采样与 `judgeAgreement`（第 2.1 节）只适用于该外部指标族。

**跨族禁止相减。** `delta` / `newFailures` / `fixed` 只在同一族内计算：
外部 run 的 `accuracy` 与内部 run 的 `passRate` 不是同一个数，同名 key 不得互相顶替。
summary 显式声明了异族基线时，服务端跳过对比（不产出 delta）；没有声明
`metricFamily` 的历史 summary 视为同族（内部 `passRate` 与外部 `accuracy` 的语义从未变过）。

## 2. 答案判定三态

判官对「答案是否正确」的结论存于 `answerVerdict`，与任务成功率 `verdict`（`solved / partial / unsolved`）是两个维度：

- `correct`：回答与用例的预期答案（`expectedAnswer`）一致；预期答案允许的省略不影响判定。
- `incorrect`：回答与预期答案矛盾，或包含预期答案不支持的实质性事实断言。
- `judge_error`：判官未给出有效判定（超时、网络、鉴权、限流、输出格式错误、内容策略拦截、
  正确性判官 golden 证据不可用 `evidence_unavailable`，以及重复判定平票/成功次数不足的
  `judge_disagreement`）。

`judge_error` 不是回答质量信号，**不得进入任何准确率分母**。
`missing_reference` 也不是一种判定：用例没有 `expectedAnswer` 时判官未被调用
（`faithful: null`、`errorKind: not_applicable`），**不计入准确率分母，也不算判官失败**，
报告单列计数（见 §1.1）。

### 2.1 重复采样与聚合

- 每次答案判定默认重复 3 次（`EVAL_JUDGE_REPEATS`，只接受 1/3/5；默认 3）。
- 成功 = 返回可解析的 `faithful` 布尔值；按多数聚合，`score` / `reason` /
  `unsupportedClaims` 取多数阵营的首次结果。
- 平票或成功次数 < 2 → 记 `judge_error`，`reason = judge_disagreement`，
  单列「判官分歧」，不得计为回答错误。
- `judgeAgreement`（**每例**，记录在单条判定结果上）= 多数阵营票数 / 成功次数
  （全票 1.0、2:1 为 0.67）。
- `judgeAgreement`（**运行汇总**，写进 `AiEvalRun.summary` 供基线门槛使用）
  = 全票一致用例 / 有重复证据（成功 ≥2 次）的用例。2:1 与平票都计入分母，
  但都不计为全票。例：1 条全票 + 1 条 2:1 + 1 条平票 → 汇总为 1/3。
  基线门槛只读这一层；每例值只用于定位分歧用例。
- `EVAL_JUDGE_REPEATS=1` 时行为等价单次判定，每例 `judgeAgreement=1` 但标记
  `judgeLowAttempts`，不计入运行汇总的全票一致用例与分母。

## 3. 依据分型

每条回答按运行时记录分为，优先级 `fallback > tool > kb > none`：

- `kb`：本轮有知识库 sources。
- `tool`：本轮执行了工具（工具优先于知识库；即使同时有知识库 sources 也归 `tool`）。
- `none`：既无 sources 也无工具结果。
- `fallback`：命中兜底话术（转人工、离线、配额、无依据降级）。

分型必须来自运行时记录，不得由脚本根据回答文本猜测；记录缺失时标为 `unknown` 并单列。

## 4. 基线登记条件

一次运行只有同时满足以下条件，才可登记为新基线：

1. 状态为 `COMPLETED`；
2. `judgeErrorRate < 0.02`（可用 `EVAL_MAX_JUDGE_ERROR_RATE` 调整）；
3. `codeVersion`、`datasetSnapshot.hash`、`judgeSpecVersion`、`metricSpecVersion` 全部存在；
4. `metricSpecVersion` 与当前一致；
5. 与待比较基线使用同一 `datasetSnapshot.hash`；否则只能做「不可直接比较」的诊断；
6. `summary.judgeAgreement >= 0.95`（可用 `EVAL_MIN_JUDGE_AGREEMENT` 调整）；
   缺失时视为无法验证判官稳定性，同样拒绝登记；
7. `scope = full`（子集运行只做变更诊断，不得登记为基线）；
8. `knowledgeSnapshot.stable = true`，且运行记录指纹非空。

任一条件不满足时，报告必须标注「仅诊断」，且不得更新基线。

### 4.1 发布证据（比基线更严）

`GET /v1/admin/ai-eval/runs/:id/evidence` 在基线条件之外，还要求：

- 运行指纹等于**当前**语料指纹（运行后语料又变过，证据失效）；
- `knowledgeSnapshot.pendingActivation` 为空（没有等待激活/索引的文档）；
- 实际执行结果数等于 `datasetSnapshot.cases` 数（防「大量跳过后的高准确率」）；
- harness 失败率 ≤5%（`EVAL_MAX_HARNESS_FAILURE_RATE` 可调）。

证据不通过时，默认 `advisory` 只告警；切到 `enforce` 后部署阻断。子集运行永远不能
作为发布证据。

登记入口：`POST /admin/ai-eval/runs/:id/promote`（SUPER_ADMIN / ADMIN）。服务端会
逐条校验上述条件并给出可读原因；通过后在事务内清掉旧基线、把本条置为
`isBaseline=true`，全局至多一条。之后同数据集的运行未显式传 `baselineRunId` 时，
自动以它作为对比基线。

## 5. 版本历史

| 版本 | 变更 |
| --- | --- |
| v2 | 首次成文：三态判定、判官错误不计入准确率、脱敏对称后的判官输入、基线资格条件。 |
| v3 | 判官输入扩为 golden ∪ 回答实际引用文档；每题重复 3 次按多数聚合；新增 `judgeAgreement` 与基线稳定性门槛；严格 golden-only 降为离线诊断。v2 与 v3 的 `kbAccuracy` 不可直接比较。 |
| v4 | `kbAccuracy` 参照物改为每条用例的 `expectedAnswer`：判官输入只含问题、回答、预期答案（`judgeSpecVersion = v5`、提示词 `correctness-v1`）；新增 `missing_reference`（不进分母、单列、不算判官失败）；数据集指纹纳入 `expectedAnswer`。v3 与 v4 的 `kbAccuracy` 不可直接比较。 |
| v4（服务端对齐） | 服务端 `CURRENT_METRIC_SPEC_VERSION` 由 3 补齐为 4，与 `metrics-spec.mjs` 同源；本次未改任何指标口径，只修版本漂移。 |
| v5 | 正确性判官改为证据感知：判官输入升级为 `judgeSpecVersion = v6`（`QUESTION / ANSWER / EXPECTED_ANSWER / REFERENCE_SOURCES / CITED_SOURCES`，golden 优先占预算、cited 精确 chunk 补充），提示词 `correctness-v2`；`expectedAnswer` 仍是唯一 ground truth，证据不能推翻预期答案；新增判官失败分类 `evidence_unavailable`（golden 请求但证据不可用，零模型调用）与 `network`；`REJUDGE_VERSION` 升为 `v5`。v4 及更早的 `kbAccuracy` 基线（含 metric 4 生产基线）与新口径**不可直接比较**，需用 `rejudge.mjs` 离线重判后再对照。 |

## 6. 版本一致性检查

改版本号时，`metrics-spec.mjs` 的 `METRIC_SPEC_VERSION`、本文件标题、服务端
`CURRENT_METRIC_SPEC_VERSION` 必须一起改。用下面的命令检查：

```bash
cd tools/eval/e2e && node --test version-alignment.test.mjs
```

失败时，断言消息会同时打印服务端文件（`ai-eval-dataset.service.ts`）与 harness 文件
（`metrics-spec.mjs`）的路径及两端实际版本号；先对齐版本，再补版本历史行，
不得只改一侧。
