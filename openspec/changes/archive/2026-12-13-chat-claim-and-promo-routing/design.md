# Design

## Context

- 完成语守卫位于 `ai-customer.service.ts` 的 `finalizeAfterStream` → `guardCompletionClaims`（约 1371–1378 行）。它用 `detectCompletionClaim` 识别「已提交/已领取」类文本，再查询本轮 `ai_action_requests` 是否有 `EXECUTED`；没有就把整条文本替换为 `CLAIM_NOT_EXECUTED_REPLY`。查询异常时 fail-open 返回原文。
- `ai_action_requests.status` 的实际取值：`CONFIRM_CREATED`（待确认卡片）、`CONFIRMED`（已确认、待验码/执行）、`EXECUTED`、`EXPIRED`、`CANCELLED`、`TRANSFERRED`。卡片是否还需短信验证码由 `ACTION_CATALOG` 的 `needsOtp` 声明，`getCatalogEntryByAction(action)` 可按动作标识取到。
- 基线 `…bl44` 的会话没有任何 `ai_action_requests` 记录，说明当时不存在待确认或已执行动作；用户看到的确认卡文案来自常量替换，而非卡片本身。
- 意图链路：`IntentClassifier.classify` 先做 pgvector 向量召回与 Meilisearch BM25 召回（中文先翻译成英文），按固定权重融合、按域去重、过一次执行门槛，最后交给 `IntentRouter`；`method === 'llm_fallback'` 时由 router 用 LLM 重新分类。
- 基线没有保存 labels / top3 分数。今日本地重放时 embedding 服务不可用，链路走 `llm_fallback`，对「大促活动怎么参加」分类为 `coupon`——说明模型回落路径本身能分对，误路由发生在向量/BM25 融合路径。
- 意图例句的既有写入链路是 `PUT /admin/intent-examples/:domain`（`append` / `replace`），每次写入生成版本快照，支持按版本回滚与重建向量。

## Goals / Non-Goals

**Goals**

- 完成语替换的文案由本轮真实动作状态与动作目录派生，不再出现不存在的卡片、验证码或业务场景。
- 促销/抽奖两类问句在分类器内有确定性的消歧规则；规则不引入新的分数阈值或第二个分数来源。
- 无卡片、无冲突时行为与改动前一致。

**Non-Goals**

- 不做写工具显式意图门禁（本轮证据不支持）。
- 不拆分完成语所在整条回复，不改变完成语检测规则本身。
- 不调整任何既有分数阈值、融合权重或 close-contenders 边际。
- 不在本 change 内改写既有环境的意图例句数据；例句更新只走既有版本化链路，可作为后续数据侧优化。

## Decisions

### D1 三态动作查询：一次查询、按优先级选择文案

`guardCompletionClaims` 改为一次 `findMany`：

```text
where: {
  conversationId,
  OR: [
    { status: 'EXECUTED', updatedAt: { gte: startedAt } },
    { status: 'CONFIRM_CREATED', expiresAt: { gt: now } },
  ],
}
orderBy: { createdAt: 'desc' }
select: { status, action }
```

- 命中 `EXECUTED` → 保留原文（既有语义）。
- 否则取最近一条未过期的 `CONFIRM_CREATED` → 指向确认卡。
- 两者都没有 → 中性未执行文案。
- 查询抛错 → 保留原文并记录 warn（既有 fail-open 不变）。

选择单次查询而不是两次查询：一个往返、同一时点快照，且 `OR` 条件足够表达两种状态。

### D2 文案由动作目录派生，不再写死提现

替换文案拆成三份，只有「有待确认卡」这一支读取该卡的真实动作：

- 待确认 + `needsOtp === true`：沿用现有句式，保留「还需要短信验证码」。
- 待确认 + `needsOtp === false`：只说「请按上方的确认卡片完成确认」，不提验证码。
- 无动作：`这次操作没有实际执行完成。请重新发起操作。`，不含确认卡、验证码、提现或领券等场景词。

