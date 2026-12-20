# AI 对话链路 badcase 复盘（面试素材）

> 常驻文档：原地更新，不归档。新 badcase 直接追加「案例 N」。
> 每条必须带：来源 run、证据路径、根因、修复、验收、可讲点；没证据的结论不写。
> 最后更新：2026-12-20

## 这批 badcase 的来路

2026-12-13 的 50 条人工复核基线 run `cmxknagyh004drr3zrfziu716`：44 条 solved，6 条非 solved。按证据拆成五层，分四个 change 修复（全部已归档）：

| 用例 | 现象 | 根因层 | 修复 change（归档目录） | 状态 |
|---|---|---|---|---|
| `…880i` | 客服电话类问题只得到离线留言 | 转人工关键词在检索前短路 | `chat-transfer-intent-gate` | 已修 |
| `…88v5` | 隐私问题被钱包安全话术整条覆盖 | 敏感闸门误判 + 整条替换 | `chat-sensitive-guard` | 已修 |
| `…4lbv` | 人脸识别/KYC 问到无关提示 | 敏感闸门把 KYC 引导判成索要 | `chat-sensitive-domain-templates` | 已修 |
| `…bl44` | 大促问题返回提现确认卡 | 意图误路由 + 完成语守卫无动作时套错误模板 | `chat-claim-and-promo-routing` | 已修（知识内容另开） |
| `…nj92` / `…wl91` | 假货处罚描述自相矛盾 | 知识内容质量 | 不在本批 | 语料另案 |

2026-12-16 追加第二批：AIQ-003 长文档章节扩展、AIQ-004 跨语言检索与兜底回答、AIQ-021 写操作 prompt 冲突，见案例 5–7。

2026-12-20 追加第三批：事实契约容量预算与 core 溢出分批（案例 9）。

## 案例 1：大促问句的「幽灵提现卡」（bl44）

### 症状

用户问「大促活动怎么参加」，回答里出现一张提现确认卡；本轮实际没有任何提现或写动作。

### 证据

- 基线人工复核 run `cmxknagyh004drr3zrfziu716`，case bl44。
- 基线全量 e2e 报告 `tools/eval/e2e/reports/20261213-023625/`：该用例 intent = `lucky-draw`，answered = true（答案引用了不存在的工具数据）。
- 判官结论：`tool_data_not_in_sources`。

### 根因（两层，缺一都不成立）

1. **意图层**：`大促/促销/优惠` 与 `抽奖/转盘` 共享「活动」「怎么参加」措辞，向量 + 关键词融合后 `lucky-draw` 胜出，路由进抽奖 agent。
2. **发布层**：模型在无工具调用时生成「已提交」类完成语；发布前守卫 `guardCompletionClaims` 只判断「有没有完成语」，没看本轮有没有真实动作，就把原文替换成现成的提现确认卡话术（`needsOtp` 场景硬编码），于是用户看到一张不存在的卡。

### 修复

- 完成语守卫三态（`apps/api/src/client/ai-customer/claim-guard.ts` + `ai-customer.service.ts`）：查询本轮 `ai_action_requests`——
  - 无任何动作记录 → 中性「这次操作没有实际执行完成」；
  - 有未过期的 `CONFIRM_CREATED` → 只按该卡真实动作（动作目录的 `needsOtp`）指向确认卡；
  - 有已执行动作 → 保留原文；
  - 查询异常 → fail-open 保留原文 + 告警。
- 促销/抽奖确定性消歧（新增 `graph/utils/intent-disambiguation.ts`，接入 `intent-classifier.ts`），放在融合、去重、阈值之后：
  - 仅命中促销词 → 剔除 `lucky-draw`；仅命中抽奖词 → 剔除 `coupon`；混合或无词不动；
  - 剔空 → 走既有 `llm_fallback`，reason 记 `promo_draw_conflict`；
  - 英文按 `\b` 词边界匹配（`withdraw` 不会命中 `draw`）。

### 验收

- 单测：claim-guard / ai-customer.confirm / intent-disambiguation / intent-classifier / orchestrator 共 5 套 166 用例全绿；`tsc --noEmit` 干净。
- 本地定向对话：「大促活动怎么参加」→ `coupon`、无确认卡；「抽奖活动怎么参加」→ `lucky-draw`、无确认卡。
- 全量 e2e run `cmxlhi32f001nw71y9fi3t408`（报告 `tools/eval/e2e/reports/20261213-145014/`）：该用例 intent 已变 `coupon`、无幽灵卡、动作类用例无新增失败。
- 遗留：答案仍 `answered=false`，因为知识库没有「大促活动参加方式」内容，走的是离线兜底；按内容缺口另开任务，不算代码回归。

