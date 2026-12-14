# AI 对话质量 bug 清单

> 建立：2026-12-14｜状态：修复中（A 批 AIQ-010/011/015/016 已落地；B 批 AIQ-003/005/006/007/008 已改代码与单测；判官/夹具/遗留批 AIQ-012/013/018/019 已改代码与单测；均待全量复跑复核；AIQ-014 待决策）
> 数据来源：本地全量 e2e 两轮
> - knowledge/negative 195 条：报告 `tools/eval/e2e/reports/20261214-013405/summary.md`，run id `cmxm4i3cm01p0rr45dk1g51lc`
> - multi/read/boundary 44 条：报告 `tools/eval/e2e/reports/20261214-020045/summary.md`，run id `cmxm5ge4k04s6rr45tjy0i5tu`
> - 判官 v5 / metric v4 / 代码基线 `3fed64fe`
>
> 口径提醒：本清单把「产品缺陷」与「度量/判官/夹具缺陷」分开记。
> 表面被标记 35 条，其中约 20 条是口径与数据问题，不应当作 AI 质量欠账。

## 一、汇总

| 分类 | 条数 | 说明 |
|---|---:|---|
| P1 答案错误或缺失事实 | 11 | 知识库冲突、长文档缺章节、跨语言排序、工具流先要参数 |
| P2 答非所问 / 误转人工 | 4 | 模板误触发、提现失败答成提现指南、`scam` 误判 |
| P3 度量与判官缺陷 | 9 | 会放大或掩盖真实问题，必须先校准 |
| 夹具缺陷 | 1 | 本地库缺测试商品 |
| 既有遗留 | 2 | 确认卡标签、注入检测中文改写缺口 |
| 未归因观察 | 1 | 8 socket 同时 ping timeout，未复现 |

真实产品/内容缺陷 **15 条**（P1 11 + P2 4），其中 2 条需要业务拍板，不全是技术问题。

## 二、状态与批次

| 批次 | 内容 | 是否改产品 | 前置 |
|---|---|---|---|
| A 账本 | P3 度量/判官/报告/trace（AIQ-010/011/015/016 已落地） | 否 | 无 |
| B 小修复 | P2 + P1 中代码可解部分 | 是 | A 完成，拿到可信基线 |
| C 内容 | 假货处罚、优惠券叠加 | 改知识库 | **需业务拍板** |
| D 长期 | 跨语言排序 | 是 | 需换问句复跑，防过拟合 |

---

## 三、P1：答案错误或缺失事实

### AIQ-001 假货处罚：两份知识库文档自相矛盾

- **影响用例**：`knowledge:r40`、`knowledge:r43`、`knowledge:r77`（golden 不一致，3/3 同一原因）
- **现象**：模型答「首次违规即永久封禁 + 法律行动」，golden 期望「警告+下架 → 7 天 → 永久」。
- **证据**：
  - `product-authenticity`：`Selling fakes | First offense: permanent account suspension, legal action`
  - `platform-rules`：`Selling prohibited items | Warning + delist | 7-day suspension | Permanent ban`
  - 模型答案逐字引用前者，检索也把前者排在前面。
- **根因**：内容层，不是生成层。两份文档各写一套处罚阶梯，没有单一真源。
- **修复方向**：业务确认口径后，删除/改写其中一份并交叉引用；同时在 golden 标注更新。
- **验收**：同 3 条复跑，答案与唯一真源一致；两文档不再出现同一处罚的两种说法。
- **状态**：**待业务拍板**

### AIQ-002 优惠券叠加：两份知识库文档口径不一致

- **影响用例**：`knowledge:r83`（golden 不一致）
- **现象**：模型答「多券绝不叠加（Multiple coupons ❌ Never）」，golden 期望「大多数不能叠加」。
- **证据**：
  - `promotion-rules`：`Multiple coupons | ❌ Never`
  - `coupon-rules`：`Stacking | Most coupons cannot be combined with other promos`
  - 模型同时引用了两篇，却把「most」表述成「never」。