动作标识从查询结果的 `action` 字段来，`needsOtp` 从动作目录取；MUST NOT 在守卫里再写一份「哪些动作要验证码」的清单。

### D3 促销/抽奖消歧放在分类器，优先确定性裁剪、冲突时回落 LLM

新增纯函数模块（如 `intent-disambiguation.ts`）与两组词表：

- 促销信号：大促、促销、优惠、满减、折扣、领券、优惠券、活动规则、活动详情、promotion、promo、coupon、discount、sale、offer。
- 抽奖信号：抽奖、转盘、开奖、中奖、奖品、奖池、幸运、lucky draw、prize、winner、lottery、raffle。
- 英文词按 `\b` 词边界匹配，避免 `withdraw` 中的 `draw` 误命中。

在 `classify()` 的标签集产生之后、选择主意图之前：

1. 仅促销信号：从标签集中移除 `lucky-draw`，并记录移除原因与命中词。
2. 仅抽奖信号：移除 `coupon`。
3. 两类信号都有或都没有：不干预，保留既有分数排序。
4. 裁剪后标签集为空：按既有 `below_accept_threshold` 路径回落 `llm_fallback`，但日志原因记为 `promo_draw_conflict`，便于区分。

为什么这样做：

- 只裁剪「语义上不可能的另一种意图」，不注入标签、不编造分数，仍由融合后的真实分数决定候选集。
- 候选仍存在时完全确定性；候选不存在时用既有的 LLM 回落，而不是硬塞一个 0.7 分。
- 基线重放已观察到 LLM 回落能把该问句分到 `coupon`，因此这条兜底路径有实证支撑。

考虑过的替代方案：

- **只更新意图例句**：现有环境需在线重嵌入，且无法在本地 embedding 不可用时验证；同时例句相似度不能保证两类问句一定分开。保留为后续数据侧优化，不作为本 change 的唯一修复。
- **在 orchestrator 层做 tie-break**：orchestrator 会按分数重新排序，仅调整主意图不能阻止近距离竞争者被执行；且不解决「错误标签单独达标」的情况。放在分类器可以同时收敛 `intent` 与 `labels`。
- **注入候选标签并给固定分**：等于第二个分数来源，违反「门禁阈值只有一个事实来源」的既有约束。

### D4 不做数据迁移

- 完成语守卫只读 `ai_action_requests`，无表结构变化。
- 分类消歧是代码规则，不写配置、不新增环境变量。
- 若后续决定补充例句，按既有 `PUT /admin/intent-examples/:domain`（append/replace + expectedVersion）执行，版本快照与回滚链路不变；本 change 不包含该数据写入。

## Risks / Trade-offs

- [词表误伤] 用户用「活动」泛指抽奖但没有任何抽奖词 → 裁剪把 lucky-draw 去掉，可能走到 coupon 或 LLM。→ 词表只收强区分词；「活动」「怎么参加」这类共享词不入表；混合信号不干预。
- [LLM 回落增加一次调用] 裁剪后标签集为空时会触发既有的 LLM 分类。→ 仅发生在词表明确、候选为空的冲突场景；相比答错域，多一次调用的代价可接受。
- [多张待确认卡] 最近一条 `CONFIRM_CREATED` 被引用，可能不是模型所指的那张。→ 文案只说「确认卡片」不描述具体内容；`needsOtp` 取该卡真实值，避免虚构验证码。
- [`CONFIRM_CREATED` 但卡片已不被客户端恢复] 文案仍指向卡片。→ 过滤 `expiresAt > now`；过期卡不会出现在文案里。
- [完成语误判] 文本含「已完成的订单」等非动作完成语时仍可能被替换。→ 既有检测规则不变，本 change 只保证替换文案不再虚构卡片与场景。

## Migration Plan

1. 合入代码后无需迁移或配置写入；完成语守卫与分类消歧立即生效。
2. 回滚：`git revert` 对应提交即可；不涉及不可逆的数据状态。
3. 若后续单独执行例句更新，使用既有版本化接口，回滚走 `POST /admin/intent-examples/:domain/versions/:version/rollback`。

## Open Questions

无。