### 面试讲法

- **一句话**：一个看起来像「模型胡说」的 badcase，实际是发布前守卫在无动作时套用了错误场景模板；我改成按真实动作状态三态处理，并给意图分类补了确定性消歧。
- **怎么定位**：先从评测 run 的 per-case detail 拿 intent、labels、工具调用，再顺着「完成语被谁替换」找到守卫；本轮 `ai_action_requests` 为空是决定性证据。
- **为什么不是只调例句**：本地 embedding 降级时（相似度 ~0.05）向量不可靠，例句调优不可单测；词表消歧是确定性的、可测试、可审计。
- **为什么混合问句不动**：避免把「大促和抽奖都问」误裁成单意图；剔空交给既有 fallback，保持降级路径唯一。
- **为什么不阻断**：守卫的查询是旁路，失败必须 fail-open，发布链路不能因为状态查询挂掉。

## 案例 2：转人工关键词在检索前短路（880i）

### 症状

问「客服电话是多少」「怎么联系人工客服」，直接落到离线留言，没有先查知识库。

### 根因

转人工判定用宽关键词匹配，「客服电话」这类**咨询渠道**的信息题被当成**要求转人工**的祈使句，在检索之前就短路。

### 修复

`transfer-detector` 区分「请求式」（我要转人工 / 帮我找客服）与「咨询式」（客服电话 / 怎么联系 / 联系方式）：咨询式不进入转人工，先走知识检索；只有请求式才直接转人工。负面情绪类仍保持「先检索再决定」。

### 验收

单测覆盖请求/咨询两类；本地定向确认咨询式有 `retrievalMeta.attempted=true`；全量 e2e 同类用例不再直接落离线兜底。

### 面试讲法

- **一句话**：一个关键词把「信息题」和「动作请求」混为一谈，我按祈使/咨询语义拆开，把检索机会还给信息题。
- **可讲点**：为什么不用模型判定——规则在同一输入上可复现、可审计，且转人工本身已有在线检查兜底；先修高精度规则，不引入新的不确定性。

## 案例 3：敏感闸门整条覆盖与误判（88v5 / 4lbv）

### 症状

- 隐私类问题答得对，但整条被钱包安全话术覆盖（88v5）。
- 人脸识别/KYC 问真实流程，被塞了无关的「安全提醒」（4lbv）。

### 根因

敏感检测把「提及敏感字段」「安全提醒」「索要敏感信息」三种情况混成一个布尔值；命中就整条替换 + 强制转人工，且安全话术按提现场景硬编码。

### 修复

- 检测器改为三态（提及 / 提醒 / 索要），判定从 24 字窗口改成句级，补齐否定词（不会 / 绝不 / 从不 / 并没有）；只有「索要」触发拦截。
- 拦截只处理真正索要的句子，不再整条替换、不再无条件转人工；安全话术通用化。
- KYC / 提现 / 账户安全这类敏感业务域增加确定性模板出口：只给站内路径，不索要敏感字段，不调用模型自由生成；无匹配模板回退原 agent 路径。

### 面试讲法

- **一句话**：把「提到敏感词」当成「索要敏感信息」，是过度拦截；三态 + 句级判定让提醒保留、越界才拦。
- **可讲点**：共享检测器同时被运行时和评测使用，改语义会改变 `sensitive_request` 指标——先声明口径修正、用单测锁行为，再改，避免分数静默漂移。

## 案例 4：本地全量 e2e 的环境坑（不是产品 bug，但影响证据可信度）

- 容器停了 → harness 读不到容器里的 admin secret，数据集退回 JSONL，新账号 OTP 固定码失效（`40100 Invalid code`）。
- `deploy/.env.dev` 与 `apps/api/.env` 的 secret 漂移：用容器 secret 离线签的 token 被宿主机 API 拒（401）。可行路径是用 admin 测试账号走 `/v1/auth/admin/test-login` 拿 token 注入 `E2E_ADMIN_TOKEN`。
- test-login 出来的 admin token 缺 kyc/finance 权限 → 相关 fixture 403 → draw/withdraw 类用例跳过。
- 复用 9 个旧账号 → 单账号每日 AI 配额耗尽 → 12 条 multi/boundary 用例 skip。
- 宿主机 `make dev-api` 与容器后端抢 127.0.0.1:3000；跑之前确认只有一个后端、且是最新代码。

