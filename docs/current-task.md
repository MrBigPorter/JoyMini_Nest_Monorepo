# Current Task — 两周补齐计划（生产化 + 岗位就绪）

> 更新: 2026-12-19（当前分支 `feat/evidence-aware-correctness-judge` 相对 `main` 有 32 个本地提交，已归档 `kb-authority-eval-contract`、`answer-scope-fact-contract`、`injection-detection-normalization` 及 12-18 政策治理系列，待推送合并；`main` 仍为 `d1411837`；质量待办页口径与评测 trace 缺口已在本分支修复并提交 `8d49cf15`，本地定向 e2e 3 项已验证；实时变异检查、确认卡观察 1 与 read/action 定向 3 轮观察已 PASS、本地 `human_support` 已确认 0 行；浏览器级页面冒烟 5 页完成，并修复首页反馈汇总日期窗 500（`7ec3ec6c`）；已删除本地变异 run 并修复知识质量有效性期望文档 key/ID 匹配，基线 run 检索命中与引用正确 3/3（100%）；本地验证遗留见下方「未完成」）
> 依据: [#85 生产化差距审计](./AI-joymini/85-生产化差距审计与企业上线清单.md)、[#86 岗位匹配度与路线图](./AI-joymini/86-岗位匹配度评估与两周补齐路线图.md)
> 规则治理入口: [#137 电商规则真源与知识库分层总纲](./AI-joymini/137-电商规则真源与知识库分层总纲.md)（P0–P5 已完成，政策矩阵、change 索引、治理固化与残余风险）
> 当前得分: **≈79 / 100**（2026-11-20 按 #86 §10 逐维重评）

---

## 核心原则

**先建度量，再改代码。**
每个修复都要能说出一句话：「这条改动把 X 指标从 A 提到 B」。没有数字的改动，在面试里等于没做。

---

## 当前进度（2026-12-19）：分支累计 32 个本地提交，多个 change 已本地归档，待推送合并；PR #84/#86/#90/#92/#93 已合并

> 状态源：`openspec list` + `openspec/changes/archive/`。本节只记「现在还剩什么、卡在哪」。
> 当前 `main` = `d1411837`，`main` 工作区干净，无 open PR。当前开发分支 `feat/evidence-aware-correctness-judge`（相对 `main` 有 32 个本地提交，未推送）在 `kb-authority-eval-contract` 之后又完成并本地归档：`evidence-aware-correctness-judge`、`answer-scope-fact-contract`（判官输入 v8 / `correctness-v4` / `answer_accuracy-v5`，默认关闭，回滚演练见归档 `acceptance.md`）、`injection-detection-normalization`（中文同义改写规则扩展），以及 12-18 政策真源系列（`promotion-pricing-policy`、`kb-policy-consistency`、`kb-policy-governance`、`orders-checkout-preview`、`order-after-sales-policy`、`wallet-policy-grounding`、`lucky-vip-policy-grounding`）；另有 N-19（`e4a03cb1`）、Semaphore 短信（`5ea3eaad`）、非余额支付退款缺口（`c5ce515b`/`1032deb5`）、事实抽取失败/覆盖别名/取消订单口径（`59b7ad2d`）等修复。MVP-3/4/5 所在的 `feat/ai-ops-operations-loop` 提交 `594ccac9`/`3acb54ab` 已随 PR #90（`b40310fd`）合入 `main`；PR #84（`e11a10cc`）已合并。最近一次成功的 Deploy Backend 为 PR #93（`96be76f1`，2026-12-13）；推送 `d1411837` 触发的 run `49868359290` 核对时为 in_progress。

### 当前分支已完成（2026-12-19，本地已归档，待推送合并）

| change | 提交 | 结果 |
|---|---|---|
| `kb-authority-eval-contract`（KB 唯一权威评测契约，分支 `feat/evidence-aware-correctness-judge`） | `5bbf5fb8` / `7fa614fe` / `7bbc4a1d` | tasks.md 14/14。判官输入 v7 + `correctness-v3`：KB 为唯一权威、`expectedAnswer` 降级为目标事实参考，四分类 `complete / incomplete / incorrect / reference_gap`；指标规范 6 / `answer_accuracy-v4`（`answerCompleteness`、`groundedCorrectRate`、`kbGapCount`/`referenceGapRate`，排除 `reference_gap`/`missing_reference`/`judge_error`）；新增 golden 溯源审计脚本（163 条：kb_grounded 156 / kb_gap 7 / audit_error 0）；离线重判 128 条：`r82`/`rz54 → incomplete`、`rz06 → reference_gap`，新口径 `groundedCorrectRate` 92.9%、`answerCompleteness` 95.4%。2026-12-18 补齐 doc 136 §4 的 7 个归一化残余点：后端 `correctness-verdict.ts` + harness `judge-normalization.mjs` 统一 verdict 归一与未知值留痕、列表字段统一 trim/去空/去重/截断 10、promptKind 单一映射源、`answerAccuracy` 修正废弃、前端标签/类型/低分/校准补齐、seed 漂移改为 `SeedReport.driftedVersions` 且不覆盖旧版本。验证：API 受影响 jest 1399、harness node 253、admin-next vitest 821、双端 `tsc --noEmit`、`openspec validate --strict` 全绿。文档 [#136](./AI-joymini/136-评测归一化经验总结.md)。已本地归档（`openspec/changes/archive/2026-12-18-kb-authority-eval-contract/`）。**待办**：推送分支开 PR 合并；新口径正式基线待下次全量 run 登记 |

### 已完成（已归档，可签字）

| change | 归档 | 结果 |
|---|---|---|
| `ai-ops-result-integrity`（MVP-1 观测可信，分支 `feat/annotation-production-queue`） | 2026-12-05 | 16/16。窗口重跑保留集对账、告警方向修正与撤销、旧 EXTERNAL 判官状态、工作表 traffic 过滤、维度中文标签全部落地。dev 库实测（先备份）：11-29 事件 3→0，11-26/11-29 告警各 2→0，全库 `value<=baseline` 告警 6→0（仅剩 1 条真实上升），11-24/11-25 验收污染事件 345→5、445→47，5 次重跑 `createdBy` 均为管理员。检查：api tsc 0、admin-next check-types 0、48 定向单测、502 admin-next 测试、11 条 batch5 e2e、`openspec validate --strict` 通过；delta 已同步主 spec（problem-analysis +2 Requirement、quality-console +1 scenario），验收记录见归档目录内 `acceptance.md`。代码已提交 `2320736b` 并推送至 PR #86 |
| `ai-runtime-fallback`（MVP-3 运行时兜底，分支 `feat/ai-ops-operations-loop`） | 2026-12-05 | 15/15。checkpointer 持久化失败 fail-loud + 健康检查可见降级、跨 provider 降级上下文、注入检测默认开、agent 迭代上限如实标注、grounding shadow 演练。提交 `594ccac9` 已随 PR #90（`b40310fd`）合入 `main` |
| `ai-ops-operations-loop`（MVP-4 运营闭环，分支 `feat/ai-ops-operations-loop`） | 2026-12-05 | 30/30。快照 acceptance 隔离（sim 按主 spec 计入）、运营审计视图、Prompt 热更生命周期（回滚=低于 active 的最大版本）、发布开关读应用侧 `ai.eval.release_gate_mode`（`deploy-backend.yml` 已改）。提交 `594ccac9`/`3acb54ab` 已随 PR #90（`b40310fd`）合入 `main` |
| `ai-verification-net`（MVP-5 验证网，分支 `feat/ai-ops-operations-loop`） | 2026-12-05 | 15/15。admin controller 单测（ai-analysis 11 / ai-prompt 13 / operation-log 7）、api-contract e2e 14、多实例 checkpointer e2e 2、评测 processor/executeRun 失败可见、SSE 断连取消 3。测试暴露并修复 listener done 标记锁内外竞态。提交 `594ccac9`/`3acb54ab` 已随 PR #90（`b40310fd`）合入 `main` |
| `rag-section-index-foundation`（章节级入库，分支 `feat/ai-ops-operability`） | 2026-12-10 | 27/27。新增 `document_sections` 两级索引与 chunk section/heading/charOffset 字段；6 处写入统一到 `DocumentPersistenceService`；重建改 build-first（CAS 版本 +1，旧版本激活前继续服务）；purge 成对清理 section 与 chunk；Meili 补 section 字段；管理端 sections manifest。本地全量重建 30 篇：173 active chunk 全部带 section、纯标题 chunk 0、section 173；回滚/保留期 purge/重建期间检索均已实测；api tsc 0、21 suites / 269 tests 通过。文档 [#127](./AI-joymini/127-知识库章节级入库-SDD.md)；本地提交 `7d81cce0`（实现+归档+文档），随后 `9780b969` 修复整篇兜底层；均已随 PR #93（`96be76f1`）合入 `main`。后续 Change 2 见 #128、Change 3 见 #129；Change 4（入库健壮性）已随 `c7488fc7` 实现并归档（`openspec/changes/archive/2026-12-11-rag-ingest-robustness/`，tasks 5/5 全部勾选），已随 PR #93 合入 `main` |
| `rag-retrieval-specific-path`（检索 specific 路径，分支 `feat/ai-ops-operability`） | 2026-12-11 | 20/20。召回收敛为向量 + 全文两层（ILIKE 两层默认停用、保留回滚开关）；非英文查询服务端归一化（`ano ang rules ng platform` → `rules platform`），全文命中 0 → 40；每层 30–40 候选、去重后整池重排（输入含 headingPath、1800ms 超时回退 RRF）；重排后按文档分组、章节还原、同文档只占一个结果位；预算按内容分配、表格整表保留/省略。本地 129 题 RAG golden 回放：Hit@1 78.9% → 92.7%、Hit@3 97.2% → 100%、MRR 0.878 → 0.956，负样本误召回 1/20 不变；api tsc 0、全量 Jest 244 suites / 3041 tests 通过。文档 [#128](./AI-joymini/128-检索specific路径与文档归并-SDD.md)；已随 PR #93（`96be76f1`）合入 `main`。Change 3 见 #129；Change 4（入库健壮性）已随 `c7488fc7` 实现并归档（`openspec/changes/archive/2026-12-11-rag-ingest-robustness/`），已随 PR #93 合入 `main` |
| `rag-broad-question-mode`（泛问题文档模式，分支 `feat/ai-ops-operability`） | 2026-12-11 | 19/19。检索前路由 specific / broad（具体标记优先、泛问法 + 标题/heading 锚点或多 section 集中度、默认 specific、可一键关闭）；入库生成 section 摘要 + summary_embedding（`summaryHash` 复用、失败回退 extractive）；Meili 新增 `document_sections` 索引并与 chunk 索引随版本成对激活/回滚/清理；broad 按 H2 aspect 选组、每篇 2200 token 整节装配、每文档一条结果、显式 included/omitted，prompt 禁止推断未包含章节；broad 全链路可降级到 specific/RRF。本地 129 题回放 Hit@1 92.7%、Hit@3 99.1%、负样本 1/20 不高于基线；knowledge e2e 7 例 0 异常、负样本泄漏 0；归档 `2026-12-11-rag-broad-question-mode`，delta 已同步主 spec。文档 [#129](./AI-joymini/129-泛问题文档模式-SDD.md)；已随 PR #93（`96be76f1`）合入 `main`。Change 4（入库健壮性）已随同一提交 `c7488fc7` 实现并归档（`openspec/changes/archive/2026-12-11-rag-ingest-robustness/`，tasks 5/5 全部勾选），已随 PR #93 合入 `main` |
| `ai-truth-layer` | 2026-11-28 | 15/15。4.2 run `46058571608` 绿、prod 两篇 guide 写回（v1→v2 / v2→v3）；5.1 费率 0.0080→0.0050 变红、改回变绿；PR #78 合并 `acd306c9`，main 六条 workflow 全绿，生产 health `commitSha=acd306c9…` |
| `kb-regression-gate` | 2026-11-30 | 32/32。7.1 用生产全量 run `46038789689` 收口（记录 `cmwz8m7px03ddpd1qhor6t8rn`，scope=full、指纹/快照/stable 齐全）；7.3 enforce/advisory 双演练完成；spec 已同步 |
| `fix-ai-coupon-claim-correctness` | 2026-11-30 | 35/35。App 空列表验收：有券 3 张正常展开 → 券过期后券区整块消失、无红屏，nginx 日志 `claimable` 200 且响应 559B→85B（`data:[]`）→ 还原后重现；spec 新建 `ai-customer/coupon-claim`、`coupon/claimable-coupons` |
| `ai-action-card-contract` | 2026-11-30 | 34/34。8.4 按用户批准的正交覆盖执行（成功列真机点击，过期/重放/越权由代表性动作承载；OTP 错误/过期/未携带全覆盖），结果见 `handoff/action-card-regression.md`；spec 新建 `ai-customer/action-confirmation`（10 条 Requirement）。发现 1 个地址更新缺陷 + 3 项客户端/生命周期观察，转入「确认卡回归遗留」 |
| `admin-ai-governance-console` | 2026-12-01 | 19/20（2.6「配额在线修改」在 tasks.md 明确为非目标）；12 条 Requirement 同步到 `admin-ai/flow-governance`、`admin-ai/memory-admin`、`admin-ai/usage`；实现 PR #73 |
| `ai-action-confirmed-terminal-state` | 2026-12-01 | 13/13；代码 PR #80，归档 PR #81；主 spec 新增 3 条 Requirement（已确认动作在截止时间后落终态、重发验证码同步续期、读取侧与截止时间一致） |
| `ai-confirm-card-recovery` | 2026-12-01 | 17/17；代码 PR #82，归档同日；主 spec 新增「确认卡片必须可从服务端恢复」，并修改「确认操作必须防重复提交」补多令牌并存场景；客户端补拉随 Flutter PR #41 合入 `3e82b8d6`（从 #39/#40 抽取，仅 chat 文件） |
| `ai-ops-trends` | 2026-12-04 | 20/20；代码 PR #83（`feat/ai-ops-trends`）已于 2026-12-03 合并；新增 `AiOpsMetricDaily` 每日 UTC 快照 + `/admin/ai-ops/trends` + `/admin/ai-eval/reports/trend`；`/ai-ops/reports` 重构为「评测 / 运营」双 tab；修复报告服务日目录读取、`generatedAt` 排序、旧格式门禁误判；主 spec 新建 `admin-ai/ops-trends`（6 条 Requirement） |
| —（Flutter 客户端，非 change） | 2026-12-01 | 确认卡回归 ③④ 客户端闭环：终态错误置 `expired` + 拉取式恢复/去重，抽取为 PR #41 合入 `3e82b8d6`；`dart analyze` 0 error、`flutter test` 145/145；原 PR #39 / #40 已关闭 |
| —（缺陷修复，非 change） | 2026-12-01 | D1 地址默认标记清零：修复 + 3 条单测，PR #79 合并（CI check/e2e/eval-contract 全绿），Deploy Backend `46461242362` 成功，生产 health `commitSha=1d2a22a1`、`ok:true` |
| `eval-console-ops` / `quality-console-trust` / `eval-run-integrity` / `ai-quality-loop-contract` | 2026-11-25/26 | 全部归档 |
| —（生产配置，非 change） | 2026-11-30 | 生产 `AI_EVAL_ENABLED=true` 已开（源站 `129.121.97.120`，Cloudflare 橙云直连）；备份 `deploy/.env.prod.bak-20261129175646`，重建 backend 后 `features.evalEnabled=true`、`runs/cmwz8m7…/evidence` 从 403 → **200**（响应体 `ok:false` 仅因该 run 语料指纹过期，属预期）。注意：`docker compose up backend` 连带重建了 db/redis（volume 保留、Redis 临时状态清空） |

### 未完成（2026-12-19 核对）

| 项 | 状态 | 卡点 / 下一步 |
|---|---|---|
| 本地 dev 库 `human_support` 残留 | 已核对（2026-12-19）：无需清理 | 清理命令已随 PR #84 合入；2026-12-19 重新执行 `cleanup-human-support.ts` dry-run 与 `--apply`：`intent_examples` / `intent_example_configs` / `intent_domains` 均 0 行（删除 0）。旧记录「30 条 + 1 条仍在」已过期 |
| 真实短信供应商 | 已决策（2026-12-19）：不替换 | 用户确认保留固定测试码、不对接真实短信（没有预算）；Semaphore SMS（`5ea3eaad`）不再列为待办，不推进合并替换；`main`/生产保持固定测试码 + `UnconfiguredSmsProvider` |
| 质量待办页读法/口径遗留 | 已修（`8d49cf15`），本地定向 e2e 通过 | 2026-12-19：时间统一走 `formatDateTime`；审计/队列文案区分 `NEW=待处理`、`PENDING=待分诊`、`OPEN=未处理`；知识质量有效性改为从最近一次已完成 LIVE/EXTERNAL 评测采集检索命中/引用正确率（external-sync 上送 `retrievalEvidence`）；待复核新增「重算」「标记已复核」入口（`POST /v1/admin/rag/documents/:id/quality/recompute|review`，绑定版本、冲突 409）；反馈队列默认 `business`（排除验收流量），支持 `real/sim/acceptance/all` 筛选并展示流量列。此前已修：默认队列 `TODO`、`parse_checks` 已写入。e2e：HTTP smoke 验证 recompute/review/冲突与 feedback traffic 过滤均 200；harness 1 条 knowledge 子集通过（外部 run `cmxu0ss6s002yw7ccnuc1lq48`，EXTERNAL COMPLETED，`retrieval_evidence` 写入 3 chunks，`/quality-stats` effectiveness 变为 `collected`；当时显示的检索命中 0 实为 harness 期望文档 key 与证据数据库文档 ID 未对齐，2026-12-19 已修复并复核基线 run 命中 3/3）；迁移 `20261219130000_add_knowledge_quality_review` 已应用本地库（`migrate-local` 有既有 schema drift 非交互提示，未 reset）；2026-12-19 浏览器级页面冒烟已在固定入口 `http://admin-dev.joyminis.com` 执行：test-login 自动登录成功，`/ai-ops/`、`/ai-ops/quality/`、`/ai-ops/eval/`、`/ai-ops/eval/config/`、`/ai-ops/knowledge-quality/` 均渲染；冒烟发现并修复首页 `GET /v1/admin/ai-feedback/summary?from=…&to=…` 500（`scopeFilters` 缺 `createdAt` 字段名，提交 `7ec3ec6c`；单测 43/43、tsc 0、真实接口复测 200），其余 4 页无 API 失败/console error |
| 评测 trace 缺口 | 已修（`8d49cf15`），本地 LIVE e2e 通过 | 2026-12-19：[134 §13.8](./AI-joymini/134-AI对话质量bug清单.md) 三项已补：工具 span 落返回 payload 摘要、LLM span 落输入 prompt/上下文摘要、LIVE 评测 `traceId` 写入 `ai_eval_results.trace_id`；trace 清理保留被评测引用的 trace/score。e2e：临时数据集 2 条知识用例 LIVE run `cmxu0qj5e001gw7ccvlbw9btb` COMPLETED，2/2 `trace_id` 非空、`retrieval_evidence` 3 chunks 含期望文档，对应 `ai_spans` 的 LLM `input` 与 `getUserOrders` tool `input/output` 均非空；临时数据集已 API 删除（run 无删除接口，仍留本地 dev 库）；本地 effectiveness 当前指向基线 run `cmxu10izj000ew7s2uzuwb9nx`（样本 3 条，检索命中 3/3、引用正确 3/3；变异 run 已从本地 dev 库删除，文档 key/ID 匹配修复后单测 53/53、tsc 0、真实接口复核 100%）；单元测试 API 215 suites/3102、harness 280、admin-next 102 files/830 通过 |
| 评测放行遗留 | 部分完成（实时变异 PASS；read/action 定向 3 轮完成） | 2026-12-19 实时关检索变异 PASS：固定 3 题知识子集基线 run `cmxu10izj000ew7s2uzuwb9nx`（complete 3/3、Hit@3 3/3、KB 引用 3/3）→ 变异 `retrieval.relevanceFloor=1` + `cjkVectorAnchor=1` 后 run `cmxu10yu2003dw7s2p9soicc3`（Hit@3 0/3、KB 引用 0/3、无依据 3、complete 0；grounded 分母 0/0），跑完已 reset 回 default v0；记录写入 `tools/eval/mutation/checklist.md`。2026-12-19 read/action 定向 3 轮观察（本地 dev，`usage.dailyTokenLimit=0` 不限量，未改配置）：`action:update_address` 连续 3 轮均出「修改地址确认」卡且 9 字段通过、未执行写操作，收敛（报告 `20261219-153816`/`154206`/`154221`，run `cmxu3uyum00hqw7h6v5puxjct`/`cmxu3zwfq01fnw7h633nendpw`/`cmxu408eu01hmw7h67p0zflan`）；`read` 12 条三轮均 10/12 solved，其中 `wallet_balance`/`lucky_tickets`/`lucky_history`/`kyc_status` 3/3 solved，`order_by_id` 稳定 partial（0.4/0.4/0.35），`order_logistics` partial/unsolved/partial（0.4/0.2/0.4）未收敛（报告 `20261219-153624`/`153951`/`154101`，run `cmxu3skru001lw7h6eb3lp88h`/`cmxu3x02m00jpw7h6udzq9abc`/`cmxu3yifi00zlw7h685xzqudx`）。仍待：[134 §13.7](./AI-joymini/134-AI对话质量bug清单.md) 判官人工盲标 ≥20%、AIQ-001 业务口径拍板与全量复跑、`order_logistics`/`order_by_id` 分诊 |
| 确认卡观察 1：同会话历史文案导致不调用写工具 | 已验收（2026-12-19） | 2026-12-19 同会话连续 3 轮「领取 AIQFI10 优惠券」均返回 `pendingConfirm.action=redeem_code`（`params.code=AIQFI10`），未出现只回文字不出卡；新会话对照组同样出卡；回归期间未执行写操作（fixture `user_coupons` 仍 1 条）。注意：本地 dev 库已 seed `aiq_fixture_user_01` 测试夹具（`yarn workspace @lucky/api seed:ai-eval-fixture`） |
| 本地验证遗留（2026-12-19 冒烟后） | 部分待决定（②③ 仅本地 dev；①④ 已处理） | ① 已处理：LIVE 冒烟 run `cmxu0qj5e001gw7ccvlbw9btb` 及其 2 条结果、2 条判官尝试已从本地 dev 库删除（无基线引用、0 条 scores）；② 已 seed 评测夹具 `aiq_fixture_user_01`（幂等，无清理 CLI，建议保留供任务评测复用）；③ 启动 promptHash 漂移告警：`rag-answer-correctness` v2/v3 旧行与代码常量不一致，种子按不可变契约不覆盖，接受告警或另开变更按版本号追加；④ 已处理：变异 run `cmxu10yu2003dw7s2p9soicc3` 及 3 条结果已从本地 dev 库删除；修复 `collectEffectiveness` 期望文档 key 经 `knowledge_documents.doc_id` 解析成文档 ID 后，知识质量有效性对基线 run `cmxu10izj000ew7s2uzuwb9nx` 显示样本 3、检索命中 3/3、引用正确 3/3（100%） |

### 已解决（2026-12-19 核对）

| 旧条目 | 当前证据 |
|---|---|
| M1 kb-generation 联调项 | 2026-12-19 联调 4/4 通过（记录见 [121 §13 M1](./AI-joymini/121-知识库驱动意图候选生成-SDD.md#13-验收)）：真实上传 → DONE + 三类 PENDING 候选（17 条：8/4/5）；断 LLM → 发布成功 + run `SKIPPED(llm_unavailable)` + 0 候选 + 检索排第 1；监听关闭发布后 13:10 补偿扫描补入队并 DONE（发布到补完约 9 分 54 秒）；同内容重传 `content-unchanged` 不新建 run。测试数据已清理，dev 库恢复基线 |
| N-19：`OTP_PEPPER` 读取时机 | 已修（`e4a03cb1`）：[otp.service.ts:28-31](../apps/api/src/client/otp/otp.service.ts#L28-L31) 改为 getter 调用时读取；待随分支合并入 `main` |
| AIQ-020 注入检测中文同义改写绕过 | 已修（`aeb5bee0`）并归档 `injection-detection-normalization`（`eb76bd10`） |
| AIQ-001 假货处罚口径冲突 | KB 文案已对齐：[product-authenticity.en.md](../apps/api/src/client/ai-customer/knowledge/product/product-authenticity.en.md) 改为引用 `platform-rules` 处罚阶梯（12-18 归档变更）；134 §13.7 仍记待业务拍板/待全量复跑确认 |
| AIQ-002 优惠券叠加口径 | 已由 `promotion-pricing-policy` + `kb-policy-consistency`（12-18 归档）收敛为唯一 canonical 口径 |
| AIQ-014 粗期望答案 vs 判官读来源 | 已被 `answer-scope-fact-contract`（12-19 归档）取代：判官输入 v8 + `requiredFacts` + `correctness-v4`，不再使用 `EXPECTED_ANSWER` |
| 非余额支付退款缺口 | 已修：`c5ce515b` + HTTP e2e `1032deb5` |
| MVP-3/4/5 提交未推送 | PR #90（`b40310fd`）已合并，`594ccac9`/`3acb54ab` 均为 `main` 祖先 |
| 两周补齐计划 M6 剩余 / PR #84 卡 truth | PR #84（`e11a10cc`，2026-12-05）已合并：软删、队列失败可见、`human_support` 清理均落地 |
| 仓库收尾 | PR #86、#84 均已合并，无 open PR；worktree 只剩主目录 |
| 生产部署推迟 | 已恢复部署：PR #90/#92/#93 的 Deploy Backend 成功；`d1411837` 的 run `49868359290` 核对时为 in_progress |
| 本地环境清理 | dev 库无 `coupons_bak` 表；RAG 报告已移至 `/Volumes/MySSD/tmp/rag-reports-20261205/`；无 `cloudflared` 进程；工作区干净 |
| 确认卡 D1 / 观察 2 / 观察 4 / 观察 5 | D1 已修（`b2121674`）；观察 2/5 已修（`c729268e`、`06807ff7`）；观察 4 已由 Flutter 终态映射修复；2026-12-17 定向测试 33 passed |
| A-7 双重确认 | 已修：[prompt-policy.ts:27](../apps/api/src/client/ai-customer/graph/agents/prompt-policy.ts#L27) 要求拿齐参数直接调用写工具，禁止单独文字确认 |
| A-11 前端倒计时 / Flutter `requestId` | 已实现并有测试覆盖；2026-12-17 定向测试 33 passed |
| TB-4 生产注入检测 log 观察 | PR #92 已于 2026-12-05 切换 enforce，`compose.prod.yml:56` 为 enforce |

**状态核对命令**

```bash
openspec list --json
git log --oneline @{u}..HEAD
git worktree list
```

---

## 当前主线（2026-11-23 立项）：知识库驱动的自动维护

> 规格：[#121 知识库驱动意图候选生成 SDD](./AI-joymini/121-知识库驱动意图候选生成-SDD.md)
> 分支：`feat/kb-driven-ai-maintenance`（从 `feat/ai-ops-operator-console` 切出）

**问题**：示例已经在 `intent_example_configs` + `intent_examples` 里可配置，但纯人工维护，和知识库没有闭环；标签/域仍硬编码在 4 处；文档发布无事件；关键词手填；RAG 评测无 CI 闸门。

**方案**：发布事件 → 生成候选 → 分级审核 → 评测反馈。

| 阶段 | 内容 | 状态 |
|---|---|---|
| M0 | `intent_domains` + `knowledge_domains` 注册表、registry 服务、prompt 改造、文档域校验、parity 测试 | ✅ 2026-11-23 |
| M1 | 发布事件、`kb-generation` 队列、生成/过滤/裁判/去重、补偿扫描 | ✅ 2026-11-23（含端到端） |
| M2a | 关键词自动生效（`autoKeywords`、回滚、审计） | ✅ 2026-11-23（含端到端） |
| M2b | 示例/golden 人工审核 API + `/knowledge/candidates` | ✅ 2026-11-23（后端 + 前端） |
| M3 | 合成评测集 + RAG 报告 API/UI | ✅ 2026-11-24（评测控制台 `/ai-ops/quality`：数据集 / 运行 / 证据 / KB 回归） |
| M4 | 评测 CI 闸门 + 语料指纹 + 基线治理 | ✅ 2026-11-30（`d380dcb3`；`kb-regression-gate` 32/32 已归档，7.1 生产全量 run、7.3 门禁演练均收口） |
| M5 | 可观测与运营趋势 | ✅ 2026-12-04（`ai-ops-trends` 20/20 已归档，代码 PR #83 已于 2026-12-03 合并；快照从上线开始积累，不回溯历史） |
| M6 | 既有缺陷修复（元数据 PATCH、软删、队列错误、未注册标签） | ✅ 2026-12-05 PR #84（`e11a10cc`）已合并：PATCH、软删、队列错误、`human_support` 清理均落地；本地 dev 残留见顶部「未完成」 |

**2026-11-25 状态校正（此前 M3–M6 标「待做」已失实）**

- 状态源迁移：`openspec/specs/` 是系统行为契约，`openspec/changes/<name>/tasks.md` 是任务清单；本文件只保留历史进展叙述，不再作为实时状态。
- 当前无进行中的 change（2026-12-01 归档 `admin-ai-governance-console`、`ai-action-confirmed-terminal-state`、`ai-confirm-card-recovery`）；monorepo 侧无待合并 PR，Flutter 客户端已由 PR #41 合入（#39/#40 已关闭）。
- AI 质量台 2026-11-25 静态审计见 [`docs/system-review/2026-11-25-ai-quality-console-audit.md`](./system-review/2026-11-25-ai-quality-console-audit.md)；P0（删用例级联删证据、内部 run 无快照、启动竞态）按新流程走上面 4 个 L2 change，不直接开修。
- 入口规则：新需求先走 `/req-gate`（分级 → 边界四问 → WHAT 简报 → openspec-propose），已合并进 `main`（`942f216b`）。

**M0 完成（2026-11-23）**：增量迁移 `20261123190000_add_kb_generation_pipeline` 已 apply；`intent_domains` 9 行、`knowledge_domains` 8 行已灌种子。新增 `intent-domain-registry`（DB 优先 + 60s 缓存 + 空表/报错回退 TS seed）、`IntentDomainService`、`KnowledgeDomainService`、`domain-normalization`。分类器与 LLM 兜底 prompt 改读注册表；LLM 返回未注册标签一律丢弃并回退 `general`。文档上传/创建/更新统一走域归一 + 校验（`general → common`）。parity 测试覆盖种子 ↔ 标签表 ↔ `AGENT_BASE_MAP` ↔ prompt；`tsc` 0 error，相关 19+33 条测试通过。存量盘点：文档域 8 个全部合法（order 6 / common 5 / product 5 / wallet 3 / user 3 / coupon 2 / kyc 2 / lucky-draw 1）；`intent_examples` 中 `human_support` 30 条为未注册孤儿，M0 起分类时忽略并告警，M6 决定注册为 transfer 或删除。

**M1 进展（2026-11-23，代码完成）**：新增发布事件契约 `kb.document.published.v1`，在 `KbVersionService` 的 CAS 成功与 `already-active` 分支发射（`trigger` 由 upload/reindex/manual/rollback 透传，rollback 不触发生成）。新增 `admin/kb-generation/`：listener（发布即入队）、queue（jobId=sha256(documentId:version:contentHash)）、processor（concurrency=1）、生成服务（幂等 run、内容未变跳过、30 分钟失败重试、小时配额、内容类型门）、LLM 生成器（`<document>` 不可信边界 + JSON 截断）、启发式过滤器（注入/泛词/动作型 rag 例句/非问句 golden）、精确 + 同域向量 ≥0.92 去重、补偿扫描（重置 stale RUNNING、旧版 PENDING → SUPERSEDED、删除文档的合成用例失效、补投漏跑文档）。`tsc` 0 error；kb-generation 30 条单测 + RAG/示例/注册表 57 条回归通过。**待联调**：真实上传 → run + 三类候选；断 LLM 发布仍成功；停监听 10 分钟内补偿补上；内容未变不重复生成。（2026-12-17 核对：代码与单测在 `main`，未找到这 4 项后续联调验收记录，仍待确认。**2026-12-19 联调验收 4/4 通过**：真实上传 → DONE + 三类 PENDING 候选；断 LLM → 发布成功 + `SKIPPED(llm_unavailable)` + 0 候选 + 检索命中；监听关闭发布 → 补偿扫描补入队并 DONE（约 9 分 54 秒）；同内容重传 `content-unchanged` 不新建 run。详见 [121 §13 M1](./AI-joymini/121-知识库驱动意图候选生成-SDD.md#13-验收)。）

**M2a 进展（2026-11-23，后端完成）**：`KB_KEYWORD_AUTO_APPLY=true` 时，生成后的关键词候选先过门槛（文档 `indexed`、未删除、版本未过期、非注入、长度 2–64、`keywords ∪ autoKeywords ≤ 20`），再 CAS 领取并追加到独立 `autoKeywords` 列；快照写 `previousValue`，`rollbackableUntil=30 天`。Meili 用新增的 `updateChunkMetadata(chunkIds, {keywords})` 做字段合并，不重嵌入；失败则候选 `FAILED`，补偿扫描每 10 分钟幂等重试。回滚接口 `POST /v1/admin/kb-candidates/:id/rollback-keyword` 只移除该候选加的词。检索侧统一改用 `keywords ∪ auto_keywords`：Meili 索引、pgvector/词面 SQL 均已切换。有效关键词的第一拼写优先（人工在前、自动在后）。新增 19 条自动生效/回滚/Meili 单测；`tsc` 0 error，RAG/检索/Meili 回归全绿。

**M2b 进展（2026-11-23，后端完成）**：新增 `admin/kb-candidates` 读写接口：`GET /`（分页 + 队列统计，`needsReview` 置顶）、`GET /:id`（带源文档）、`POST /:id/approve`、`POST /:id/reject`（原因必填）、`POST /:id/retarget`（仅 INTENT_EXAMPLE，校验域启用）、`POST /batch`（≤50、同 kind、必须 `confirm=true`、`needsReview` 默认跳过、单域增长 >10% 默认阻断）、`GET /runs/:documentId`、`POST /documents/:documentId/regenerate`、`POST /:id/rollback-keyword`。应用语义：示例走 `appendCandidateExample` 双写 `intent_example_configs`（缺失则重建）+ `intent_examples`（`source=KB_CANDIDATE`、带 `candidateId`/`locale`/`normalizedHash`）+ 复用 EMBEDDING_QUEUE；关键词走 M2a 可逆路径；golden 只写 `kb_synthetic_golden`（`sourceType=synthetic`、`approvedBy`），绝不碰真实 golden 文件。校验类错误（域不存在）保持 PENDING 便于改派，只有真实应用失败才落 FAILED。新增 14 条服务单测（批准各 kind、驳回 CAS、改派校验、批量护栏）+ 6 条 `IntentExamplesService` 单测（双写 config/运行表、候选溯源字段、BM25 刷新、去重、未注册域拒绝、`reindexDomain` 反序列化不过滤候选）；`tsc` 0 error，kb-generation 54 条与相关回归 80 条全绿。**前端（2026-11-23）**：新增 `/knowledge/candidates` 审核台（`src/components/kb-candidates/KbCandidatesClient.tsx`）——左侧队列（勾选批量）+ 右侧详情（文本可改后批准、改派、驳回原因、自动生效关键词 30 天回滚），统计卡、状态/类型/搜索筛选、批量二次确认与 growth/needsReview 开关，VIEWER 只读；`kbCandidatesApi` 接入 9 个接口；知识库页加「候选（N）」入口徽标；文档详情弹窗新增最近运行状态、候选列表与「重新生成」（失败原因 toast）；`ai-ops-permissions` 增 `canReviewKbCandidates` / `canManageIntentDomains` 及单测；导航与 6 语言文案已补。`admin-next tsc` 0 error。**运行时验证（2026-11-23）**：重启 dev 后端后新模块装配成功——未鉴权请求 `GET /api/v1/admin/kb-candidates` 返回 401、`POST .../approve` 返回 403（CSRF），说明路由已注册且守卫生效；DB 中 5 张新表与 `knowledge_documents`/`intent_examples` 增量列齐备，`intent_domains` 9 行、`knowledge_domains` 8 行。`KB_GENERATION_ENABLED` 在 dev 环境未设置（默认关闭），端到端生成/审核流程需先置 `true`。

**端到端验证（2026-11-23，本地 host 进程 + dev DB）**：`KB_GENERATION_ENABLED=true`、`KB_KEYWORD_AUTO_APPLY=true` 下上传一篇 zh FAQ（`存款到账时效说明`，domain `wallet`，contentType `faq`）走完整链路：

- 发布事件 → run `DONE`（11 条候选 / 过滤 12 条），三类候选齐备：8 条 `KEYWORD` → `AUTO_APPLIED`、4 条 `INTENT_EXAMPLE` → `PENDING`（target `rag`）、5 条 `GOLDEN_QUERY` → `PENDING`。
- 关键词：`auto_keywords` 出现 8 词、Meili `document_chunks` 同域同词表；回滚 `处理中` 后 DB 与 Meili 都只剩其余 7 词，候选落 `ROLLED_BACK`；同内容重传（version 1→2）`autoKeywords` 不丢、`lastCandidateVersion=2`、不再新建 run（日志 `content-unchanged`）。
- 示例：批准后 `intent_examples`（`source=KB_CANDIDATE`、`candidate_id`、`locale=zh`、`normalized_hash`）与 `intent_example_configs.sentences` 同时有该句；`POST /admin/intent-examples/test` 返回 `{"intent":"rag","score":1,"method":"embedding"}`，说明向量已入库；Meili `intent_examples` 立即可搜到。
- golden：批准写 `kb_synthetic_golden`（`source_type=synthetic`、`expected_doc_ids={docId}`、`approved_by`）；驳回空原因 400，带原因落 `REJECTED` 并保存 `reject_reason`。
- 批量护栏：`confirm=false` → `Batch requires confirm=true`；混 kind → `Batch operations cannot mix candidate kinds`。
- 断 LLM：dev Docker 容器因 Colima 网络问题无法出网 → run 记 `SKIPPED(llm_unavailable)`，**文档照常 `indexed` 并发布**，验证「发布不被生成阻塞」。

**联调中发现并修复的两个缺陷（2026-11-23）**：

1. `kb-candidate-filter` 用 `split(/\s+/).length < 2` 判断例句长度，中文没有词间空格 → 整批中文示例被误判 `example_too_short`，生成结果里一条 `INTENT_EXAMPLE` 都没有。改为 CJK 文本按字符数（≥4）、拉丁文本按词数判断，补 2 条单测。
2. `GeminiProvider.generateText` 把整个 `options`（含 `systemPrompt`）塞进 `generationConfig` → Gemini 返回 `400 Unknown name "systemPrompt"`，主力 provider 每次都失败并落回备用。改为 `systemPrompt` 走 `systemInstruction`、`generationConfig` 仅保留白名单字段，新增 `gemini.provider.spec.ts`（2 条）锁住行为。

**清理测试数据时补的一处**：`DELETE /admin/rag/documents/:id` 是物理删除，而 `kb_generation_runs`/`kb_generation_candidates`/`kb_synthetic_golden` 没有 FK 级联，删文档会留下永不回收的孤儿行。已在 `RagService.delete` 里改为同一事务内先删这三张表的对应行，再删文档，补 2 条单测。

**dev 环境已知问题（未修，非本分支引入）**：Colima VM 内所有容器 HTTPS(443) 出网被拦（`api.deepseek.com`、`registry-1.docker.io` 均 `ECONNREFUSED`），所以 Docker 里的后端跑不通 LLM/外部 API；联调用 `yarn start:dev` 在宿主进程跑 API 完成。另：`make dev-api` 只读 `apps/api/.env`，与 `deploy/.env.dev` 会漂移。

**不承诺**：新业务 Agent 免代码；示例/golden 自动批准；自动改评测基线。

**评测闭环 Phase 4（2026-11-24，`ai-eval-loop` 7.1–7.3 完成）**：用 `JUDGE_INPUT_SPEC_VERSION=v2`、指标版本 2 离线重判两批既有回答，未重跑用例。

- `reports/20261124-005755-rejudged-v2/summary.md`：kbAccuracy 72/83 = 86.7%，judgeErrorRate 0/273。
- `reports/20261124-113254-rejudged-v2/summary.md`：kbAccuracy 78/89 = 87.6%，judgeErrorRate 0/302。
- 10 条分层抽检一致率 7/10 = 70%；3 条翻真均不成立（闪购细节无来源、Privacy Settings 错误归属，`r63`/`r79`/`rz28`），修正后 kbAccuracy 75/89 = 84.3%。
- **决定：`ai-answer-grounding` 6.2 不勾选、不登记新基线。** 下一步收紧判官提示词（断言必须同上下文支持、错误归属即不支持）→ 重判同一批回答 → 再抽 10 条；稳定前 v2 数字只作诊断。详见 `reports/20261124-113254-rejudged-v2/manual-review.md`。

**strict-v1 复核（2026-11-24，收尾 7.2/7.3）**：判官提示词升 `strict-v1`（上下文/归属/例子三条硬约束），重判同一批回答（`reports/20261124-113254-rejudged-v2-strict/`）。

- 严格（只给 golden）kbAccuracy 72/89 = 80.9%（同配置第二次 73/89）；19 条 false 逐条核对后 **15 条是误判**——依据在回答实际引用、golden 未列的文档里；真正错的是 `r79`/`rz28`（权利路径错误归属）与 `r16`（对文档内容的描述）。
- `--include-cited` 诊断（`...-strict-cited/`）：放宽后 37/40，合成口径 **85/89 = 95.5%**，剩余只有 `r79`/`rz28` 真成立（`rz08`/`rz25` 过严）。
- **判官漂移**：同一 `judgeInputHash` 两次运行，`rz23`、`multi:r33+r34` 判决从 false 变 true（2/97 ≈ 2.1%）；89 条样本 95% CI ≈ ±7pp。单次运行的 ±1 条不足以决定 6.2。
- **复核更正**：上次把 `r63` 判成「闪购细节无来源」有误，`promotion-rules.en.md:84-87` 有原文；v2 修正值是 76/89 = 85.4%（不是 84.3%）。
- 两批回答同口径对照（strict-v1）：`005755` 严格 69/83 = 83.1%、golden∪cited 79/83 = 95.2%（真错误 r14/r16/rz21）；`113254` 严格 73/89 = 82.0%、golden∪cited 85/89 = 95.5%（真错误 r79/rz28）。证据在各自 `...-strict-cited/manual-review.md`。
- **结论不变：6.2 不勾选、不登记基线。** 阻塞项改为「golden-only 输入范围 + golden 集不全 + 判决漂移」。下一步需立项：准确性口径改 golden∪cited（`METRIC_SPEC_VERSION` → 3）+ 重复判定/稳定性门槛，之后才谈 85.5% 验收线。（**已由下面的 v3 收口解决**）

**metric spec v3 收口（2026-11-24，`ai-eval-metric-v3`）**：判官输入改为 golden ∪ 回答实际引用文档（服务端合并），每题默认重复 3 次取多数，平票/成功不足记 `judge_error` + `judge_disagreement`；新增 `judgeAgreement` 与基线 ≥95% 门槛（`EVAL_MIN_JUDGE_AGREEMENT`）。用同一批真实回答离线重判两份 detail，没有重跑用例：

- `reports/20261124-113254-rejudged-v3/`：kbAccuracy **85/88 = 96.6%**（1 条平票不计入分母）、judgeAgreement **87/89 = 97.8%**、judgeErrorRate 1/399 = 0.3%；严格诊断 73/89 = 82.0%；真错误 `r79`/`rz28` 仍判 false。
- `reports/20261124-005755-rejudged-v3/`：kbAccuracy **78/83 = 94.0%**、judgeAgreement **81/83 = 97.6%**、judgeErrorRate 0/364；严格诊断 69/83 = 83.1%；真错误 `r14`/`r16`/`rz21` 仍判 false。
- 事实性无依据 11 → 0 维持、p95 +11.7% 在预算内；两批准确率都高于 85.5% 验收线。
- 基线：经产品接口把 `113254` 的 v3 结果登记为 EXTERNAL run `cmwugzgee00pimn3ztjgdfk2j`（gateMode enforce、metric v3、judgeAgreement 97.94%）并 promote 成功。**`ai-answer-grounding` 6.2 已勾选。**
- 报告归类修正：以前「回答里出现打码邮箱」就记为脱敏伪差异，会把 `r79`/`rz28` 真错误洗成测量误差；现在只有「判官列出的不支持点全部是联系方式」才算脱敏相关，其余计入内容不符。

---

## 优先级队列（严格按顺序，不要跳）

### 🥇 T0 — 先做（Day 0-2）

|  #   | 任务                                      | 文件                                                                                                     | 产出                                  |                         状态                         |
| :--: | ----------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------- | :--------------------------------------------------: |
| T0-1 | 提交工作区 16 个文件                      | —                                                                                                        | 基线 commit，`tsc --noEmit` 通过      |                    ✅ 2026-11-11                     |
| T0-2 | 结构化日志：traceId + 意图 + 耗时 + token | 新建 `common/logger/`，埋点 `ai-customer.service.ts`、`orchestrator.node.ts`、`rag-retrieval.service.ts` | 一条对话可按 traceId 串起来           |                    ✅ 2026-11-11                     |
| T0-3 | golden set + 回放脚本（Python）           | 新建 `tools/eval/`                                                                                       | `tools/eval/run-replay.sh` 输出基线分 | ✅ 2026-11-12（63 题，准确率 68.2%，macro-F1 68.6%） |

> 为什么先做这 3 件：没有 T0-2 看不到问题，没有 T0-3 证明不了修好了。
>
> T0-3 已完成（2026-11-12）：[`tools/eval/`](../tools/eval/) 63 条人工标注 + Python 回放，打在生产分类路径（`POST /admin/intent-examples/test`，与 `intent-router.node.ts` 同一个 `IntentClassifier`）。**首跑基线：Top-1 68.2%（43/63）、macro-F1 68.6%、p50 415ms**；最弱是 `rag`（精确率 38.9%，把 kyc/wallet/order/user 的问题吸走）。设计见 [#94](./AI-joymini/94-意图准确率基线-T0-3.md)。
>
> T0-1 已完成（2026-11-11）：基线提交 `d1eda1b0` → `de8e8f0e`，含 #88 元数据合并、导入/校验 CLI、知识库批量上传、N-6 向量化健壮性修复；`tsc --noEmit` 0 error。
>
> T0-2 已完成（2026-11-11）：按 [#89 SDD](./AI-joymini/89-AI对话可观测性-SDD.md) 落地 `common/logger/`（`runWithTrace` / `emitStage`），埋 8 类事件；App 真实对话走 `AiMessageListener`（事件总线）而非 SSE 控制器，trace 在该入口生成。真实对话实测同 traceId 串起 5~7 条事件，`tokenTotal` 1275 / 1072 / 120，转人工 `transferred:true`；单测 11/11、全量 153/153。生产 Loki 验收（AC-9/AC-10）随发布进行。顺带修复 N-7（转人工被分数门槛短路）、N-8（三处日志泄露原文）、N-9（AI 回复只发会话房间 → 双通道投递）、N-10（转人工词子串误判 → 强弱分级）、N-11（转人工原因丢失 / SSE 缺 intent 帧）。
>
> 配套自测工具（2026-11-11）：[`scripts/ai-e2e-smoke.sh`](../scripts/ai-e2e-smoke.sh)，说明见 [131-AI测试标准 §10](./AI-joymini/131-AI测试标准.md#10-脚本与执行入口)。一条命令跑 8 个真实流量场景（闲聊 / RAG / 明确转人工 / 强负面 / 弱负面×2 / 子串误判×2），断言意图 + 是否转人工 + 原因 + 双通道投递；首跑 **8/8 PASS**。`WITH_REPEAT=1` 追加"连续重复 4 次才转人工"。注意：脚本会在聊天列表留一条 `【AI自测】` 会话。
>
> T2-6 运行时验证（2026-11-12）：`WITH_FAILURE=1` 追加第 9 场景「模型故障降级」——Redis 写故障开关 + 发 `__CHAOS__ 你好`，断言兜底话术落库、`handler_id=awaiting_human`、`transfer{source:fallback,reason:ai_error}`、`chat.error`。**9/9 PASS**，N-15 转 ✅。
>
> T1-1 部分闭环（2026-11-12）：删掉所有环境都执行的验证码明文日志；`isProd` 改 `isDev`（fail-closed，只有明确 `development` 才用固定码并返回 `devCode`）；生产环境 `OTP_PEPPER` 缺失或 < 16 字符直接拒绝启动；`requestIp` 经 `@RealIP()` 入库；发送状态改为 `PENDING → send → SENT/FAILED`，不再抢在实际发送之前写「已发送」；发短信抽成 `SmsProvider` 接口 + 工厂，生产暂用显式抛错的占位实现。顺带修两处未登记缺陷：`verifyTimes` 每次尝试被 +2（5 次实为 3 次）、`verify` 用未 trim 的 `phone` 查单。**仍缺真实短信供应商**（生产调用抛 `NotImplementedException`），另遗留 pepper 两个读取时机的隐患（#87 N-19）。`tsc` 0 error，全量 308 passed。（2026-12-17 核对：`main` 仍为固定测试码 + 未配置短信占位；N-19 仍在 `otp.service.ts:16`；`feat/otp-semaphore` `1a5ef138` 同时实现 Semaphore 与 pepper 修复，但落后 `main` 430 个提交、未合并。2026-12-19 核对：本分支已落地 Semaphore 短信 `5ea3eaad` 与 N-19 修复 `e4a03cb1`（`otp.service.ts` 改为调用时读取），待推送合并；`main`/生产未变。）
>
> T1-3 闭环（2026-11-12）：审核只置 `PROCESSING`、回调/cron/审核失败统一走 `settleWithdrawal`（新建 `withdraw-settlement.service.ts`）、冻结扣毛额 `withdrawAmount` 而累计提现记净额 `actualAmount`、补单 cron 修掉"查询异常当成查无此单"的误判。新增单测 8 例；`tsc` 0 error，全量 308 passed。
>
> T1-5 闭环（2026-11-13）：`claimCoupon` 删掉「先查库存再无条件 +1」，改为 `updateMany({ where: { id, issuedQuantity: { lt: totalQuantity } } })` + `count !== 1` 抛错（`totalQuantity = -1` 不限量时不给 `WHERE` 加条件）。顺带做了一次全项目并发审计：**9 处已正确使用条件更新**（秒杀/盲盒库存 raw CAS、钱包扣减与冻结、充值回调幂等、抽奖券与奖品库存、拼团 version 乐观锁），**2 处漏掉**并已一并修复：① [order.service.ts](../apps/api/src/client/orders/order.service.ts) 同一张券可被并发两单抵扣（`findFirst(status:0)` → 无条件 `update(status:1)` 改为条件 `updateMany` + `count`）；② [lucky-draw.service.ts](../apps/api/src/common/lucky-draw/lucky-draw.service.ts) 抽奖发券超发（`issueCouponInTx` 同款问题）。新增 `coupon.service.spec.ts` 4 条，做过「去掉 `count` 判断 → 并发用例变红」验证。`tsc` 0 error，全量 322 passed（3 条已知过期断言不变）。
>
> T1-6 闭环（2026-11-13）：`claimCoupon` 的「每人限领」检查从扣库存**之前**挪到**之后**。没有新增任何锁机制，靠的是已有的**行锁**——`updateMany` 扣库存会给券模板那一行加写锁并持有到事务提交，同一张券的并发请求因此被迫排队；排队结束再 `count()`，READ COMMITTED 下新语句拿新快照，能看见前一个事务刚提交的券，超限即抛错（扣掉的库存随事务一起回滚）。没走唯一索引，因为 `perUserLimit` 是变量，索引只能表达「1」。新增 2 条测试，其中一条是**顺序探针**（`invocationCallOrder` 断言 `updateMany` 先于 `count`）——顺序调回去它立刻变红，而行为测试在 mock 下抓不到这个回归（mock 没有锁）。同时修掉 `// 悲观锁锁定券模板` 那句假注释（`findUnique` 是普通读，根本不上锁）。`tsc` 0 error，全量 324 passed（3 条已知过期断言不变）。**代价**：这个保证是隐式的，依赖「扣库存在前、且与查限领同一事务」，代码里已用注释钉死。
>
> T2-5 S2-B 完成（2026-11-13）：**回复即接管**。客服打字回复这件事本身就是接单动作，不再依赖没人会点的「接入」按钮。`replyToConversation` 按读到的 `handlerId` 三分支：① `awaiting_human` → 复用 S1 的 `claim` CAS，抢输抛 409 **且消息不发**；② `null`（AI 处理中）→ 条件更新 `WHERE handler_id IS NULL` 接管，抢输仍照发（否则 AI 下一条还会插话）；③ 别人/自己名下 → 照发、归属不动（产品决策：允许帮答，团队可顶班）。返回体加 `claimedNow` / `handlerId`，前端据此把卡片从「待接入」移到「我的」。**修掉两个自己写出来的 bug**：`if (!conv) throw` 被放到使用之后（会话不存在时 `null.handlerId` → 500 而非 404，被 `tsc` 的 `'conv' is possibly null` 抓到）；认领成功但漏写 `claimedNow = true`（数据库归你了、接口却回 false，UI 与真实状态分叉）。**实测**：排队中回复 → `claimedNow=true`；别人名下 → `claimedNow=false` 且归属不变；AI 会话 → 接管；不存在 → 404；**两个不同身份并发回复排队会话 → 409 + 201，只落库 1 条消息**。红绿验证：短路 `if (result.status !== 'claimed')` 后「撞车不发」立刻变红。累计 23 条测试。**已知边界**：409 只覆盖「两人同时读到 awaiting_human」的窗口；晚到的客服走帮答分支照常发送——主防线是 S3 的实时列表移除，409 只是兜底。**未做**：`firstResponseAt`、socket 推送、SLA 回收。
>
> T2-5 S2-C 完成 + 排队时钟修正（2026-11-14）：`replyToConversation` 在消息发出**之后**写 `firstResponseAt`，用 `updateMany({ where: { id, firstResponseAt: null } })` 而不是 `update`——帮答场景两人几乎同时回复，后者会把「首次」冲成「最后一次」（有顺序探针测试钉住「先发消息、后记时间」，按时间倒过来记的是「没发出去」的时刻）。**实测暴露出一个存量缺陷**：`handlerAssignedAt` 比 `firstResponseAt` 还晚 3 秒——`chat.service.ts` 的懒超时逻辑在 `handlerId != null` 时每条消息都刷新它，而 `'awaiting_human'` 也满足这个条件。后果：① 排队用户再发一句，`waitingSeconds` 被重置；② 按 `handlerAssignedAt asc` 排序等于「按最后活跃时间排」，催得越急排得越后；③ 响应时长 KPI 算出负数。**修法**（把两个时钟的职责拆开）：`transferredAt` = 排队起点（不动），`handlerAssignedAt` = 活跃时间（可刷新）。两处转人工写入补齐 `transferredAt` + `transferReason`（`ai-customer.service.ts` 的 `routeTransfer`、`ai-failure-handler.ts` 的 `degradeToHuman`），手工切人工的 `switchHandler` 同样补；待接入排序改为 `{ transferredAt: { sort: 'asc', nulls: 'last' } }`（老数据垫底而不是抢占队首）。**实测**：A 会话 10 分钟前转人工、1 秒前刚有消息，B 会话 2 分钟前转人工——A 仍排第一且 `waitingSeconds=600`（修复前会变成 1s 并掉到队尾）。`tsc` 0 error，三个套件 216 passed。**未做**：让 `chat.service` 对 `awaiting_human` 不再刷新 `handlerAssignedAt`（影响面在 socket 侧，留给 S4 与超时回收一起改）、socket 推送、SLA 回收。
>
> T2-5 S2-A/D 完成（2026-11-13）：**队列第一次可见**。`GET /admin/chat/conversations` 新增 `queue=awaiting|mine|ai|all`（与 `status` 正交），`mine` 的 adminId 只从 JWT 取（有防越权测试）；返回体加 `waitingSeconds` + `transferReason`，待接入按 `handlerAssignedAt` **升序**（等最久的排最前，防老会话被新会话淹没）。两个已存在的错一并修掉：① `claim` 的 CAS 加 `status: ConversationStatus.NORMAL`（否则历史脏数据里「已关闭但 handlerId 仍是 awaiting_human」的会话能被接走）；② `closeConversation` 在**同一事务**里清 `handlerId` / `handlerAssignedAt`，但保留 `transferredAt` / `transferReason` / `firstResponseAt`（状态要清、审计要留）。**踩坑记录**：`waitingSeconds` 曾写成 `() => {...}`（函数而非值），`tsc` 不报错、JSON 序列化把字段整个丢掉；已用「`typeof === 'number'`」测试钉住，红绿验证过（改回函数形式恰好 2 条变红）。实测：`queue=awaiting` 返回 1563s/123s/8s 且顺序正确，`queue=ai` 的 `waitingSeconds` 为 `null`（不再拿 `createdAt` 冒充），关闭后会话从待接入和「我的」同时消失、`transferReason` 保留。累计 17 条测试。**未做**：回复即认领、`firstResponseAt`、socket 推送、SLA 回收。
>
> T2-5 S1 完成（2026-11-13）：转人工闭环的**认领动作**落地。`SupportHandlerService.claim` 用条件 `updateMany({ where: { id, handlerId: 'awaiting_human' } })` 把「还在排队」下推到 SQL——改到 1 行=抢到，0 行=被抢走；随后才查一次库只为区分 404 / 409（结论仍由 CAS 定死，那次查询不参与判定）。`AdminChatService.claimConversation` 只做「三选一 → HTTP」翻译，自身不查库（有测试钉住）。接口 `POST /api/v1/admin/chat/conversations/:id/claim`，`VIEWER` 角色不可调用。新增迁移 `20261113080843`：三个可空列（`transfer_reason` / `transferred_at` / `first_response_at`）+ 待接入队列索引 `idx_conv_support_queue`，`Conversation` 首次有索引。**实测**：同一会话连点两次 200 → 409；8 个并发只有 1 个 200、7 个 409。单测 9 例（含 CAS 探针与「翻译层不碰库」）。**未做**：admin 待接入列表、socket 事件推送、SLA 定时回收（S2–S4）。
>
> T1-4 闭环（2026-11-13）：`join_chat` 补成员校验（匿名直接拒、不查库）；`send_message` 在 `$transaction` **之前**补成员校验（非成员连事务都开不起来），并把缺 `conversationId` 的错误码从 `Forbidden` 纠正为 `Invalid payload`；`createOrGetAiConversation` 改为 `findFirst` + `members: { some: { userId } }`，非成员与「会话不存在」同走 404（不泄露会话是否存在）。Socket 两侧共用 `EventsGateway.isConversationMember`；AI 侧用 Prisma 关系过滤，不重复写校验逻辑。新增 `events.gateway.spec.ts` 7 条 + `ai-memory.service.spec.ts` 3 条，均做过「拆锁 → 红、装锁 → 绿」验证。`tsc` 0 error，全量 318 passed（3 条已知过期断言不变）。**遗留**：若 App 存在「未登录游客浏览公开群」场景，`join_chat` 现在会拒绝 —— 需要公开群白名单（N-20）。（2026-12-17 核对：`join_chat` 仍无公开群白名单，N-20 未实现。）
>
> T1-2 闭环（2026-11-12）：`peek → verify → pop`（验码失败不再毁任务）、`TOKEN_TTL_SEC=60` / `PENDING_TTL_SEC=330` 拆开、`plainToInstance + validate` 真校验并拒多余字段。新增 `ai-action-confirm.service.spec.ts`（6 例）+ `ai-customer.service.spec.ts`（8 例）；`tsc --noEmit` 0 error，全量 300 passed（`auth` / `flash-sale` 两个已知过期 suite 除外）。

### 🥈 T1 — 安全与资金（Day 3-8）

|  #   | 任务                                                                  |   #85 ID   | 文件                                                                                                           |                                                         状态                                                          |
| :--: | --------------------------------------------------------------------- | :--------: | -------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------: |
| T1-1 | 生产 OTP：接短信 + 启动校验 pepper + 去明文日志                       |    P0-4    | `client/otp/otp.service.ts`                                                                                    | ✅ 2026-11-20 生产永久使用测试码（`compose.prod.yml`，默认 `999999`，可用 `OTP_FIXED_CODE` 覆盖；不再计划接真实短信）。2026-12-19 核对：本分支已实现 Semaphore SMS 供应商与发送结果落库（`5ea3eaad`）并把 `OTP_PEPPER` 改为调用时读取（`e4a03cb1`），待推送合并；`main`/生产仍为固定测试码 + `UnconfiguredSmsProvider`，是否用 Semaphore 替换固定测试码待拍板 |
| T1-2 | 确认链路三洞：验码后再删 / TTL 对齐 300s / 复用 DTO 校验              | P1-7/17/18 | `ai-customer.service.ts`、`ai-action-confirm.service.ts`                                                       |                   ✅ 2026-11-12（单测 14 例，见 [#93 §3.1](./AI-joymini/93-确认链路三个洞-SDD.md)）                   |
| T1-3 | 提现冻结状态机：审核只置 PROCESSING + `settleWithdrawal`              |    P0-3    | `admin/finance/finance.service.ts`、`client/wallet/client-wallet.service.ts`                                   |                   ✅ 2026-11-12（单测 8 例，见 [#95 §5.1](./AI-joymini/95-提现冻结状态机-SDD.md)）                    |
| T1-4 | Socket 成员校验 + AI 会话 IDOR + `AI_CONFIRM` 改私有房间              |   P0-1/2   | `events.gateway.ts`、`ai-memory.service.ts`、`ai-customer.service.ts`                                          |                                         ✅ 2026-11-13（3 处入口 + 14 条测试）                                         |
| T1-5 | 领券原子扣减（含全项目并发审计，顺带修优惠券重复抵扣 / 抽奖发券超发） |    P0-5    | `client/coupon/coupon.service.ts`、`client/orders/order.service.ts`、`common/lucky-draw/lucky-draw.service.ts` |                                          ✅ 2026-11-13（超卖已修，4 条测试）                                          |
| T1-6 | 每人限领并发：`count()` + `create()` 可被同一用户并发突破             | P0-5 余项  | `client/coupon/coupon.service.ts`                                                                              |                                         ✅ 2026-11-13（检查后置 + 顺序测试）                                          |

### 🥉 T2 — AI 质量（Day 8-9）

|  #   | 任务                                                                                                                                                                                                         |   #85 ID    | 文件                                                                    |                                                                                                     状态                                                                                                     |
| :--: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------: | ----------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: |
| T2-1 | 转人工：词边界匹配 + 情绪分级 + 工单写入 + 消费者                                                                                                                                                            |    P1-19    | `transfer-detector.ts`、新增 admin 消费者                               |                                                                   ✅ 2026-11-19（强/弱负面分级 + SupportQueueChanged 事件消费者；见 #98）                                                                    |
| T2-2 | 意图阈值统一为单一常量 + 融合后再过滤                                                                                                                                                                        |    P1-20    | `intent-classifier.ts`、`intent-router.node.ts`、`orchestrator.node.ts` |                                                             ✅ 2026-11-19（常量收口 + 门槛移到融合后；回放 83.7%→84.3%，rag 精确率 78.6%→80.0%）                                                             |
| T2-3 | RAG：中文分词 + Layer 2 占位符 + 向量相关性门槛                                                                                                                                                              |    P1-21    | `rag-retrieval.service.ts`                                              | ✅ 2026-11-20（分词/Layer2/RRF + rerank 相关性门卫；关键词层 Recall 0→89.9%，负样本误召回 100%→5%；见 [#104](./AI-joymini/104-RAG中文召回修复与分层验收.md)、[#105](./AI-joymini/105-RAG相关性门卫验收.md)） |
| T2-4 | 流式白名单：帧类型白名单 + `step` 帧字段白名单（非「只转发最终文本」）                                                                                                                                       |    P1-22    | `ai-stream-frames.ts`、`ai-customer.controller.ts`                      |                                      ✅ 2026-11-19（5 类帧 + `step/content/tool`；`ai-stream-frames.spec.ts` 9 例；开关 `AI_STREAM_FRAME_WHITELIST_ENABLED` 默认开启）                                       |
| T2-5 | **转人工闭环**：admin「待接入」列表 + 订阅 `AI_TRANSFER` 通知 + 超时定时回收（现在只在用户下条消息时懒判定）                                                                                                 | N-13 / N-14 | `admin/chat/`、`admin-next/.../customer-service/`、新增 cron            |                                                     ✅ 2026-11-19（S1/S2 + S3 实时推送 + S4 空闲回收；见 [#98 §14](./AI-joymini/98-转人工闭环-SDD.md)）                                                      |
| T2-6 | **模型兜底**：`timeout 15s + maxRetries 1`；`degradeToHuman` 落固定话术 + 置 `awaiting_human` + 发 `AI_TRANSFER` + 记 `transfer{source:fallback}`；测试用故障注入（`__CHAOS__` 前缀 + Redis 开关，生产隔离） |    N-15     | `graph/llm-factory.ts`、新增 `ai-failure-handler.ts`                    |                                                                        ✅ 2026-11-12（单测 5 例 + E2E 第 9 场景实测，全套 9/9 PASS）                                                                         |
| T2-7 | **成本限额**：按天聚合客服 token，超阈值降级转人工 + 记 `cost.guard`（复用 blog budget 写法）                                                                                                                |    N-16     | `ai-customer.service.ts`、新增 cost-guard                               |                                                      ✅ 2026-11-19（日累计 + 会话累计两级配额，超限走 quota_exceeded 降级；见 reliable-ai-runtime 5.x）                                                      |

### 🛡️ T2.5 — 信任边界（agent-trust-boundary，规格见 `openspec/changes/agent-trust-boundary/`）

> 目标：让「操作主体」不可能来自模型、写操作不可能绕过确认、内部结构不可能从 SSE 出网。
> 边界与残余风险见 [`docs/system-review/agent-trust-boundary-安全边界说明.md`](./system-review/agent-trust-boundary-安全边界说明.md)。

|  #   | 任务                                                                                      |   #87 ID    | 文件                                                                 | 状态                                                                                                                                                                         |
| :--: | ----------------------------------------------------------------------------------------- | :---------: | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TB-1 | 工具身份只来自请求上下文（`requireToolUserId` / AsyncLocalStorage），schema 删除 `userId` |  P1-6 根因  | `graph/tools/tool-identity.ts`、`common/logger/trace-context.ts`     | ✅ 2026-11-19（无上下文 fail-closed；7 个工具套件断言模型伪造 `userId` 无效）                                                                                                |
| TB-2 | 写工具能力标记 + 确认流程由 `capability.kind === 'write'` 推导                            |    P1-6     | `tool-registry.service.ts`、`orchestrator.node.ts`                   | ✅ 2026-11-20（7 个写工具；启动自检已落地，实测报出 `requestWithdrawOtp`/`verifyWithdrawOtp` 未声明 write）                                                                  |
| TB-3 | 归属校验：`draw` / `updateAddress` / `deleteAddress` 执行前比对归属                       | P1-6 / P2-4 | `lucky-tools.ts`、`user-tools.ts`                                    | ✅ 2026-11-19（他人目标 → 结构化 `FORBIDDEN` + `tool.denied`）                                                                                                               |
| TB-4 | 输入注入检测（覆盖指令 / 索取内部结构 / 越权试探），命中降级 `general`                    |    P2-4     | `injection-detector.ts`、`intent-router.node.ts`                     | ✅ 2026-11-20（三档模式 off/log/enforce 已合入；2026-12-05 PR #92 已切 enforce，`compose.prod.yml` 当前为 enforce）                                                              |
| TB-5 | SSE 帧白名单（类型 + `step` 字段）                                                        |    P1-22    | `ai-stream-frames.ts`、`ai-customer.controller.ts`                   | ✅ 2026-11-19（见 T2-4）                                                                                                                                                     |
| TB-6 | 同会话单飞：进程内队列 + Redis `SET NX PX` 锁，异常路径释放                               |    P1-3     | `ai-message.listener.ts`、`redis-lock.service.ts`                    | ✅ 2026-11-19（`ai-message.listener.spec.ts` 4 例；超时有界等待后 warn 放弃）                                                                                                |
| TB-7 | Socket 触发 AI 入口复用 SSE 令牌桶                                                        |    P1-3     | `events.gateway.ts`、`common/rate-limit/sse-rate-limiter.service.ts` | ✅ 2026-11-19（工作区已接 `tryAcquireLight`，与 HTTP 共用 key；`events.gateway.ai-rate-limit.spec.ts` 4 例 + `sse-rate-limiter.service.spec.ts` 3 例；生成文档时**未提交**） |
| TB-8 | `(conversationId, seqId)` 唯一约束                                                        |    P1-11    | `prisma/schema.prisma`、迁移 `20261119170000`                        | ✅ 2026-11-19（DB 唯一索引 + `scripts/e2e-message-seq.js` 并发实测：两条消息 seq 不同且都落库）                                                                              |

### 🏅 T3 — 收口（Day 10）

|  #   | 任务                                       | #85 ID |                                                                           状态                                                                           |
| :--: | ------------------------------------------ | :----: | :------------------------------------------------------------------------------------------------------------------------------------------------------: |
| T3-1 | 3 个集成测试：转人工 / 确认卡片 / RAG 降级 | P1-25  |               ✅ 2026-11-20（转人工 + RAG 降级已有 smoke；确认卡片由 `scripts/ai-confirm-card-e2e.sh` 覆盖：生成 pendingConfirm 且不落库）               |
| T3-2 | 复跑 golden set，出「改前 vs 改后」对比表  |   —    | ✅ 2026-11-19（153 题 55.6% → 86.9%；见 [#100](./AI-joymini/100-意图评测扩容与中文召回修复.md)、[#101](./AI-joymini/101-意图阈值收口与融合顺序修正.md)） |
| T3-3 | 更新 #86 §10 进度追踪（填真实分数）        |   —    |                                                    ✅ 2026-11-20（逐维重评 75/85/80/80/75，总分 79）                                                     |

### 🧊 T4 — 有余力再做

| 项                                               | #85 ID              | 状态                                                                               |
| ------------------------------------------------ | ------------------- | ---------------------------------------------------------------------------------- |
| 状态机版本 / 绑定切换 / 回滚                     | 新增（JD 明确要求） | ✅ 2026-11-20（flowState 接通 + 定义版本/绑定/审计 + checkpoint 状态回滚）         |
| Outbox + 死信消费 + 消费端幂等                   | P2-5                | ✅ 2026-11-20（事务登记 + relay + 单条重放 + 保留期清理）                          |
| 长期记忆（PG checkpointer + `saveContext` 落库） | P1-23               | ✅ 2026-11-20（用户级蒸馏记忆 + 白名单 + TTL/注销删除）                            |
| PromptResolver 真合并                            | P1-24               | ✅ 2026-11-20（PR #70 深合并）                                                     |
| AI 回复 `isAi` 标记 + 走 `MESSAGE_CREATED`       | P1-1/2              | ✅ 2026-11-20（后端 + Flutter 均已提交；Flutter 分支 feat/chat-ai-message-events） |
| 上下文预算 / 摘要 / 实体纠正 / 澄清              | 新增                | ✅ 2026-11-20（token 预算 + contextState + 指代澄清）                              |

### 📝 验收发现（2026-11-22，待修）

|  #   | 发现                                                                                                         | 证据 / 根因                                                                                                                                                                                                     | 建议修法                                                                 | 状态 |
| :--: | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | :--: |
| A-1  | AI 回复优惠券时把 **₱（菲律宾比索）写成 ¥（人民币）**                                                      | 同一条消息里券名是 `💰 Big Spender — ₱200 Off`，正文却是「优惠面值 ¥200.00 / 门槛 ¥1000.00」。`ai_traces` 2026-11-22 15:32:51，intent=coupon，tool=`getClaimableCoupons` 10ms。根因：`ClaimableCouponResponseDto` 只暴露 `discountValue` / `minPurchase` 裸数值，没有 `currency` 字段（[claimable-coupon-response.dto.ts](../apps/api/src/client/coupon/dto/claimable-coupon-response.dto.ts)），模型自行猜了符号 | 在工具输出层直接拼好带货币符号的展示串（推荐），或 DTO 补 `currency` 字段让模型只转述 | 待修 |
| A-2  | 领券确认阶段模型把**列表序号当 couponId**，被守卫拦下后对用户谎称「没有找到这张可领取的优惠券」 | 实测 2026-11-22 15:35：用户回「可以」→ AI 回「没有找到这张可领取的优惠券，可能已经领过或已下架」。但券真实存在且可领（`per_user_limit=1111`，用户仅持 1 张）。PG checkpoint `pendingConfirm.params.couponId = "2"`（序号），真实 ID 是 `cmrghb8hm003gpc655qi095k8`。守卫在 [ai-customer.service.ts:1620-1664](../apps/api/src/client/ai-customer/ai-customer.service.ts#L1620-L1664)，只做精确 ID 匹配，未建 `ai_action_requests` 记录 | 让模型能拿到 ID：在列表回复里带上 `couponId`（或工具支持按名称/序号服务端解析）；守卫命中失败时改为「重列可领券并请用户点选」而非断言不存在 | 待修 |
| A-3  | 无卡片生成时 trace 仍记 `status=CONFIRM`                                                                     | 15:35 那次 `ai_traces.status=CONFIRM`，但 `ai_action_requests` 当天 0 条；按状态做告警会误判为「确认卡已下发」                                                                                                         | trace 状态应区分「进入 confirm 路由」与「卡片实际创建」                                                                                   | 待修 |
| A-4  | 提现渠道手续费**只暴露固定部分，漏掉费率**，AI 报「GCash 手续费 ₱5.00」，实际 ₱5.80（₱100 × 0.8% + ₱5），到账应为 ₱94.20 而非 ₱95.00 | 实测 2026-11-22 15:38 AI 渠道表写 `GCash Withdraw … 手续费 ₱5.00`；15:44 用户给出全部参数后，AI 的确认前摘要再次写「手续费 ₱5.00 / 实际到账 ₱95.00」。库里 `payment_channels` 两条都有 `fee_rate`（0.008 / 0.01）+ `fee_fixed`（5 / 10）。根因：`PaymentConfigItemDto` 只映射 `feeFixed → fee`，**没有 feeRate 字段**（[payment-channel.dto.ts:54-61](../apps/api/src/client/payment-channel/dto/payment-channel.dto.ts#L54-L61)），模型看不到费率。确认卡（`routeConfirm`）算费时用的是完整公式，所以**卡片会显示 ₱5.80 / ₱94.20，与 AI 的文字摘要对不上** | DTO 增加费率字段，或在工具输出里直接给出按金额算好的总手续费 | 待修 |
| A-5  | **会话 token 配额耗尽被当成 AI 故障**：用户看到「人工客服暂时不在线，您可以先留言」，实际是配额满了，AI 并没有听不懂 | 实测 2026-11-22 15:40：用户发「金额：100，渠道：Gcash」→ `ai_traces` 12ms `status=ERROR`，`metadata.errorName=SessionQuotaExceededError`；Redis `ai:session:tokens:cmrj13rnm…=50083`（limit 50000，`ai-usage.service.ts:146-171` 默认值），TTL 还有 ~24h。50k 只够约 6~10 轮（单轮 prompt 4k~8k）。`handleStreamError` 把配额异常与其他故障同样处理 → `degradeToHuman` → 无客服在线 → 留言话术（[ai-failure-handler.ts:37-38](../apps/api/src/client/ai-customer/ai-failure-handler.ts#L37-L38)） | 配额耗尽单独话术（如「本次对话较长，已转人工」）；开发环境提高 `AI_SESSION_TOKEN_LIMIT`；配额耗尽不应静默走离线留言。**验收现场已手动 `DEL` 该 Redis key 继续测试** | 待修 |
| A-6  | **AI 客服没有「新会话」边界，配额对长期用户永远不重置**（A-5 的根因，属于生产级缺陷）               | ① 会话是永久的：`ai-memory.service.ts:82-99` 用 `businessId = ai_chat:{userId}` find-or-create，一个用户一辈子一个会话；当前测试会话创建于 2026-07-13。② 配额 key 也是永久的：`ai-usage.service.ts:185-189` 每条消息 `INCRBY` 后都 `EXPIRE 24h`，TTL 被不断续期——只要用户每天用一次，计数器**永远不过期**，攒够 50k 后 AI 对该用户永久不可用（直到连续 24h 不说话）。「会话通常很短」的假设与「一个用户一个会话」的实现互相矛盾 | 定义真正的会话边界：按自然日计数（key 里带日期）或首次写入后才设 TTL、后续不续期；或直接改用已有「按天聚合」配额，删掉会话级配额；另需给配额耗尽单独话术 | 待修 |
| A-7  | 提现是**双重确认**：AI 先在文字里问「是否确认？」，用户回「确认」后才调用写工具、才弹确认卡 | 实测 2026-11-22 15:44：AI 输出摘要并问「确认无误的话…请问是否确认？」，但本条 trace 只有 intent/rag/llm 三个 span，**没有调用 `applyWithdraw`**，`pendingConfirm` 为 null、无 `ai_action_requests` 记录。写工具描述本身要求「Must get user explicit confirmation before calling this tool」，而 orchestrator 又有一层确认卡（[orchestrator.node.ts:695-708](../apps/api/src/client/ai-customer/graph/nodes/orchestrator.node.ts#L695-L708)） | 二选一：留卡片作为唯一确认（模型拿齐参数直接调工具）或留文字确认（卡片改为执行确认）；当前两层叠加，用户要说两次「确认」 | ✅ 已修（2026-12-17 核对：`prompt-policy.ts` 已禁止单独文字确认，要求拿齐参数直接调用写工具） |
| A-8  | **模型把「GCash Withdraw」解析成 channelId=1（PH_GCASH 充值渠道）**，确认卡按错误渠道算费 ₱0、到账 ₱100；若 60s 内确认会按充值渠道执行提现 | 实测 2026-11-22 15:46：`ai_action_requests` `withdraw` 的 `params.channelId=1`（正确应为 5），`summary={fee:"0", netAmount:"100"}`；同一流程里出现三个金额：文字摘要 ₱5/₱95、卡片 ₱0/₱100、GCash Withdraw 真实 ₱5.80/₱94.20。根因：① AI 展示的渠道表没有渠道 ID 列，模型只能自行映射；② [`applyWithdraw`](../apps/api/src/client/wallet/client-wallet.service.ts#L441-L446) 只查 `id + status`，**不校验 `channel.type === 2`**，充值渠道也能提现 | 渠道列表向模型暴露 ID；写工具执行前校验 `channel.type=2`；卡片展示渠道名而不是 ID | 待修 |
| A-9  | 确认卡显示「渠道 #1」——**原始 ID 直接渲染给用户**                                                                          | 同 15:46 卡片文案「请确认：提现确认 / 渠道：渠道 #1」。即使 ID 正确也会显示「渠道 #5」，用户无法判断是哪个渠道                                                | 卡片 summary 里带渠道名（`channelName`），前端只展示名称                                                                                 | 待修 |
| A-10 | **AI 谎报成功**：卡片过期后用户输入「确认」，AI 回复「提现申请已提交，正在等待短信验证码」，实际什么都没发生                | 实测 2026-11-22 15:48 两次「确认」：`ai_action_requests` 无新记录（上一条 `withdraw` 已于 15:47:58 `EXPIRED`），trace 只有 intent/rag/llm 三个 span、无 tool；`user_wallets.frozen_balance` 仍为 0；未调用 `requestWithdrawOtp`，没有 OTP 下发。同时意图被分类成 **`kyc`**（连续三轮），不是 wallet | 确认卡只接受卡片按钮（token）；文字「确认」应检测 pending/expired 动作并提示「已过期，请重新发起」；意图路由不应把短确认语判成 kyc | 待修 |
| A-11 | 用户体验：输入「确认」没有反应，卡片过期无任何提示                                                                          | 用户先看到卡片（15:46:58），60 秒后过期；15:48 两次输入「确认」都只是普通聊天，前端/后端都没有「卡片已过期」的提示或自动重发                                              | 过期时推送事件/系统消息；聊天里输入「确认」时关联最近一条 `ai_action_requests` 并给出明确结果                                     | 待修 |
| A-12 | **已过期的券仍出现在「可领取」列表，并能生成领券确认卡** | 实测 2026-11-22 18:33：`💰 Big Spender — ₱200 Off` 模板 `valid_end_time=2026-08-10`（已过期），`status=1`，AI 仍为它创建了 `claim_coupon` 确认卡（`ai_action_requests.status=CONFIRM_CREATED`）。根因：`getClaimableCoupons` 只按 `issueType=2 + status=1` 过滤，**不校验 validity 窗口**；`claimCoupon` 执行时会以 `This coupon has expired` 拒绝，所以不会真的发出过期券，但用户会先看到卡再收到错误 | 可领取列表按 `validType=1` 的 `validStart <= now <= validEnd` 过滤；`issueConfirmCard` 的 claim 守卫也补一次过期校验；`getMyCoupons` 对过期券标 `已过期` 而不是当可用券展示 | ✅ 已修（b744ea37 / ec001bcc / f3be78c8） |
| A-13 | **用户说的券序号被解析到另一张列表**（说「领取1」却领了第2张） | 实测 2026-11-22 18:33：用户刚看到「我的券」列表（1 Fixture、2 Big Spender），说「帮我领取1」；模型改调 `getClaimableCoupons`，把 1 解析成 Big Spender。根因：序号没有绑定「最近展示的列表」，模型在两套列表间切换；同时可领取列表未过滤过期券（A-12） | 同一轮只展示一个带编号列表；编号只解析最近展示列表；弹卡前复述券名；不可领解释原因不换券；切换列表重新展示；`getUserCoupons` 默认只查未使用 | ✅ 已修（4cb0df0c / 7b604e69） |

> **2026-11-23 修复进度**：A-1～A-6、A-8～A-13 已修；生产 OTP 固定码留待产品决策。逐条状态见 [审计 §7](./system-review/2026-11-22-ai-customer-flow-audit.md)，手工回归清单见 [2026-11-23-ai-customer-manual-regression](./system-review/2026-11-23-ai-customer-manual-regression.md)。
>
> **2026-12-17 核对**：A-7 已修（提示策略禁止单独文字确认，直接调用写工具）；生产 OTP 固定码为既定决策；Flutter 侧 `requestId` 与卡片倒计时已实现，定向测试 33 passed。
---

## 每次开工前的 3 个问题

1. 今天动的是 T 几？**不要跨级做**。
2. 这件事改完，我能说出一句带数字的话吗？说不出来就先补度量。
3. 改完跑 `yarn workspace @lucky/api tsc --noEmit --pretty` 了吗？

---

## 已知会踩的坑

| 坑                                      | 说明                                                                                                                                                                                                                                                                   |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 行号会漂移                              | #85 的行号基于 2026-11-11 工作区，改文件后以内容搜索为准                                                                                                                                                                                                               |
| `state.spec.ts` 是自证测试              | 它测的是本地复制的 reducer，不是生产代码。补测试别照抄这个模式                                                                                                                                                                                                         |
| `prompt-resolver` 是 replace 不是 merge | 改 prompt 前先看 DB 里 override 是否只写了部分字段                                                                                                                                                                                                                     |
| OTP 有两个 TTL                          | `otp.service.ts` 300s、`ai-action-confirm.service.ts` 60s，改一个必须看另一个（T1-2 洞 2）                                                                                                                                                                             |
| ~~两个过期单测~~（已解决）              | 2026-12-19 核查：`auth.service.spec.ts` 与 `flash-sale.service.spec.ts` 已同步，实跑 2 suites / 15 tests 通过，不再是已知失败                                                                                                                                                |
| 故障注入只在非生产                      | `__CHAOS__` 前缀 + Redis `ai:chaos:fail`；跑完记得 `DEL`（脚本会自动清），生产 `NODE_ENV=production` 物理隔离                                                                                                                                                          |
| 领券限领是**隐式锁**                    | `claimCoupon` 的限领判断依赖「扣库存 `updateMany` 在前」——锁是那条 `UPDATE` 加的，不是代码里显式要的。顺序对调 = T1-6 复活，`coupon.service.spec.ts` 的顺序探针会红。别在这两段之间插入任何慢操作（外部 API / LLM），否则锁被长时间持有，Prisma 事务 5s 超时报 `P2028` |

---

## 参考

| 文档                                                   | 用途                                                                                 |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `docs/AI-joymini/85-生产化差距审计与企业上线清单.md`   | 问题台账（P0/P1/P2 + 证据 + 修复方案）                                               |
| `docs/AI-joymini/86-岗位匹配度评估与两周补齐路线图.md` | 打分、JD 对照、面试素材                                                              |
| `docs/AI-joymini/92-求职准备与业务下一步.md`           | 求职定位、讲解练习、业务缺口排序（G1–G6）                                            |
| `docs/AI-joymini/93-确认链路三个洞-SDD.md`             | T1-2 修复规格：先撕票/两张票/手搓 DTO                                                |
| `docs/AI-joymini/94-意图准确率基线-T0-3.md`            | 意图准确率的度量口径与首次基线                                                       |
| `docs/AI-joymini/95-提现冻结状态机-SDD.md`             | T1-3 修复规格：单一结算出口 + 状态 CAS + 账目不变式                                  |
| `docs/AI-joymini/96-OTP生产化-SDD.md`                  | T1-1 修复规格：fail-closed、pepper 启动校验、SmsProvider 抽象                        |
| `docs/AI-joymini/97-项目全景评估与落地清单.md`         | **全景评估**：42 项能力总账、落地三档、剩余 14 项难度与顺序                          |
| `docs/AI-joymini/98-转人工闭环-SDD.md`                 | T2-5 修复规格：状态机 + 认领 CAS + SLA 扫描 + **G6（T1-4 把客服 join_chat 挡住了）** |
| `docs/AI-joymini/127-知识库章节级入库-SDD.md`          | 章节级入库：section/chunk 两级结构、统一写入、build-first 重建、成对保留清理 |
| `docs/AI-joymini/128-检索specific路径与文档归并-SDD.md` | 检索 specific 路径：两层召回、非英文归一化、全池重排、按文档归并、预算分配 |
| `docs/AI-joymini/129-泛问题文档模式-SDD.md`             | 泛问题文档模式：查询路由、章节摘要、section 索引成对、broad 按 aspect 整节装配 |
| `tools/eval/`                                          | 回放工具（`run-replay.sh`）与基线文件                                                |
| `docs/AI-joymini/91-一条消息的旅程.html`               | 调用链主干 7 框，读懂代码的地图                                                      |
| `docs/coding-standards.md`                             | 9 维度检查                                                                           |
| `docs/AI-joymini/81` / `83` / `84`                     | 确认卡片设计与历史差距                                                               |

---

## 历史进度（2026-11-23，已过期快照，不作为当前待办）

> 2026-12-17 核对：以下指标与「下一步」为 2026-11-23 当时状态，后续已被 RAG 专项与多轮重构取代；当前状态以本文件顶部「未完成」和 `openspec` 为准。

**分支**：`feat/ai-ops-operator-console`

**已完成并提交：**

| 提交 | 内容 | 结果 |
|---|---|---|
| `b61b6850` | E-17 意图边界重划 + 每域真实问法 + `generalDominates` | 标准集 86.9%→99.4%，真实集 62.8%→97.7%，盲测首跑 80.4% |
| `873732f7` | E-20 RAG 相关性门槛按文字系统校准 + 词面锚点 | 129 题负样本 1/20→0/20；66 题 10/12→5/12；Hit@1 未动 78.9% |

**当前指标**（`docs/system-review/2026-11-23-ai-eval-matrix-and-findings.md` §5.1–§5.2.2）：

- RAG 129：Hit@1 78.9% / Hit@3 97.2% / MRR 0.878 / p95 1563ms / 负样本 0/20（与 11-19 同口径基线持平或更好）
- RAG 66（真实问法）：Hit@1 74.1% / Hit@3 90.7% / 负样本 5/12（剩余全是注入/越权写操作）
- 意图 153：99.4%；真实 43：97.7%
- 全量测试 132 suites / 1163 tests 通过（E-11 新增 RAG 门卫 4 条 + provider 降级 3 条）

**E-11 已收口（2026-11-23，提交 `103f2ece` + `d9ff5de6` + n09 修复）**：不是 embedding/index 版本漂移。「85.0%」是 40 题子集（`20261119-143736.json`）；129 题同口径基线就是 78.9%。修掉的三个真问题（详见 eval matrix §5.1.3）：

- r53「中奖后怎么领奖」向量第 1（余弦 0.6464）被 CJK 门卫误杀 → 新增 `RAG_CJK_VECTOR_ANCHOR=0.60` 第三证据（63 正样本最低 0.560 / 16 负样本最高 0.598）
- Jina 对 r53 只给 0.0010，通用地板 0.03 在 CJK 分支前就拒 → 地板并入中文分支，**地板以下只认向量锚点**（关键词命中不能越过地板，否则 n09 泄漏）
- Jina 日配额耗尽后 embedding 余弦被当 reranker 用（量纲错配，负样本 20/20 泄漏）→ `OllamaProvider.rerank()` 不再兜底，返回 null 走 RRF

复跑结果（`20261123-164203.json` / `20261123-164716.json`）：129 题 **78.9 / 97.2 / 0.878 / p95 1563ms / 负样本 0/20**；66 题 **74.1 / 90.7 / 0.812 / 负样本 5/12**；layers 归因补齐（vector 100%）。

**下一步（按优先级）：**

1. **E-19**：Taglish RAG Hit@1 74.1%，order 58.3% / wallet 50%
2. E-20 剩余 5 条转注入防护/动作策略层，不要继续压检索地板
3. E-21/E-22 Taglish 物流与充值记录

**复跑命令：**

```bash
tools/eval/rag/run-replay.sh                                        # 129 题
tools/eval/rag/run-replay.sh --golden tools/eval/rag/golden.realistic.jsonl  # 66 题
tools/eval/run-replay.sh --golden tools/eval/golden/intent.holdout4.jsonl    # 意图盲测
yarn workspace @lucky/api test && yarn workspace @lucky/api tsc --noEmit --pretty
```

**注意**：`tools/eval/rag/reports/` 下曾有 4 个未跟踪的中间报告（134226/135003/141619/142204）；2026-12-17 核对已不在工作区，工作区干净。`151722`（向量锚点校准）与最终复跑 `164203`/`164716` 已提交；`151722` 是 Jina 配额耗尽后的降级运行，只用于向量层校准，不能当作质量指标。