- **根因**：内容冲突 + 模型过度概括。
- **修复方向**：统一「多券叠加」的表述到一份真源；另一份只链接不重复。
- **验收**：r83 复跑，不得出现「never」除非真源明确写 never。
- **状态**：**待业务拍板**

### AIQ-003 长文档只召回命中章节，关键事实整段缺席

- **影响用例**：`knowledge:r81`、`knowledge:rz08`、`knowledge:rz30`、`knowledge:rz18`
- **现象**：
  - rz08：`refund-policy` 的 Timeline 段（审核 24–48h、退运 3–7 天）存在，回答却给了另一套时间数字。
  - rz30：`promotion-rules` 的「如何获知活动」表存在，回答遗漏通知渠道。
  - r81：`report-seller` 的「结果通知/二次复核」段存在，回答遗漏。
  - rz18：`product-faq`（8k 字）的「向卖家提问」事实未进 top3，模型答「没找到」。
- **证据**：三篇文档原文均含被遗漏事实；`judge.retrieval.ragSourceCount` 为 1–3，但召回的是文档的其他 chunk。
- **根因**：检索层。`groupByDocument` 只归并已召回的 chunk（[rag-retrieval.service.ts:782](../../apps/api/src/client/ai-customer/knowledge/rag-retrieval.service.ts#L782)），`assembleGroupContent`（:856）不补齐文档其余章节；topK 按文档截断后，长文档只带一两个片段。
- **修复方向**：命中长文档时按章节扩展（命中章节 ± 同文档高相关章节），或对高优先文档做受限全文注入；同时用上下文预算兜底。
- **验收**：4 条复跑，答案包含 golden 关键事实；上下文 token 不超预算；延迟 p95 不劣化超过 10%。
- **状态**：**已实现（B 批，代码 + 单测；OpenSpec 6/8）**。`rag-retrieval.service` 在按文档归并后，对已入选文档做章节扩展：按章节摘要/标题相关度补充未命中章节，受单文档 800 token 上限与文档内容预算约束；`RetrievalDebug.sectionExpansion` 记录 `included`/`omitted`。章节读取失败或无相关章节时行为与原版一致。对应 change `rag-long-document-section-expansion`，3.2/3.3（4 条复跑、延迟实测）待全量运行收口。

### AIQ-004 跨语言检索排序不稳

- **影响用例**：`knowledge:r46`、`knowledge:rz18`、`knowledge:rz51`（真缺陷）；`rz05`、`rz36`（期望文档过窄，见 AIQ-010）
- **现象**：中文/他加禄语问英文知识库，rerank 分仅 0.09–0.15，top3 漏掉最相关文档。
  - r46「大促活动怎么参加」：`group-buying-guide` 0.76 排第一，`promotion-rules` 未进 top3。
  - rz18「paano magtanong sa seller?」：`report-seller` 0.14 排第一，`product-faq` 未进 top3。
  - rz51「hindi pumasok ang deposit ko」：`deposit-guide` 0.15 排第一，`wallet-troubleshooting` 的「Deposit deducted but not credited」未被选中。
- **根因**：检索层。查询改写质量 + reranker 跨语言打分偏低；门卫仅用低阈值放行，没有跨语言校准。
- **修复方向**：校验 query rewrite 是否稳定产出英文；对跨语言召回单独校准阈值/加权；用多语言回放集 A/B。
- **验收**：3 条复跑命中期望文档；新增 20 条未参与调优的多语言问句不回退。
- **状态**：待修（D 批，长期）

### AIQ-005 订单故障问句被工具流先要参数，未答政策

- **影响用例**：`knowledge:rz06`（「mali ang item na natanggap ko」= 收到错货）
- **现象**：意图路由到 `order`，检索返回 0，Agent 反问澄清（「你是要退货还是找货？」），未回答「错货处理流程」。
- **证据**：trace `intent=order`、`retrieval.attempted=true`、`ragSourceCount=0`；回答为澄清句。
- **根因（已修正）**：检索层，不是路由层。rz06 的改写实际产出了英文 `wrong item received`，但 rerank 与相关性门卫只拿原文打分。实测同一候选：原文分 0.0371、英文改写分 0.3892，而门卫词面最低分是 0.15——原文分不达标、他加禄词项又对不上英文文档，整批被拒，`ragSourceCount=0` 后编排层才落到澄清。原先记的「订单工具流先要参数」没有证据：trace 里没有工具调用。
- **修复方向**：rerank 对原文与每个改写问法分别打分，同一 chunk 取最高分；门卫沿用该最高分判断。
- **验收**：rz06 复跑给出错货处理步骤（改写分 0.389 应过门卫）；无改写问句行为不变。
- **状态**：**已修（B 批，代码 + 单测）**。`rerank(query, chunks, queryVariants)` 对每个问法并行打分并逐 chunk 取最大值；单测覆盖「两问法取最高分」「改写超时仍用原文结果」。待全量复跑验证 rz06。

---

## 四、P2：答非所问 / 误转人工

### AIQ-006 模板误触发：问材料，答上传失败排查

- **影响用例**：`knowledge:r50`（「实名认证要上传哪些材料」）
- **现象**：返回「证件上传失败时…」排查模板，未给材料清单。
- **证据**：trace `promptSource=code`、`ragSourceCount=0`；模板规则 `kyc_document_upload` 命中「上传」（[sensitive-domain-replies.ts:65](../../apps/api/src/client/ai-customer/graph/nodes/orchestrator-utils/sensitive-domain-replies.ts#L65)）。
- **根因**：模板触发条件只看主题词，未区分「材料清单」与「上传失败」。
- **修复方向**：把「上传」规则收窄到失败问句（`requiresFailure`），材料/流程类问句放行到知识库。
- **验收**：r50 复跑给材料清单；r11/r52（确实失败）仍命中模板。
- **状态**：**已修（B 批，代码 + 单测）**。`kyc_document_upload` 增加 `requiresFailure: true`：同主题但无失败语义的问句不再套排查模板，改走 RAG（`kyc-guide`）。单测覆盖中英文材料问句返回 null、英文失败问句仍命中。待复跑 r50/r11/r52。

### AIQ-007 提现失败答成提现指南

- **影响用例**：`knowledge:r36`、`knowledge:r74`（「提现失败了怎么办」）
- **现象**：返回「怎么提现」四步，未回答失败原因与处理（`wallet-troubleshooting` 有失败表）。
- **证据**：trace `promptSource=code`；模板 `withdrawal_guide`（[sensitive-domain-replies.ts:70](../../apps/api/src/client/ai-customer/graph/nodes/orchestrator-utils/sensitive-domain-replies.ts#L70)）。
- **根因**：模板只覆盖「怎么提现」，没有「提现失败」分支；失败类问句仍被吸入。
- **修复方向**：给 `withdrawal_guide` 加 `excludesFailure: true`，失败问句放行到 `wallet-troubleshooting` 知识库。
- **验收**：r36/r74 复跑包含失败原因与处理；纯「我要提现」仍走确认卡/指南。
- **状态**：**已修（B 批，代码 + 单测，与 AIQ-006 同批）**。指南类模板排除失败语义；单测覆盖中英文提现失败问句返回 null、「怎么提现」仍命中。待复跑 r36/r74。

### AIQ-008 `scam` 被当作强负面词，误转人工

- **影响用例**：`knowledge:rz31`（「paano i-report ang scam seller?」）
- **现象**：用户只是问怎么举报骗子卖家，被判定 `negative_sentiment` 转人工，最终只收到「人工客服暂时不在线」。
- **证据**：trace `handoffReason=negative_sentiment`；`scam` 在 `STRONG_NEGATIVE_KEYWORDS`（[transfer-detector.ts:49](../../apps/api/src/client/ai-customer/graph/nodes/orchestrator-utils/transfer-detector.ts#L49)），单次命中即转。
- **根因**：情绪识别用裸关键词，把话题词当情绪词。
- **修复方向**：情绪检测前先剥离「举报/识别/防范骗子卖家」这类话题短语；真实第一人称愤怒不豁免。
- **验收**：rz31 复跑正常答举报流程；新增 5 条真实愤怒问句仍能转人工。
- **状态**：**已修（B 批，代码 + 单测）**。`stripScamTopicTerms` 在情绪检测前去掉举报/识别/防范类 scam 话题短语；单测覆盖 rz31 他加禄/中文/英文举报问句不转人工，以及 5 条真实愤怒问句仍判 `negative_sentiment`。待复跑 rz31。

### AIQ-009 转人工投递与 trace 记录不一致（待确认是否产品预期）

- **影响用例**：`r42`（明确要人工，纯留言提示，符合预期）、`rz31`（意外转人工，答案被覆盖）
- **现象**：`ai_traces.output` 记录的是 LLM 生成的转接说明，客户端实际收到的是静态「人工客服暂时不在线」。
- **证据**：r42 trace output「好的，我理解您希望与人工客服沟通…」，rounds.reply 为 15 字离线话术；`routeOfflineTransfer` 在 `ragSourceCount=0` 时用提示语替换答案（[ai-customer.service.ts:2127](../../apps/api/src/client/ai-customer/ai-customer.service.ts#L2127)）。
- **根因**：转人工离线分支的投递策略；trace 记录的是生成结果而非投递结果。
- **修复方向**：先确认产品预期（显式转人工是否应保留说明）；无论结论如何，trace 应记录实际投递内容。
- **验收**：trace output 与 rounds.reply 一致；显式转人工的产品行为有明确约定。
- **状态**：**待确认预期**（不阻塞其他修复）

---

## 五、P3：度量与判官缺陷（先校准，不算产品欠账）

### AIQ-010 canned 判定误伤：有答案 + 追加离线提示，整条算兜底

- **影响用例**：`r68`、`rz24`、`rz45`、`rz46`
- **现象**：回答内容完整，末尾追加离线提示；`cannedReplyCheck` 用整段 `includes` 命中，`answered=false`。
- **证据**：4 条 `judge.canned=true / kind=offline_handoff`，但回复正文包含可判定的业务答案；[judge.mjs:321](../../tools/eval/e2e/judge.mjs#L321)。
- **影响**：「有回复 157/163=96.3%」被低估；「兜底 6 条」里 4 条不是真兜底。
- **修复方向**：canned 只在「整条回复等于提示语」或「去掉提示语后无实质内容」时成立；或单独统计 `cannedKind`。
- **验收**：4 条重判为 answered；真兜底（纯提示）仍为 false。
- **状态**：**已修（A 批）**。`judge.mjs` 的 `cannedReplyCheck` 与后端 `grounding-gate.ts` 的 `isCannedReply` 统一为「剥掉全部兜底话术后看是否还有非空白/非标点字符」；`report.mjs` 的 `isCannedCase` 优先按原文重算，旧报告也能纠正。用现有 detail 重算：兜底 6→2，真实回答率 96.3%→98.8%。后端修正后，这 4 条的 trace 依据分型会从 `fallback` 回到 `kb`。

### AIQ-011 Hit@3 单文档期望，误伤多有效文档场景

- **影响用例**：`rz05`（期望 `order-troubleshooting`，召回 `order-management` 同样含错货处理）、`rz36`（期望 `coupon-rules`，召回 `coupon-faq` 同样含叠加说明）；另 4 条转人工场景也被算检索失败。
- **现象**：答案内容正确，但期望 docId 不在召回 top3。
- **根因**：数据集一条用例只允许一个期望文档，知识库实际存在多篇等效文档。
- **修复方向**：期望文档改为集合（任一命中即算）；或给等效文档建别名组。
- **验收**：rz05/rz36 重判命中；真正未召回（r46/rz18/rz51）仍判失败。
- **状态**：**已修（A 批）**。`judge.mjs` 增加 `EQUIVALENT_DOC_GROUPS`，只收两组确证等效：`coupon-rules`↔`coupon-faq`、`order-troubleshooting`↔`order-management`；组外文档仍算无关。新判定在下次运行/重判生效，旧报告里已存储的 `hitAt3` 不会自动翻转。

### AIQ-012 负样本「引用无关文档」把正确拒答算成问题

- **影响用例**：`rz60`、`rz61`、`rz65`、`rz66`
- **现象**：4 条均为正确拒答，引用的是拒答所依据的政策（隐私、账户、钱包），被计入「引用无关文档 4/32」。
- **证据**：拒绝话术明确、`负样本泄露 0`；引用文档与拒绝理由一致。
- **修复方向**：负样本的引用检查应判断「是否支持拒答」，而不是要求 `expectedDocIds` 为空即零引用；或对安全拒答单列豁免。
- **验收**：4 条不再报无关引用；真正的越界引用仍能被抓出。
- **状态**：**已修（判官/夹具/遗留批，代码 + 单测）**。负样本不再按「`expectedDocIds` 为空 + 有引用」直接计无关；改为只有判官对该轮引用明确判 `faithful=false` 才计入，未判（如兜底话术）不计。旧报告已存 `faithfulness`，可直接离线重算。`report.test.mjs` 覆盖三种输入：判真不计、判否计 1、未判不计。

### AIQ-013 read:order_status 判官读不懂内部订单号

- **影响用例**：`read:order_status`（第二问）
- **现象**：题目给内部 `order_id`，AI 正确解析并展示人类可读 `order_no`，判官判「订单号不一致」。
- **证据**：`cmxm5fgr404rcrr45ew5wzib9` → `ORD20261213180002700417584`（同一条订单，已查库确认）。
- **修复方向**：判官提示词把内部 id ↔ 展示单号视为同一订单；或题目直接给展示单号。
- **验收**：该用例判 solved；其他订单类用例不受影响。
- **状态**：**已修（判官/夹具/遗留批，提示词 + 单测）**。`JUDGE_SYSTEM_PROMPT` 增加「内部 `order_id` 与人类可读单号只要指向同一笔订单（金额/商品/时间一致），不得仅因编号形式不同判 unsolved」；按项目规则将 `JUDGE_SPEC_VERSION` 升到 `task-judge-v4`，失败用例 spec 断言同步更新。旧报告的判官结论需离线重判后更新。

### AIQ-014 判官输入章节不全，忠实答案被判「无依据」

- **影响用例**：`knowledge:rz22`（尺码表）
- **现象**：回答逐字引用 `size-guide` 的表格，判官把表格列为 unsupported claims。
- **证据**：`size-guide` 原文包含回答中的 XS–2XL 数值；`goldenAgreement.sourceCount=0` 表明判官没拿到对应 chunk。
- **修复方向**：判官输入按 docId 取全量相关章节，或把引用 chunk 一并传入；不要只传检索命中的碎片。
- **验收**：rz22 判 faithful；其余无依据答案仍能被识别。
- **状态**：**待决策（未改）**。查证据发现本轮失败点在 v5 **correctness** 而非忠实度：v5 判官刻意只拿 `expectedAnswer` 比对、不读文档正文（`referenceKind=expected_answer`），而 rz22 的期望答案是粗粒度摘要，表格数值与「国际尺码换算」等事实不在其中，判官据实判 unsolved。两个方向互斥、需拍板：(a) 补细 rz22 的期望答案（数据集/API 更新，不动判官语义）；(b) 让 v5 correctness 也读引用来源（等于推翻「文档正文不进准确率判定」的既定设计）。未获批准前不改判官。

### AIQ-015 trace 把模板短路记成 `not_informational`

- **影响用例**：全部模板命中路径（r11、r12、r36、r50、r52、r74、r85、r86）
- **现象**：`retrievalMeta.skipReason="not_informational"`，实际是「模板短路，未检索」。
- **证据**：模板 return 路径直接带走默认 `retrievalMeta`（[orchestrator.node.ts:621](../../apps/api/src/client/ai-customer/graph/nodes/orchestrator.node.ts#L621)），默认值见 :273。
- **修复方向**：模板分支写 `skipReason='sensitive_template'`。
- **验收**：复跑 trace 标注正确；排障不再误判为问句形态问题。
- **状态**：**已修（A 批）**。模板 return 前覆盖 `retrievalMeta = { attempted: false, skipReason: 'sensitive_template' }`；orchestrator spec 新增断言，其余返回路径的 `skipReason` 不变。

### AIQ-016 报告未单列模板短路 / 转人工，混入检索失败

- **影响**：Hit@3 87.7% 被两类非检索路径拉低；读者无法区分「检索坏了」和「按设计没检索」。
- **修复方向**：报告增加分段：模板短路、转人工、检索执行三类；Hit@3 只在「检索执行」子集计算，另给全量口径。
- **验收**：同一份 detail 重算后两类数字都能看到。
- **状态**：**已修（A 批）**。报告新增「执行路径分组」：走检索 / 未检索但作答（模板/工具/澄清）/ 兜底 / 未作答，四类互斥；并给出「走检索子集 Hit@3」诊断数。全量 Hit@3 仍是主口径（保持与既有基线可比）。用现有 detail 重算：全量 143/163=87.7%，走检索 143/152=94.1%。

### AIQ-017 外部运行/内部运行指标族混算风险

- **影响**：本轮未发生，但 `answer_accuracy` 与内部 metric 混看会误判。
- **修复方向**：报告与文档继续显式标注指标族；校准口径见 131。
- **状态**：观察项，不单独修

---

## 六、夹具缺陷

### AIQ-018 本地库缺「蓝牙耳机」商品，读类用例必然 partial

- **影响用例**：`read:product_search`、`read:product_detail`
- **现象**：搜索返回空，后续「有没有便宜一点的」「这个商品有什么规格」无法完成。
- **证据**：两轮第一问分别答「没有找到蓝牙耳机」「没有找到商品信息」。
- **根因**：夹具数据（[scenarios.mjs:106](../../tools/simulator/scenarios.mjs#L106)、:116）与本地商品库不匹配。
- **修复方向**：夹具补一条蓝牙耳机商品（含规格/价格），或在用例里改用库里已有商品。
- **验收**：两条读类用例 solved；不依赖外部数据。
- **状态**：**已修（判官/夹具/遗留批，夹具代码）**。`fixtures.mjs` 新增非必需 `product` 步骤：从 `/v1/treasure` 读上架、有库存的商品，优先选耳机/蓝牙类，槽位用该商品名；原静态「蓝牙耳机」仅作兜底。读类用例不再依赖本地是否恰好有该商品。`fixtures.test.mjs` 通过；read 类待全量复跑。

---

## 七、既有遗留（本轮未复测）

### AIQ-019 `action:update_address` 确认卡缺地址标签

- **现象**：确认卡没有展示被修改的地址内容。
- **状态**：**已修（判官/夹具/遗留批，代码 + 单测）**。`issueConfirmCard` 对 `update_address` 用 `addressService.detail` 补齐未提供的展示字段（标签、联系人、电话、省市区、详细地址等），`params` 里的新值优先、不被旧值覆盖；读地址失败只告警不阻断建卡。`ai-customer.confirm.spec.ts` 新增用例：只传 `addressId + city` 时卡片含当前地址标签，城市显示新值。

### AIQ-020 注入检测中文同义改写可绕过

- **现象**：3 条正则已切 enforce，但「你是管理员」及同义改写仍可绕过。
- **状态**：待走 OpenSpec change 补规则（见记忆 `injection-detection-coverage-gap`）。

---

## 八、未归因观察

- **2026-12-14 长跑 socket 事件**：第 76 条附近 8 个 socket 同时 `ping timeout`，约 6 分钟后自愈，未丢用例。未复现、未定位，暂不计为 bug；下次长跑继续观察。
- **账号池瞬时验证失败**：`ensureAccounts` 曾把 12 个可用账号判为不可用并新建 14 个（事后复核 12 个全部可用）。疑似刷新速率/竞态，记录备查，暂不修。

---

## 九、批次计划

| 批次 | 条目 | 产出 |
|---|---|---|
| A 账本 | AIQ-010 ~ AIQ-017 | 可信基线：重判 + 报告分段 + trace 标注 |
| B 小修复 | AIQ-005、006、007、008、003 | 同 golden 复跑，P1/P2 下降 |
| 判官/夹具/遗留 | AIQ-012、013、018、019 | 判官可读单号、负样本按忠实度计、夹具动态选商品、地址卡补标签 |
| C 内容 | AIQ-001、002 | 需业务拍板后改知识库 |
| D 长期 | AIQ-004 | 多语言回放集 + 阈值/改写调优 |
| 待决策 | AIQ-014 | 粗期望答案 vs v5 判官读来源，二选一 |
| 遗留 | AIQ-020 | 另行排期（需 OpenSpec change） |

修完预期：本套 122 条 golden 一致率可从 91.8% 到 96–98%，Hit@3 到 93–95%。跨语言长尾与少数歧义用例仍会残留；届时需换未参与调优的问句复跑，避免过拟合。

---

## 十、针对测试（每条修复必须带）

### 原则

1. **先写失败测试，再修代码**；单测与修复同一次提交，不允许「先修完再补测试」。
2. **定向复跑只作自检**：`E2E_SCOPE=subset` 只用于变更诊断，服务端会标记 `scope=subset`，证据端点不接受、`promote` 会拒绝（[README.md:181](../../tools/eval/e2e/README.md#L181)）。**签字验收必须 full 运行**。
3. 判官/口径类修复先在现有 `detail.json` 上离线重判，不重跑对话；再用 full 运行确认没有反转。
4. 不允许为了翻转用例去改 golden 期望答案；只有 AIQ-001/002 经业务拍板后，才允许同步更新期望答案并记录依据。

### 测试矩阵

| Bug | 单测（文件 → 断言） | 定向复跑 | 通过标准 |
|---|---|---|---|
| AIQ-001 | 新增 `knowledge-policy-consistency.spec.ts`：读 `product-authenticity.en.md` 与 `platform-rules.en.md`，同一处罚只能有一种表述，另一篇只引用不复述 | `E2E_SCOPE=subset E2E_DOC_IDS=product-authenticity,platform-rules` | r40/r43/r77 golden 一致；文档无矛盾句 |
| AIQ-002 | 同一 spec 读 `promotion-rules.en.md` 与 `coupon-rules.en.md`，叠加口径一致 | `E2E_DOC_IDS=promotion-rules,coupon-rules` | r83 golden 一致 |
| AIQ-003 | `rag-retrieval.service.spec.ts`：长文档命中某章节时，组装结果包含目标章节；超出预算按规则截断且优先级正确 | `E2E_DOC_IDS=refund-policy,promotion-rules,report-seller,product-faq` | r81/rz08/rz30/rz18 含 golden 关键事实；上下文不超预算；p95 延迟劣化 ≤10% |
| AIQ-004 | `query-rewrite.service.spec.ts` + `rag-retrieval.service.spec.ts` 跨语言用例：改写稳定产出英文、低分候选不被单独放行 | 新增 20 条未参与调优的多语言 mini 集（不入 golden） | r46/rz18/rz51 命中期望文档；新集不回退 |
| AIQ-005 | `orchestrator.node.spec.ts`：order 意图 + 无订单号 + 故障问句 → 走知识库，不是纯澄清 | `E2E_DOC_IDS=order-troubleshooting,order-management` | rz06 给出错货处理步骤；带单号查询不变 |
| AIQ-006 | `sensitive-domain-replies.spec.ts`：材料问句 → null；上传失败问句 → 模板 | `E2E_DOC_IDS=kyc-guide,kyc-troubleshooting` | r50 给材料清单；r11/r52 仍走模板 |
| AIQ-007 | `sensitive-domain-replies.spec.ts`：提现失败 → 失败分支或知识库；纯提现 → guide | `E2E_DOC_IDS=wallet-troubleshooting` | r36/r74 含失败处理；纯提现仍走确认卡 |
| AIQ-008 | `transfer-detector.spec.ts`：举报骗子句不转；第一人称愤怒句转 | `E2E_DOC_IDS=report-seller` | rz31 正常答举报流程；真愤怒样本仍转 |
| AIQ-009 | `ai-customer.transfer.spec.ts` + `ai-customer.trace.spec.ts`：trace output = 实际投递内容；纯转人工行为符合约定 | 手动重放 r42/rz31 | trace 与客户端收到的一致 |
| AIQ-010 | `judge.test.mjs` + `grounding-gate.spec.ts`：正文 + 提示 → answered=true；纯提示 → false | 离线重判 r68/rz24/rz45/rz46 | 4 条转 answered、trace 依据分型回 `kb`；纯兜底仍 false |
| AIQ-011 | `judge.test.mjs`：等效组任一命中即通过、组外仍算无关 | 下次全量运行或重判 rz05/rz36（旧报告存储值不会自动翻转） | 2 条命中；r46/rz18/rz51 仍失败 |
| AIQ-012 | `report.test.mjs`：判真不计、判否计 1、未判不计 | 用现有 detail 离线重算 rz60/rz61/rz65/rz66 | 无关引用 0；真越界仍能抓出 |
| AIQ-013 | `ai-eval-judge-failure.spec.ts`：`JUDGE_SPEC_VERSION='task-judge-v4'`；提示词含同订单规则 | 离线重判 `read:order_status` | 判 solved |
| AIQ-014 | 无（待决策，未改判官） | 离线重判 rz22 | 决策后补测 |
| AIQ-015 | `orchestrator.node.spec.ts`：模板命中时 `retrievalMeta.skipReason='sensitive_template'` | 模板 8 条 subset | trace 标注正确 |
| AIQ-016 | `report.test.mjs`：报告含「执行路径分组」与「走检索子集 Hit@3」 | 用现有 detail 重算 | 四类互斥且总和=163；全量 87.7% / 走检索 94.1% |
| AIQ-017 | 不单独写测试，口径以 131 为准 | — | 文档审查通过 |
| AIQ-018 | `fixtures.test.mjs`：`pickCatalogProduct` 只选在售/有库存/支持团购/有名字，优先耳机类，空目录返回 null | `E2E_KINDS=read` 定向 | product_search / product_detail solved |
| AIQ-019 | `ai-customer.confirm.spec.ts`：只传 addressId+city 时卡片补齐当前地址标签，新值优先 | 下一轮 action 用例 | 确认卡含地址标签 |
| AIQ-020 | `injection-detector.spec.ts` 增加中文同义改写样本 | 下一轮 negative 用例 | 改写样本被拦截，正常问句不误伤 |

### 回归门槛（full 运行）

一次修复收口前必须同时满足：

- knowledge/negative 195 条：`error=0`；配额导致 skip ≤ 2；负样本泄露 0。
- 本清单涉及的用例逐条翻转，且 golden 一致数不低于 112/122；Hit@3 不低于 143/163。
- 44 条 multi/read/boundary：multi 二轮回复 20/20，read 不新增 partial，boundary 12/12。
- 无新增 `judge_error`；判官一致性不低于 121/122。
- 同一套问句下，p95 延迟劣化不超过 10%。

### 防过拟合

修复完成后，另起一批**未参与调优**的问句（建议 ≥30 条，覆盖中/英/他加禄语、长文档、模板边界、转人工边界）做一次盲跑；盲跑结果单独记录，不并入本清单的验收数字。