判断口径：先看报告里的 skip 原因（配额 / 权限 / 数据集），别把环境缺口当代码回归。

## 案例 5：长文档只召回片段，答案缺关键事实（AIQ-003 / r81）

### 症状

长文档类问题（`r81` 等）检索命中了文档，但按文档归并截断后只带进一两个 chunk，答案缺少 golden 关键事实。

### 证据

- 冻结基线三轮 `r81` 为 `fail,fail,fail`（score 0.6/0.6/0.5）；`rz08`/`rz30` 三轮通过。
- 最新全量 run `20261216-004820`（`cmxoxqy62009xrr3zfmlat3zz`）：`r81` 三轮 1/1/1，`rz08` 三轮 1/1/1，`rz30` 三轮 0.9/0.9/0.9，均引用期望文档。
- 后端日志出现 `[section-expansion] expanded ...`；报告 `tools/eval/e2e/reports/20261216-004820/summary.md`。

### 根因

`rag-retrieval.service` 的 `groupByDocument` 只归并已召回 chunk，`assembleGroupContent` 不补同一文档的其余章节；topK 按文档截断后，长文档上下文天然残缺。

### 修复

- 按文档归并后，对入选文档的未命中章节用 `tokenize(query)` 对 `title` / `headingPath` / `summary` 做词面打分，相关章节按整节补充。
- 单文档默认 800 token 上限：整节放得下就追加，放不下就整节省略，不做半截拼接。
- `RetrievalDebug.sectionExpansion` 记录 `included` / `omitted`；章节读取失败或无需补充时保持原行为。

### 验收

- 单测覆盖章节扩展与 `RetrievalDebug.sectionExpansion`；`tsc` 干净。
- 上下文预算：`estimatedInputTokens` 最大 3982/5400，`exceeded=false`、`trimmed=0`。
- 延迟：p95 11257ms，对比冻结轮中位 12312ms（-8.6%）、上一轮 full 13049ms（-13.7%），未劣化。
- OpenSpec `rag-long-document-section-expansion` tasks 3.2/3.3 已勾并归档；主 spec `ai-customer/rag-retrieval` 已同步。

### 面试讲法

- **一句话**：不是 reranker 没召回到，而是「按文档截断」把长文档砍成了片段；我在归并后补入了与问句相关的其余章节，并设了单文档预算兜底。
- **口径教训**：3.3 最初要求 turn 段字面 ≤2500，但 `prepareRagContext` 会把未用的 memory/summary 额度滚入 turn；正确口径是整条 RAG 输入不超过有效预算 4600（5400 - safetyMargin 800）。**预算验收要对着总有效预算，不要对着中间分段。**
- **为什么整节省略**：半截章节既占预算又可能语义断裂，宁可漏一节也不制造不完整事实。

## 案例 6：跨语言检索排序与「找不到」兜底回答（AIQ-004 / rz18 等）

### 症状

- 他加禄语 / Taglish 等非中文问句（`r46` / `rz18` / `rz51`）在冻结基线 Hit@3 不稳。
- 全量修复检索后，`rz18` 命中了 `product-faq`，但模型仍回答「couldn't find specific information」，忽略了文档里的 support-contact 兜底指引。

### 证据

- 全量 run `20261216-004820`：`r46` 引用含 `promotion-rules`、`rz18` 引用含 `product-faq`、`rz51` 引用含 `wallet-troubleshooting`，三条 Hit@3 均为 true。
- rz18 复测 `tools/eval/rag/reports/faithfulness-20261216-020944.json`：hit=true、citation=100%，答案以兜底句开头并列出 product name/link、specific question、screenshots 三项。
- 多语言 mini 集 `tools/eval/rag/reports/faithfulness-20261216-021406.json`：20/20 走 RAG、expected source 100%、p50 4819ms / p95 7127ms。
- 遗留：账号池当日 AI 配额耗尽，`product-faq` 子集 e2e judge 复跑 `20261216-021423` 的 8 条全部 skipped，新 judge 分待下次全量。

### 根因（两层，分开修）

