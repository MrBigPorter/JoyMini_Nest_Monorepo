# Design

## Context

- `ai-eval-dataset.service.ts` 有两条校准路径：运行级 `getRunCalibration`（读 `runId` + `turn=0` 的运行用例标注）与会话集 `getConversationCalibration`（读 `targetType=conversation`、`turn=1` 的标注，经 `Conversation.evalRunId/evalCaseId` 与 `AiEvalResult` 配对）。两条都只读 `verdict`；运行级还对非 `INTERNAL_METRIC_FAMILY` 直接返回 `insufficientSample`。
- 外部运行由 harness 登记，结果写 `answerVerdict = correct | incorrect | judge_error`，`verdict` 为空；只有外部登记会写 `Conversation.evalRunId/evalCaseId`。
- 标注队列 `queueFromProduction` 固定走 `productionWindow()`（7 天）、首问去重与 `PRODUCTION_SAMPLE_CONVERSATIONS = 30` 上限；标注落 `targetType=conversation`，`turn` 从 1 开始。
- 现有响应类型 `RunCalibration` / `ConversationCalibration` 与 admin-next 的标注页、评测面板、测试都按单一口径消费。
- 无 schema 变更需求：`answerVerdict`、`Conversation.evalRunId/evalCaseId` 均已存在。

## Goals / Non-Goals

**Goals:**
- 用同一套二元通过口径把内部 `verdict` 与外部 `answerVerdict` 归一，运行级与会话级共用。
- 会话集校准按指标族分组，结构上不可能输出跨族混合一致率。
- 标注队列可按 `runId` 取该运行全部关联会话，不受窗口、去重、30 条上限影响。
- 管理端从运行详情一跳进入该运行标注队列，并显示运行/用例标识。

**Non-Goals:**
- 不评判官怎么判、不改 prompt/模型/分数定义。
- 不做任意时间范围筛选、不做历史会话回填、不改 schema、不新增写路径。
- 不为超大会话集设计分页；本 change 只保证不静默截断，分页留待实际出现大运行时再加。

## Decisions

### 1. 校准样本先归一到二元通过，再做一致率

`CalibrationPair` 增加 `humanPass: boolean` 与 `judgePass: boolean`，保留原始 `humanCorrectness` / `judgeVerdict` 仅用于展示。归一规则：

| 来源 | 通过 | 不通过 | 不可用 |
|---|---|---|---|
| 人工 | `solved` | `partial` / `unsolved` / `unsafe` / `abstain` | `null`、预标注 |
| 内部判官 | `verdict = solved` | `verdict = partial` / `unsolved` | `judgeErrorKind` 有值、`verdict` 缺失 |
| 外部判官 | `answerVerdict = correct` | `answerVerdict = incorrect` | `answerVerdict = judge_error` 或缺失 |

`summarizeCalibration` 改为比较 `judgePass !== humanPass`，通过率按 `humanPass` / `judgePass` 计数。样本量门槛仍是 20，`unavailable` 不计入 n。

- **为什么改内部一致率语义**：原实现用三分类字符串全等，`partial` 与 `unsolved` 会被算成不一致；离线 `tools/eval/calibration/agreement.mjs` 的主口径是「solved=通过，其余=失败」。统一为二元后，在线与离线可用同一句话解释。代价是内部历史校准数字会变，需在测试里固定新口径。
- **备选**：内部保留三分类、仅外部走二元。否决——同一汇总函数会出现两套一致率定义，页面与文档都要解释两遍。
- **备选**：把 `unsafe/abstain` 继续排除在 n 之外。否决——已批准的 WHAT 要求「其余=不通过」，且离线主口径同样把它们记为失败；排除会让校准样本量无故变小。

### 2. 运行级校准去掉指标族早退，改为按族归一

`getRunCalibration` 保留 `runId + turn=0 + source=human` 的取数，删除 `family !== INTERNAL_METRIC_FAMILY` 的整体 `insufficientSample` 早退。逐条处理：

- 预标注、`correctness` 为空、缺 `caseId` → `excluded`。
- 无结果、`judgeErrorKind` 有值、归一后判官不可用 → `unavailable`。
- 其余进入 `pairs`，`metricFamily` 写入 `base`。

外部运行的标注仍使用页面的 solved/partial/unsolved 标签；归一后与 `answerVerdict` 比较，不要求字符串同名。

### 3. 会话集校准按指标族分组返回

先按现有逻辑取候选标注与 `Conversation` 关联，再补一次 `AiEvalRun` 查询（`id / mode / summary`）得到每条结果所属 `metricFamily`。逐条归入：

- 非人工/预标注/标签为空 → 顶层 `excluded`。
- 无会话运行关联、运行不存在、结果不存在 → 顶层 `unlinked`（无法确定族，不伪造分组）。
- 有族但判官不可用 → 该族分组的 `unavailable`。
- 可配对 → 该族分组的 `pairs`。

响应从单一摘要改为：

```ts
type ConversationCalibration = {
  scope: 'conversation_set';
  threshold: number;
  groups: Array<{
    metricFamily: string;
    conversations: number;
    status: 'ok' | 'insufficientSample';
    n: number;
    excluded: number;
    unavailable: number;
    humanPassRate: number | null;
    judgePassRate: number | null;
    agreements?: number;
    agreementRate?: number;
    disagreements: CalibrationDisagreement[];
    note: string;
  }>;
  /** 有标注但无法定位运行/结果的条数，不进入任何分组。 */
  unlinked: number;
  /** 非人工、预标注或标签为空的条数。 */
  excluded: number;
  note: string;
};
```