1. **检索层**：`query-rewrite` 改写结果会丢原问句对象/意图；reranker 对跨语言的原问句与改写变体缺乏可信度校准，纯拉丁字母非英文问句（他加禄/Taglish）还可能被原问句高分误豁免。
2. **生成层**：RAG prompt 把「文档有兜底指引但无直接步骤」当成「没有答案」，模型倾向输出礼貌拒答。

### 修复

- **改写**：`query-rewrite.service` prompt 升到 v2，要求保留原问句的对象、意图、疑问词、数字、专有名词；缓存键带版本；1.2s 超时，失败退回原问句。
- **重排**：`rag-retrieval.service` 先重排原问句；仅当原问句重排成功、达到 `lexicalAnchorMinScore()` 可信线且不是 `latinNonEnglish` 时只用原问句分数与排序；否则并行重排原问句与各变体，逐 chunk 取最高分再排序；失败/超时回退 RRF。
- **门卫**：相关性门卫用择优后的分数 + 原问句词项锚点，避免变体分数被原问句门卫误杀。
- **兜底回答**：`RAG_PROMPT` 规则 2/13 明确——用户问如何 ask/contact/report/submit、无直接答案但文档含 support-contact fallback 指引时，必须输出 `"If your question isn't answered here, please contact support with: ..."` 并列出全部必填项，不得先说 couldn't find。
- **防误触发**：规则措辞在容器内用孤立 DeepSeek 调用对比多个变体后选定；同时用负样本（如 `do you sell alcohol and cigarettes?`）确认仍会拒答。

### 验收

- 单测：query-rewrite + rag-retrieval 100/100；`rag-prompt.spec.ts` 4/4；`tsc` 干净。
- 新增 20 条 held-out 多语言 mini 集（`tools/eval/rag/multilingual-mini.jsonl`，12 条他加禄/Taglish + 8 条中文，未入 golden），expected source 100%。
- 主 spec 跨语言检索契约已同步并提交（commit `4b8fa2a1`）。

### 面试讲法

- **一句话**：同一个 rz18 失败其实有两层——检索层没把握他加禄问句，生成层又把「有兜底指引」理解成「没答案」；分层定位后分别修，先用全量 Hit@3 证明召回，再用 test-chat 复测证明回答。
- **为什么不让原问句永远优先**：中文问句重排通常可靠，但纯拉丁非英文（他加禄/Taglish）英文 reranker 分可能虚高，必须强制变体参与择优；可信豁免只给真正可信的问句。
- **为什么 prompt 要测变体**：prompt 文案不是「写上就生效」，模型对措辞敏感；用孤立调用做变体 A/B + 负样本，比线上盲改更便宜、更可复现。
- **为什么用独立 mini 集**：修完 3 条基线很容易过拟合；20 条 held-out 问句专门防止「只对这 3 条有效」。

## 案例 7：写操作 prompt 自相矛盾，字段齐全却不出确认卡（AIQ-021 / create_address）

### 症状

`action:create_address` 字段已齐全，模型仍只输出地址预览并追问可选 label/default，不调用 `createAddress`；补答「宿务仓」后意图被路由成 `general`，模型称没有添加地址工具。

### 证据

- run `cmxovslji04jurr3zudsijxjk`：`ai_traces` 前 7 轮 `intent=user`、`promptSource=db`（DB user prompt v5），除第 1 轮 `getUserProfile` 外 `toolCallCount=0`。
- v5 prompt 同时存在两套相反规则：「必填齐全就调工具、系统出确认卡」与「MUST two-phase confirmation：先展示预览、用户确认后才调」；`user-tools.ts` 三个写工具描述也要求两阶段确认。
- 第 7 轮回复 «If not, I'll go ahead and create it as is» 未被 e2e 补答器识别为确认邀请，反而命中 label 规则回了「宿务仓」。

### 根因

同一行为规则存在多个手写来源（域 prompt、hardRules、工具描述），彼此漂移且没有冲突校验；e2e 补答器又用零散正则猜模型话术。

### 修复

- `user-prompt.ts`、`user-tools.ts` 删除两阶段确认条款，统一为「写工具被系统截停成确认卡；必填齐全立即调用；不追问可选字段，不做文字二次确认」。
- `syncFromCode` 生成并激活 DB user prompt v6；`answers.mjs` 增加确认邀请（`go ahead and create…`）与追问（`still need` / `let me know` / `tell me`）识别。
- 补 `action-prompts.spec.ts`、`answers.test.mjs` 断言；后续把写操作策略集中到 `prompt-policy.ts`，并加配置校验与管理端预览，避免规则再复制。

### 验收

- `tsc` 干净；`action-prompts` 6/6；harness 单测 221/221。
- 定向 `action:create_address` 通过（报告 `tools/eval/e2e/reports/20261216-001009/`，6 轮后出「新增地址确认」卡，字段全部通过）。
- 定向 `action:update_address` 通过（报告 `tools/eval/e2e/reports/20261216-001339/`，run `cmxowicgk0071rr3y2p49yc2v`，6 轮后出「修改地址确认」卡）。
- 验证期间临时把 `usage.dailyTokenLimit` 设为 0，结束后恢复 200000。

### 面试讲法

- **一句话**：模型不按 prompt 执行，先去看 prompt 本身——同一件事在库里有两套相反规则；先删冲突口径统一来源，再让工具描述与 prompt 对齐。
- **为什么不是继续加一句「请调用工具」**：冲突没消除时加规则只会让模型在矛盾里二选一；**先找矛盾来源，再谈措辞。**
- **补答器为什么也会错**：评测夹具同样需要状态化（必填/可选/已答），不能靠不断追加正则追模型话术。

## 案例 8：上下文预算均分截断主命中，答案缺关键事实（r07 / rz32）

### 症状

`knowledge:r07`（怎么举报卖家）判 incomplete，缺「商品页旗帜图标/Report 按钮」与「紧急情况应用内 chat 2 小时响应」两条事实；同组 `rz32` 也曾在修复中途退回 incomplete，缺商品举报路径。

### 证据

- 报告 `20261220-130845`（run `cmxvdyjfc0006w78roll49wjv`）：r07 首条分组结果 `report-seller` 被 `distributeChunkBudget` 均分截断，未进入 `deliveredHits`；事实计划只剩隐私/平台章节，筛选两次空选后降级；判官缺失事实正是被截断文档中的两条。
- 修复中间版（报告 `20261220-132944`）：r07 恢复交付，但剩余预算仍均分，`report-seller` 吃掉全部额度，`product-authenticity` 被切碎退出交付，`rz32` 因缺商品举报路径退回 incomplete。
- 最终版 r07 闸门 `repaired`（1 次修补）后 complete；`rz32`、`r91` 均 complete（报告 `20261220-133651`，run `cmxveyoz10006w7f74bc0xnd4`）；同轮唯一 incomplete 为 `r16`（上一轮 complete，同文档同输入下的生成波动）。

### 根因

预算分配把「排名最高的主命中」和普通次级结果同等对待，按短结果优先平均瓜分，导致每个结果都只拿到半截：主命中被截断后不计入交付，事实计划拿不到它的事实；只优先主命中又可能让剩余预算被一个文档独占。截断状态与事实契约交付口径之间没有兜底说明。

### 修复

- `direct-handlers.ts` 的 `distributeChunkBudget`：主命中（首位分组结果）能完整放下时先整条保留；剩余预算用 `allocateCompactRemainder` 按短结果优先完整装入，第一个装不下的最长结果拿剩余额度截断；主命中本身超预算时回退 `allocateSmallFirst` 均分。
- 未改文档 ID/关键词/章节名，不写死 r07；只改通用分配策略。
- `context-budget.direct-paths.spec.ts` 增加 3 条通用测试（主命中保留、剩余预算短结果完整装入、主命中超预算回退均分）；套件 26 通过，`tsc --noEmit` 0，build 通过。

### 验收

- 定向 30 条 knowledge 子集（临时开启 `switches.answerFactContractEnabled`，跑完恢复 false v18）：30/30 完成、0 跳过、0 异常；complete 23/24 = 95.8%（上一轮同为 23/24，但 r07 由 incomplete 翻转为 complete，r16 波动掉一条）；覆盖闸门 28 passed / 2 repaired / 0 degraded；Hit@3 29/30；判官一致性 24/24。
- r07 回答补齐旗帜图标、举报流程、应用内 chat 与 2 小时响应，判官三次判定均 complete。
- 仅定向子集诊断，未登记基线；开关默认关闭，开关开启状态的全量 e2e 尚未运行。

### 面试讲法