每个分组独立过 20 条门槛；`ok` 分组才带 `agreements` / `agreementRate`。页面按分组渲染多张卡；单族时就是一张卡。

- **为什么改响应形状**：规范要求「按族分组」，顶层再放一个混合 `status` 会被误读。admin 内部接口只有本仓库页面消费，可以直接改。
- **备选**：顶层保留单一摘要，混族时返回 `insufficientSample`。否决——满足「不混合」但丢掉了各族的样本量与分歧，页面仍无法看到外部族的结果。

### 4. 队列增加 `runId` 作用域，走独立取数路径

控制器增加 `@Query('runId')`，服务在 `queue()` 入口分支：

- `runId` 存在 → `queueFromRun(adminId, status, runId)`；生产窗口路径完全不动。
- `queueFromRun` 先 `aiEvalRun.findUnique({ id })`，不存在抛 `NotFoundException`（404）。
- 按 `Conversation.evalRunId = runId` 取全部会话，按 `evalCaseId asc, createdAt asc, id asc` 排序；**不**调用 `productionWindow`、`buildCandidates`、`stratifiedSelect`，也不做首问去重与 30 条上限。
- 四条消息/反馈/轨迹查询与行装配从生产路径抽成私有 `loadRowsForConversations(conversations, adminId)`，两条路径共用；生产路径只保留候选过滤与抽样。
- 运行作用域是显式选择，忽略 `traffic` 过滤；每行仍按 `aiMetadata` / `trafficOf` 输出真实来源。
- 行与元数据新增：`AnnotationRow.runId?`、`AnnotationRow.evalCaseId?`；`AnnotationQueueMeta.source: 'production' | 'run'`、`runId?`。
- 关联会话为 0 → 200 空集，`reason = '该运行没有关联会话'`，不回退窗口采样。
- 已保存标注仍按 `targetType=conversation + conversationId + labeler` 查询，保存路径无需改动。

- **备选**：给生产路径加一个超大窗口并关掉去重。否决——窗口仍会把新建会话排除，去重与上限也没有干净的开关。

### 5. 管理端：运行入口 + 分组校准卡

- `aiOpsApi.getAnnotationQueue` 增加 `runId` 选项；类型补 `runId` / `evalCaseId` / `meta.source`。
- 标注页用 `useSearchParams()` 读 `runId`，传给队列请求；顶部显示「正在标注运行 <runId>」与清除入口；每行显示运行/用例徽标。页面默认导出包一层 `Suspense`，满足 Next 对 `useSearchParams` 的构建要求。
- `eval-panel` 在运行详情（`runId` 且状态 `COMPLETED`）增加「去标注该运行会话」链接到 `/ai-ops/annotations?runId=...`。
- 会话集校准卡改为遍历 `calibration.groups`；为空时显示 `note` 与 `unlinked` / `excluded`。
- 运行级校准卡沿用现有布局；`RESULT_VERDICT_LABELS` 补 `correct` / `incorrect` / `judge_error` 的中文文案。

### 6. 测试口径

- 服务单测：外部运行 ≥20 条 → `ok` 且通过率按 correct/incorrect 计算；`judge_error` 进 `unavailable` 且不改变 n；全部不可用 → `insufficientSample`；内部 `partial` vs `unsolved` 记为一致（新二元口径）；会话集混族 → 两个分组，各自门槛独立。
- 队列单测：`runId` 只返回关联会话、绕过去重/上限/窗口；行带 `runId/evalCaseId`；运行不存在 404；空运行 200 + 原因。
- admin-next：标注页 runId 参数与分组渲染；评测面板入口链接。

## Risks / Trade-offs

- [内部校准数字会变] → 这是有意对齐离线口径；用固定单测锁住 `partial`/`unsolved` 同为「不通过」，并在 note 中保持「只用于评估判官」。
- [会话集响应形状是破坏性变更] → 唯一消费者是本仓库 admin-next 与测试，同一 PR 内更新；API 不做兼容层，避免两套语义。
- [大运行一次返回全部会话] → 本 change 不静默截断；若未来单次运行超过数百条，再以显式 `total` + 分页扩展，不改变 spec。
- [`useSearchParams` 触发 Next 构建报错] → 页面默认导出包 `Suspense`，并在本地 `yarn workspace @lucky/admin-next build` 验证。
- [运行无关联会话被误认为故障] → 200 空集 + 明确 reason；404 只用于运行标识不存在。
- [分组后页面出现多张卡] → 用族标签区分「内部解决度」与「外部答案正确性」，空分组不渲染。

## Migration Plan

- 无数据库迁移、无数据回填、无新增写路径。
- 发布顺序：API 与 admin-next 同批；先部署 API 时旧页面读不到 `groups`，会显示空/异常，因此本地与 staging 必须同批验证。回滚 = 回退代码，标注与运行数据不受影响。
- 验证：`yarn workspace @lucky/api tsc --noEmit --pretty`、`yarn workspace @lucky/api jest ai-eval-dataset annotation-queue`、admin-next 相关测试与 build；本地用手上已有外部运行走一遍「运行详情 → 去标注 → 标注 → 会话集校准」。