- **一句话**：检索排序已经给出了主次，预算分配却把主结果和普通结果一起均分，结果主命中被切掉、事实契约拿不到事实——修的是预算分配策略，不是给 r07 打补丁。
- **为什么不是简单加预算**：加预算只推迟问题；正确做法是让预算分配与排序语义一致——先保主命中，剩余预算让短结果完整装入，无法完整交付的内容明确不计入事实计划。
- **为什么中间版会回归**：只保主命中会把剩余预算全给一个文档；修完一个 case 必须复跑同组子集，看有没有别的 case 被挤掉。
- **怎么区分回归与随机**：同一文档集合、同一筛选输入 token 下 r91 这次失败下次通过，是 LLM 生成/判定波动；预算改动回归则会在交付文档集合或 `deliveredHits` 上留下可对比的变化。

## 案例 9：事实契约容量用硬编码条数，溢出时整份契约被丢弃（r53 / r100 / 15 条漏事实）

### 症状

筛选器选中整个章节后，合法事实经常超过 40 条（41–69 条），旧 `ANSWER_PLAN_FILTER_MAX_SELECTED=40` 触发 `too_many_selected` 并跳过必答计划，回退旧 RAG prompt（无必答契约、无覆盖闸门）；范围最大、最需要契约的问题反而降级最重。

### 证据

- 全量知识诊断 `20261220-204718`（开关默认关闭基线）：15 条原漏事实目标与 7 条回归全部 complete，但 18 次筛选因 `too_many_selected` 跳过计划；r53/r100 因此 incomplete（r100 选中 43/43 条）；覆盖闸门 7 条 `degraded_missing_facts`；时延 p50/p95 为 9731/21548ms。
- 40 是事实条数上限，提交 `10a8e68e` 与 200 候选上限硬编码，文档只写「硬上限」没有标定依据；库内事实长度差异大，条数不能代表真实提示词成本。

### 根因

把「相关性（回答需要哪些事实）」与「生成容量（这些事实放进 prompt 要花多少 token）」混在同一个条数阈值里；必答计划文本注入 system prompt 后没有计入 RAG 上下文预算与报告；超容量时直接丢弃整份事实契约，而不是裁剪补充事实或分批生成。

### 修复

- 相关性与容量分离：筛选器只输出 `core` / `supporting`，删除 40 条硬上限与 `too_many_selected`；容量由现有 RAG 上下文预算推导 `planTokenBudget = max(0, effective - basePrompt - nonTurn - minDocs)`（复用 `safeEstimateText` 与 `CONTEXT_BUDGET_PROFILES.rag`），并把 `planTokenBudget / planTokensUsed / planDroppedSupportingFacts / planOverflowBatches` 写入上下文预算报告。
- 确定性装入：core 全装，supporting 按 token 截断不入计划；core 仍超预算时按章节切批（不拆章节、每批渲染 token ≤ `planTokenBudget`），逐批生成草稿并合并，再对完整 core 计划运行覆盖闸门；只有筛选模型异常、空选择等才降级为无计划。
- 分批时延优化（提交 `43dc6cea`、`46c9ce3b`）：初版串行逐批生成；改为 `mapWithConcurrency` 有界并发 3，按输入下标收集结果保证合并顺序不随完成先后变化，任一失败停止派发新批次并抛出首个错误；不改 prompt、闸门与契约。

### 验收

- 单测：`answer-plan` / `direct-handlers` / `context-manager` / `context-budget` 相关 7 个 suite、127 个用例通过，`tsc --noEmit` 0；新增并发测试先 RED 后 GREEN，覆盖并发上限与「后派发先完成仍按批序合并」。
- 知识诊断（仅诊断，未登记基线，开关均临时开启后恢复 false）：
  - `20261220-212321`（串行分批）：有回复 99.4%、Hit@3 92.2%、complete 111/115 96.5%（绝对 104→111）、覆盖闸门降级 7→0、`too_many_selected=0`；但时延 p50/p95 升至 19433/40573ms。
  - `20261220-214640`（并发 3，提交 `46c9ce3b`）：198 完成 / 0 跳过 / 0 异常；p50/p95 13975/26419ms（-28%/-35%，整轮 9m52s→7m05s）；complete 109/110 99.1%、仅 r76 incomplete；覆盖闸门 125/31/2（r80/r87 降级待分诊）；429/重试/超时均 0；r16、r58 回到 complete，r53、r82 回到 kb complete。
- 开关已复核恢复 `false`（v26）。

### 面试讲法

- **一句话**：容量限制应由真实资源（token / 上下文预算）推导，而不是拍一个事实条数；超限时应「分批生成 + 合并 + 完整契约闸门」，不是把契约整份扔掉。
- **为什么不是换个阈值**：40 改成 50/60 只是推迟崩溃；把容量变成随 prompt、预算、文档动态计算的 `planTokenBudget`，并让计划 token 进入可观测报告，才把隐式假设变成可验证约束。
- **批处理必须同时验收时延**：正确性通过后，串行分批把 p95 拉到两倍；有界并发 + 下标顺序归并是低风险改动（不改 prompt/闸门/契约），实测时延回落约三成且 0 次 429。剩余时延高于单次生成基线，说明下一步应减少批次数或合并调用，而不是盲目加大并发。
- **分母变化先查路由**：两轮里部分用例在 kb / tool 之间切换（如 r53/r82），分母从 115→110 不代表质量下降；同时新增的 r80/r87 闸门降级要按 trace 单独分诊，不能直接归因并发。

## 复盘共识

- 判官失败先看 per-case 的 intent、工具调用与 `actual_answer`，不要先怀疑模型或 prompt。
- 链路里每一处「替换 / 拦截 / 转人工」都要能回答「依据是什么」；没有依据的硬编码场景就是 badcase 温床。
- 环境缺口要写进证据附录，避免把 skip 当 fail；比分前先确认执行者与配额。
- **先分层再修**：同一个失败样例可能同时有检索层、生成层、配置层问题（如 rz18 = 检索排序 + prompt 兜底；AIQ-021 = prompt 冲突 + 补答器）；用全量指标证明检索层，再用单案例复测证明生成层，不要混在一起下结论。
- **规则单一来源**：共享行为规则（如写操作确认卡语义）从代码/工具注册表生成或集中管理，不手抄进多个 prompt；配置保存时做冲突校验，避免「两套相反口径」再次出现。
- **prompt 改动也要做变体与负样本**：新规则要在真实路径复测，并用负样本确认没有过度触发；只看「改了 prompt」不算验收。
- **防过拟合**：修完固定数条基线后，用未参与调优的 held-out 多语言 mini 集验收；子集 e2e 只做诊断，不替代全量。
- **预算与口径写清楚**：验收口径对着总有效预算（如 RAG 4600），不要对着中间分段；统计口径变化先声明再用测试锁住。
- **可复用测试资产**：把定位过程沉淀为确定性单测、mini 集与验证报告；下次遇到同类问题先跑已有资产，少重复排查。
- **预算分配服从排序语义**：共享预算不是平均分钱；先保排名最高的主命中完整交付，剩余预算优先完整装入短结果，装不下的再截断；任何被截断的内容不得进入事实契约/交付口径，避免「计划要求模型回答上下文里没有的事实」。
- **改单例必跑同组回归**：定向子集里既有目标 case，也有容易受策略影响的邻居；每轮修复都对比交付文档集合与 `deliveredHits`，警惕把别人挤掉。
- **先排除随机再谈回归**：LLM 生成/判定存在同输入波动（如 r91/r16）；判断回归要看可观测的状态差异（交付文档、候选事实、闸门状态、token 数），而不是只看单次 verdict。
- **修现象不写特例**：预算分配是通用函数，单测用匿名 chunk 覆盖策略边界，不写死文档 ID、关键词或 case；若某方案需要按题目打补丁，先回头检查根因层的规则是否自相矛盾。
- **容量约束用资源推导，不用拍脑袋条数**：相关性与生成容量分开；计划/模板注入 prompt 的文本也要计入上下文预算并上报；超容量优先分批/裁剪保住契约，不要丢整份契约回退旧链路。
- **批处理改动同时验收时延与可靠性**：除完整率外必须看 p50/p95、整轮耗时、429/重试/超时；并发要有上限、结果按输入下标归位、失败停止派发；剩余时延要能指到多批调用或合并调用本身。
- **并发测试断言顺序用派发序号**：分批次序可能按章节分组而非 fact 下标单调，顺序断言应对齐派发顺序；用「后派发先完成」的延迟才能证明乱序完成下仍按批序合并。
- **诊断脚本收尾动作要容错**：临时开关的恢复不要只放在可能报错的 shell 收尾里（zsh 中 `status` 是只读变量，`status=$?` 会直接中止脚本）；恢复失败要立即手动复核开关值与版本。
