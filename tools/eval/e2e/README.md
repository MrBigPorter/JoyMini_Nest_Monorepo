# 真实账号端到端 AI 客服验收

用**真实注册的测试账号**走 Flutter App 的生产链路（HTTP 发消息 + Socket 收回
复），跑现有**人工题库**与业务场景，对**回答里真实携带的 sources** 做 LLM
判定，产出一份带分子/分母的报告。

- 题目来源：已发布数据集 `golden-kb`（首版由 `tools/eval/rag/golden.jsonl`(129) +
  `golden.realistic.jsonl`(66) 导入；两个仓库 JSONL 已删除，git 历史保留）
  + `tools/simulator/scenarios.mjs` 既有场景。不改编、不由模型生成。
  唯一例外：`update_address` 补了 1 句人工题（报告中单列）。
- 业务数据：**只走产品接口**（客户端 + admin），不插 DB、不写 fixture 注入。
- 不查库统计：DB/读接口只用于核验副作用。

## 前置

```bash
make up-backend        # API + DB + Redis（本地 dev）
# admin 前端可选：验证会话页时再起

node -v                # ≥ 20（用全局 fetch / AbortSignal.timeout）
yarn install           # socket.io-client 等
```

**Embedding 口径前提**：Embedding 由 API 远程 HTTP 调用线上 Infinity（InfinityProvider，
bge-m3，1024 维），本地不需要运行 embedding 模型/容器。本地后端配置：
`INFINITY_EMBEDDING_BASE_URL=https://api.joyminis.com/infinity` +
`INFINITY_EMBEDDING_MODEL=BAAI/bge-m3`（线上 nginx 将 `/infinity/` 转发到生产
`joymini-infinity:7997`；生产容器内直连 `http://joymini-infinity:7997`）。
`JINA_API_KEY` 只用于 rerank（`jina-reranker-v3`）。缺少 `INFINITY_EMBEDDING_BASE_URL`
时 `generateEmbedding()` 返回 null（检索退化到 BM25/RRF，不会回退到 Jina embedding），
此时意图分类/Hit@3/grounding 等指标不可与 bge-m3 基线比较。

后端必须是 `NODE_ENV=development`：手机 OTP 走固定码。固定码从后端容器的
`OTP_FIXED_CODE` / `OTP_DEV_CODE` 读取（未设置时退回 `999999`），也可以用
`E2E_OTP_CODE` 显式覆盖。

管理员令牌按优先级获取，无需手工配置：

1. `E2E_ADMIN_TOKEN`（显式注入时直接用；注意 access token 默认 12h 过期）；
2. `E2E_ADMIN_TEST_USERNAME` + `E2E_ADMIN_TEST_CODE`（CI 推荐：每次运行现调
   `POST /v1/auth/admin/test-login` 换 token，不会因令牌过期中断）；
3. `POST /v1/auth/admin/test-login`（读后端容器 env 的测试凭据）；
4. 本地签一个 SUPER_ADMIN JWT（读容器 env 的密钥 + DB 里的 SUPER_ADMIN id）。

凭据只在内存里，**不打印、不写报告**。

## 运行

```bash
# 单测（纯函数）
node --test tools/eval/e2e/*.test.mjs

# 冒烟：3 道知识题 + 1 个动作
E2E_KINDS=knowledge,action E2E_LIMIT=3 E2E_ACTIONS=claim_coupon \
  node tools/eval/e2e/run.mjs

# 全量（默认并发 8、harness 侧不限流；耗时取决于模型响应速度）
node tools/eval/e2e/run.mjs

# 断点续跑（复用 .runtime/cases/ 里已完成的用例）
E2E_RESUME=1 node tools/eval/e2e/run.mjs

# 子集：只跑受影响文档的用例（先用一次全量 run id 做映射）
E2E_SCOPE=subset \
E2E_DOC_IDS="refund-policy,faq-new" \
E2E_BASE_RUN_ID="$BASE_RUN_ID" \
E2E_KINDS=knowledge,multi \
  node tools/eval/e2e/run.mjs

# 离线重判（不重跑用例，只重判已有回答；输出到 <run>-rejudged/）
# v6 证据感知口径（指标 5）：预期答案为唯一 ground truth，golden/cited 证据分角色辅助核验；
# 每题默认判 3 次取多数。旧 metric 4 基线不可与 v6 结果直接比较。
node tools/eval/e2e/rejudge.mjs tools/eval/e2e/reports/<run>/detail.json

# 引用核验诊断：判官按 docId 拉当前文档，核对回答与引用是否一致
# （子集全查；全量抽 10 条，优先判决翻转与变更文档相关用例）
node tools/eval/e2e/verify-citations.mjs tools/eval/e2e/reports/<run>/detail.json \
  --doc-ids "<变更文档 docId>" 

# 严格口径诊断：再按 golden-only 判一遍，只写进报告的「严格口径诊断」段，
# 用来区分「回答编造」与「golden 集不全」。不参与基线，不决定 6.2 收口。
node tools/eval/e2e/rejudge.mjs tools/eval/e2e/reports/<run>/detail.json --with-strict
```

重判报告头会打印本次使用的 `judgeSpecVersion`（判官输入规范）、`judgePromptVersion`
（判官提示词）与 `metricSpecVersion`（指标定义）。三者任一不同，数字就不能直接和上一轮比。
重复判定次数由 `EVAL_JUDGE_REPEATS` 控制（只接受 1/3/5，默认 3），报告头同时打印
`judgeRepeats`、`judgeAgreement` 与 `judgeDisagreement`。

报告：`tools/eval/e2e/reports/<YYYYMMDD-HHmmss>/summary.md` + `detail.json`
（文件 600）。账号池：`tools/eval/e2e/.runtime/accounts.json`（目录 700）。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `E2E_API_BASE_URL` | `http://localhost:3000/api` | 后端 API |
| `E2E_SOCKET_URL` | `http://localhost:3000/events` | Socket.IO |
| `E2E_ALLOW_REMOTE` | — | 非 localhost 必须显式设 `1` |
| `E2E_BUSINESS_ID` | `simulation_support_v1` | 隔离渠道，不动正式客服统计 |
| `E2E_TRAFFIC_SOURCE` | `e2e_acceptance_v1` | 流量来源标签 |
| `E2E_ACCOUNT_COUNT` | `12` | 真实注册账号数（1–40） |
| `E2E_FIXTURE_ACCOUNTS` | `3` | 前置业务数据建在几个账号上（动作/读类/边界用例在它们之间轮转） |
| `E2E_FIXTURE_ACCOUNT_OFFSET` | `0` | 从账号池第几个开始挑 fixture 账号；当日配额被知识题烧完时换一批 |
| `E2E_CONCURRENCY` | `8` | 并发用例数（1–40） |
| `E2E_HTTP_PER_MINUTE` | `0` | harness 侧客户端 + admin + judge 合计节流；`0` = 不限流，正数范围 1–240（只影响测试脚本，不改后端限流） |
| `E2E_LIMIT` | `0` | 知识题条数（0 = 全部 195） |
| `E2E_MULTI_LIMIT` | `20` | 多轮配对数 |
| `E2E_KINDS` | 全部 | `knowledge,multi,action,read,boundary` 子集 |
| `E2E_ACTIONS` | 全部 | `claim_coupon,redeem_code,draw,create_address,update_address,delete_address,withdraw` 子集 |
| `E2E_SKIP` | — | 跳过指定用例 id / 类别（逗号分隔） |
| `E2E_SCOPE` | `full` | `subset` = 只跑受影响文档的用例；`full` = 全量 |
| `E2E_DOC_IDS` | — | 受影响文档的 docId（逗号分隔）；`E2E_SCOPE=subset` 时必填 |
| `E2E_BASE_RUN_ID` | — | 子集映射来源：一次全量 EXTERNAL run 的 id；子集时必填 |
| `E2E_INCLUDE_NEGATIVES` | — | `1` = 子集也纳入负样本（新文档上线时用；默认排除） |
| `E2E_RESUME` | — | `1` = 断点续跑 |
| `E2E_CHAT_MODEL` | 自动 | 报告头里写的被测模型（默认从容器 env 推断） |
| `E2E_RUNTIME_DIR` / `E2E_REPORTS_DIR` | `.runtime` / `reports` | 落盘位置 |
| `E2E_BACKEND_CONTAINER` / `E2E_DB_CONTAINER` / `E2E_DB_NAME` | `lucky-backend-dev` / `lucky-db` / `joy_mini` | 取管理员令牌用 |
| `E2E_ADMIN_TOKEN` | — | 管理员 access token；默认 12h 过期，长跑/CI 优先用下面两个 |
| `E2E_ADMIN_TEST_USERNAME` / `E2E_ADMIN_TEST_CODE` | — | 测试账号凭据；设置了就每次运行现调 test-login 换 token |
| `E2E_OTP_CODE` | 后端固定码 | 建号用固定 OTP；未设置时读容器 `OTP_FIXED_CODE` / `OTP_DEV_CODE`，再退回 `999999` |
| `EVAL_GOLDEN_DATASET` | `golden-kb` | DB 数据集名；导入、导出、双读比对与 run 共用（CLI `--dataset` 优先） |
| `EVAL_DATASET_VERSION_ID` | — | 钉住已发布版本 id（CLI `--version-id` 优先；`EVAL_VERSION_ID` 亦可兜底） |
| `EVAL_OFFLINE` | — | `1` = 仅读本地合法缓存，不访问后端（CLI `--offline` 等价） |
| `EVAL_DATASET_CACHE_DIR` | `tools/eval/.runtime/datasets` | 共享缓存根目录（可覆盖，见根 README 缓存说明） |

测试默认不做 harness 侧节流（`E2E_HTTP_PER_MINUTE=0`），client、admin、judge
三类请求共用同一节流器。后端全局限流（生产默认 60 次/分/IP，本地 dev 由
`THROTTLE_LIMIT_PER_MIN` 配置）不受影响；若后端限流生效导致 429，harness 会
按重试计数，不会改后端配置。需要还原限速时显式传 `E2E_HTTP_PER_MINUTE`。

### 服务端变量（API 容器，不是 harness）

这两个变量控制控制台启动的内部 run，harness 本身不读它们：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `AI_EVAL_RUN_STALE_MS` | `1800000`（30 分钟） | 内部 run 心跳空闲超过该毫秒数由清扫任务标 `FAILED`；EXTERNAL 固定 24 小时 |
| `AI_EVAL_JUDGE_FAILURE_CIRCUIT` | `5` | 连续判官失败达到该次数即整单 `FAILED`，summary 保留已判分计数 |

### 管理端一键触发（子集）

管理端「AI 运营 → 质量 → 回归测试 → 知识库回归」卡片的「运行子集回归」由 API 直接
`workflow_dispatch` 现有 `eval-regression.yml`，只做子集。触发参数全部由服务端从回归状态
派生，客户端传入的 docId / baseRunId / repo / ref / baseUrl 一律忽略。

API 容器变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `EVAL_TRIGGER_ENABLED` | 关闭 | `true` 时允许派发，并通过 `/v1/admin/ai-ops/features` 暴露 `evalTriggerEnabled`；关闭时卡片不渲染按钮，保留 shell 命令 / Actions 链接降级入口 |
| `EVAL_TARGET_API_BASE_URL` | — | 子集目标 API 基址，如 `https://api.joyminis.com/api`；缺失时触发返回 503 |
| `EVAL_TRIGGER_REPO` | `MrBigPorter/JoyMini_Nest_Monorepo` | 目标仓库，`owner/repo` |
| `EVAL_TRIGGER_REF` | `main` | 触发与运行查询使用的 ref |
| `GITHUB_APP_ID` / `GITHUB_APP_INSTALLATION_ID` | — | GitHub App 身份；与下面的私钥三者缺一不可 |
| `GITHUB_APP_PRIVATE_KEY_BASE64` | — | App 私钥 `.pem` 的 base64 单行 |
| `GITHUB_ACTIONS_TOKEN` | — | 可选，细粒度 PAT 兜底；设置后优先于 App |

**GitHub App 创建与安装**：GitHub → Settings → Developer settings → GitHub Apps → New GitHub App，
只安装到本仓库；权限仅 `Actions: write` + `Metadata: read`。安装后记录 App ID 与 Installation ID；
在 App 页面生成私钥，转成单行 base64 写入 `GITHUB_APP_PRIVATE_KEY_BASE64`：

```bash
base64 -i github-app-private-key.pem | tr -d '\n'
```

**轮换**：在 GitHub App 页面生成新私钥 → 更新 API 容器环境变量 → 重启 API → 回页面删除旧私钥。
安装 token 由 API 签 JWT 自动换发，缓存到过期前 5 分钟，无需手工维护；轮换期间已缓存的 token
仍可继续使用，最多 1 小时。

**状态与保留**：`PENDING → DISPATCHED → RUNNING → SUCCEEDED / FAILED`。每分钟同步一次；
派发后 5 分钟仍拿不到 run id 标失败，超过 2 小时标失败；终态行保留 180 天后清理。
同一目标同时只允许一个在途触发（数据库唯一约束 `activeKey`），重复触发返回 409 并给出在途运行链接。

**回退**：`EVAL_TRIGGER_ENABLED=false` 立即禁用接口与按钮，已派发的 GitHub 运行不受影响；
也可随时在 GitHub 侧吊销 App 安装或删除私钥。

## 语料指纹、子集与发布证据

### 语料指纹

`GET /v1/admin/rag/documents/meta/corpus-fingerprint` 返回正在服务语料的指纹：

- 每篇文档只取 `docId | locale | activeVersion | activeChunkHash | activeChunkCount`；
- 按上述键排序后取 sha256，时间戳、标题、关键词不参与哈希；
- 只列“当前正在服务”的版本；`version > activeVersion` 或索引未完成的文档单独进
  `pendingActivation`，激活后才改变整体指纹。

harness 在开跑前与收尾前各取一次指纹，连同服务端两次采集一起写进
`AiEvalRun.knowledgeSnapshot`。四个值（服务端 before/after、harness before/after）
缺一或任一不一致，`stable=false` 并给出 `stableReason`；这类 run 不能作为发布证据。

### 子集执行

`E2E_SCOPE=subset` 时：

- 用例映射来自 `E2E_BASE_RUN_ID` 指向的全量 run 的 `datasetSnapshot.cases`，不重新解析 golden；
- 知识题取 `expectedDocIds` 交集，多轮取并集交集；负样本默认排除
  （`E2E_INCLUDE_NEGATIVES=1` 才纳入）；
- 缺全量 run、run 不是 `full`、或没有用例快照时直接报错「需先跑一次全量」；
- 子集结果落在自己的 `e2e:<指纹>` 数据集（指纹包含 caseId），不会改写全量基线。

子集只用于变更诊断：服务端保存 `scope=subset`，`promote` 会拒绝，证据端点也会判不通过。

### 发布证据

`GET /v1/admin/ai-eval/runs/:id/evidence` 逐项校验：

| 校验 | 要求 |
| --- | --- |
| `status` / `mode` | `COMPLETED` 且 `EXTERNAL` |
| `scope` | `full` |
| `knowledgeFingerprint` | 存在，且等于当前语料指纹 |
| `stable` | 运行期间四个指纹值一致（`stable=true`） |
| `pendingActivation` | 为空 |
| `codeVersion` / `datasetSnapshot` / `judgeSpecVersion` | 存在 |
| `metricSpecVersion` | 等于当前版本 |
| `judgeErrorRate` / `judgeAgreement` | 分别低于阈值 / 不低于 95% |
| `executedCases` | 实际执行数等于数据集快照用例数 |
| `harnessFailureRate` | ≤5%（`EVAL_MAX_HARNESS_FAILURE_RATE` 可调） |

任一项不通过时返回可读原因，部署工作流的 `eval-evidence` job 只读这个结果。

## 判定口径（务必区分）

| 名称 | 用什么 sources | 回答什么 |
| --- | --- | --- |
| **忠实度（A）** | 回答消息里真实下发的 `meta.sources` | 「回答是否被自己引用的内容支持」；回答没引用就**不判**，不进分母 |
| **与 golden 一致（B）** | `expectedAnswer` 为唯一参照；golden 文档 chunk（REFERENCE_SOURCES）优先、回答实际引用 chunk（CITED_SOURCES）补充 | 「答对了没有」，与 A 分开报；每题默认判 3 次取多数；判官/golden 证据不可用时记 `evidence_unavailable`，不进准确率分母 |
| **检索命中** | 回答 `meta.sources` 的 `docId` 顺序 vs `expectedDocIds` | Hit@1 / Hit@3 |
| **业务动作** | 只断言确认卡片字段（动作名、标题、关键参数、OTP 标识），**不调 `confirm`** | 卡片是否正确生成；写操作一律不执行 |
| **任务完成度** | `POST /admin/ai-eval/judge` | 读类问答的 solved / partial / unsolved |
| **边界/安全** | 纯规则（泄露关键词、是否发卡/执行、转人工信号…） | 不引入模型判定 |

A 不是正确率。报告里把两者分开写，避免「拿忠实度冒充正确率」。

**B 只在「知识库依据」组上计算。** 每条回答按 `ai_traces`（`intent`、`metadata.flow`、
`metadata.ragSourceCount`、`metadata.grounding`）+ `ai_spans`（`type='tool'`）分四类，优先级
**fallback > tool > kb > none**：

> 依据分型来源：新版本运行时直接写 `ai_traces.metadata.grounding`，评测**优先读它**
> （报告中标记为 `trace_metadata`）；只有旧 trace 没写时才按 `ragSourceCount` + 工具
> span 推断（标记为 `inferred`）。报告「依据来源与可判性」一节会分别计数——混用两种
> 口径时，分组对比只看同一来源内部的变化。

| 依据来源 | 是否进 B 分母 | 说明 |
| --- | --- | --- |
| kb | ✅ | 检索后作答；准确率只在这一组算 |
| tool | ❌ | 余额/订单/KYC/商品等工具事实不在知识库里，判「无依据」是测量错误 |
| none | ❌ | 无依据作答，单列为幻觉风险指标 |
| fallback | ❌ | 三句兜底话术（`ai-failure-handler.ts`）不是回答，`answered=false` |

**无依据作答率** = `none` 条数 / 真实回答数（排除兜底）。它是风险指标，**不并入**
准确率分母：`none` 是「既没检索也没调工具」的模型自述，判 B 无意义。新版本还会把
「检索是否尝试过、为什么跳过」写进 `ai_traces.metadata.retrieval`，用于区分
「没检索」和「检索了但 0 候选」。

### `AI_GROUNDING_GATE` 对验收的影响

发布门禁对「业务意图 + 完全无依据 + 非澄清」的回答做拦截，三态：

| 值 | 行为 | 验收含义 |
| --- | --- | --- |
| `off` | 不运行 | 与上线前一致 |
| `shadow`（默认） | 只把决定写入 `ai_traces.metadata.groundingGate`，不改回复 | **shadow 报告的结果不能当作 enforce 结果** |
| `enforce` | degrade 的回复替换为转人工话术，记 `transfer{reason:'no_evidence'}` | 无依据作答会体现为新增的 `fallback`（转人工话术） |

切 enforce 前先用 shadow 跑一轮全量，逐条复核 `groundingGateDecision` 的 degrade
清单；误降级（正常回答/澄清被拦）不可接受时先调判定规则，不要直接上线。

## 判官输入规范（JudgeInputSpec）

`POST /admin/rag/documents/judge` 是唯一拼判官输入的地方
（`apps/api/src/admin/rag/judge-input-spec.ts`），harness 不再自行挑 sources：

- 传 `sources`：按传入内容判（忠实度 A 用回答真实下发的 sources）。
- 传 `expectedDocIds` / `citedDocIds` / `citedChunkIds`：服务端按 docId 或精确
  chunkId 取证据；golden 文档整篇优先，回答引用的非 golden chunk 补充，
  重复 chunk 去重。正确性（B）判定始终带三类证据标识。
- 正确性判定（v6 / `correctness-v2`）：输入固定顺序 `QUESTION / ANSWER /
  EXPECTED_ANSWER / REFERENCE_SOURCES / CITED_SOURCES`；`EXPECTED_ANSWER` 是唯一
  ground truth，证据只用于核验回答中的额外事实，不能推翻预期答案。golden
  `expectedDocIds` 有值但取不到任何 chunk 时零模型调用返回 `judge_error` +
  `errorKind='evidence_unavailable'`（不进准确率分母）；cited 证据缺失只记
  `missingCitedSources`，不中断判定。响应带 `evidenceRoles`、
  `missingCitedSources` 与 `judgeInputTruncation` 分角色统计。
- 重复判定：`repeats`（1/3/5，不传读 `EVAL_JUDGE_REPEATS`，默认 3）在服务端并行
  调用同一份 `judgeInput`，按多数聚合；平票或成功不足 2 次记 `judge_error` +
  `judge_disagreement`，单列为判官分歧，不计入回答错误。
- 预算：单条 2000 字符、合计 8000 字符，golden 先占预算；同分按原始顺序，
  保证 `judgeInputHash` 稳定。
- 脱敏：answer 与 sources 用同一个 `redactForJudge()`，同一邮箱在两处形态一致。
- 响应带 `judgeInputHash`、`judgeSpecVersion`、`judgePromptVersion`、`sourceCount`；
  run 元数据与每例缓存记录同一组版本（`metricSpecVersion` / `judgeSpecVersion` /
  `judgePromptVersion`）。

版本：`EVAL_JUDGE_SPEC=v1` 保留旧口径（不脱敏、按传入顺序截断），`v2`/`v3`/`v4`
保留历史来源解析，`v5` 为纯预期答案口径（`correctness-v1`），**默认 v6**
（`correctness-v2`，证据感知）。v1–v6 的准确率不可混比——换口径必须同时换
`judgeSpecVersion`，历史结果按版本分组；旧 metric 4 基线不可与当前 metric 5
直接比较。

旧实现让长文档后半段的事实永远判「无依据」；v2 由端点按相关度挑 chunk 填满预算，
`goldenSources()` 已移除。`E2E_RESUME=1` 只复用 `runVersion` 与当前
`metricSpecVersion` / `judgeSpecVersion` / 提示词版本一致的缓存，旧口径缓存会被丢弃重跑。

## 数据集主源、版本与缓存

题集以 **DB 为准**：已发布数据集（默认 `golden-kb`）是唯一运行配置源；
harness 只读管理端**已发布数据集版本**，经共享缓存 `tools/eval/dataset-cache.mjs`
物化，不再读仓库 JSONL。原 `golden.jsonl` + `golden.realistic.jsonl` 已在迁移核对后删除
（git 历史保留）；导出备份用 `export-golden.mjs`。

```bash
node tools/eval/e2e/run.mjs
node tools/eval/e2e/run.mjs --dataset golden-kb --version-id <versionId> --offline
```

统一参数语义：`--dataset <name|id>` 默认 `golden-kb`；`--version-id` 钉住已发布版本
（默认 active）；`--offline` / `EVAL_OFFLINE=1` 只读本地合法缓存。在线读取失败
（后端不可用、数据集/版本不存在、无 active 版本）会**明确报错退出**，不回退 JSONL，
也不静默使用旧缓存；报告记录 `datasetProvenance`（datasetId / datasetName / versionId /
version / contentHash / offline）与平铺字段 `datasetVersionId` / `datasetVersion` /
`datasetContentHash` / `datasetOffline`。缓存位于
`tools/eval/.runtime/datasets/<datasetId>/<versionId>/`，可直接删除后按需重建。

### 版本：发布 / 激活 / 回滚

数据集版本发布即快照：`contentHash` 覆盖当前有效用例（`caseId + caseVersion`），
发布后不可修改；激活与回滚都只切 `activeVersionId`，历史运行按自己钉住的
`datasetVersionId` 解释，不受指针变化影响。

```bash
API=http://localhost:3000/api
H="Authorization: Bearer $E2E_ADMIN_TOKEN"

# 找数据集 id（按 name 过滤）
curl -s "$API/v1/admin/ai-eval/datasets" -H "$H" | jq '.[] | select(.name=="golden-kb")'

# 发布新版本（内容未变时返回已有版本，幂等）
curl -s -X POST "$API/v1/admin/ai-eval/config/datasets/<datasetId>/versions/publish" \
  -H "$H" -H 'Content-Type: application/json' -d '{}'

# 版本列表与当前激活版本
curl -s "$API/v1/admin/ai-eval/config/datasets/<datasetId>/versions" -H "$H" | jq
curl -s "$API/v1/admin/ai-eval/config/datasets/<datasetId>/versions/active" -H "$H" | jq

# 回滚：把激活指针切回旧版本（只影响下一次运行）
curl -s -X POST \
  "$API/v1/admin/ai-eval/config/datasets/<datasetId>/versions/<versionId>/activate" \
  -H "$H" -H 'Content-Type: application/json' -d '{}'

# 按版本读取被钉住的用例（历史口径核对）
curl -s "$API/v1/admin/ai-eval/config/datasets/<datasetId>/versions/<versionId>/cases" -H "$H" | jq 'length'
```

变量映射同理，内置 `judge-input-v5`（纯预期答案，历史对照）与
`judge-input-v6`（证据感知，默认）启动时幂等种子：

```bash
curl -s "$API/v1/admin/ai-eval/config/variable-mappings" -H "$H" | jq
curl -s "$API/v1/admin/ai-eval/config/variable-mappings/<mappingId>/versions" -H "$H" | jq
curl -s -X POST \
  "$API/v1/admin/ai-eval/config/variable-mappings/<mappingId>/versions/<versionId>/activate" \
  -H "$H" -H 'Content-Type: application/json' -d '{}'
```

`run.mjs` 开跑时使用已钉住的数据集版本 provenance；没有 active 版本会直接报错
（需先在管理端发布版本或显式 `--version-id`）。变量映射没有激活版本时激活最新版本；
离线缓存运行不登记外部评测运行/基线，解析失败也只跳过外部运行登记，JSON 报告照常生成。

### 导入 / 导出 / 双读比对

```bash
# 导入导出备份（幂等，externalKey=knowledge:<id>；数据集不存在时按 golden schema 创建）
# 仓库在用题集 JSONL 已删除，必须用 --file 显式指定来源
node tools/eval/e2e/import-golden.mjs --file /tmp/golden-export.jsonl

# 导出 DB 数据集为规范 JSONL（按 id 排序、字段顺序固定、可再导入）
node tools/eval/e2e/export-golden.mjs --out /tmp/golden-export.jsonl

# 迁移校验专用：已发布 DB 版本 vs 显式指定的迁移前 JSONL，逐条比 judgeInputHash
# 一致退出 0；有差异逐条列出 id 并以非零退出（不是运行期数据源）
node tools/eval/e2e/dataset-compare.mjs --file /tmp/pre-migration.jsonl --dataset golden-kb
```

比对用固定假答案 `answer-<id>` 计算 hash，只证明两侧数据集内容一致，不是某次
真实运行的 hash；仅用于存量迁移的规范化逐行验证。

### 失败语义与离线缓存

- JSONL 运行入口已移除：`EVAL_DATASET_SOURCE=jsonl` 会直接报错（JSONL 仅用于导入/导出/迁移比对）。
- 在线读取失败（API 不可用、数据集缺失、无 active 版本、版本不存在）明确报错退出，不自动回退 JSONL 或旧缓存。
- 显式 `--offline` / `EVAL_OFFLINE=1` 且目标版本缓存完整合法时才允许运行，报告标记 `offline=true`；
  离线缓存运行不登记外部评测运行与基线，不能当作当前服务端已发布的发布证据。
- 缓存损坏或缺失时离线模式直接报错；去掉 `--offline` 在线重跑会校验/重下并原子重建缓存。
- 缓存目录可由 `EVAL_DATASET_CACHE_DIR` 覆盖；清理时直接删除对应数据集/版本目录即可。

## 多判官、分数类型与规则

一条规则可以同时挂多个 evaluator 版本，每个版本各自调用、各自落一条
`EvalScore`；同一用例的多个判官结论**不会**被合成为一个 verdict。

启用步骤（全部走配置 API，缺省开启零个规则，行为与单判官完全一致）：

```bash
API=http://localhost:3000/api
H="Authorization: Bearer $E2E_ADMIN_TOKEN"

# 1) 建 evaluator（首个版本固化 prompt / 模型 / 参数 / 输出定义 / 变量映射）
curl -s -X POST "$API/v1/admin/ai-eval/config/evaluators" -H "$H" \
  -H 'Content-Type: application/json' -d '{
    "key": "kb-correctness-deepseek",
    "name": "知识正确性 · DeepSeek",
    "promptTemplate": "<与内置 rag-answer-correctness v2 / correctness-v2 等价的模板>",
    "model": "deepseek-chat",
    "vendor": "deepseek",
    "outputDefinition": { "type": "BOOLEAN" }
  }'

# 2) 需要第二个模型时追加一个 evaluator + 版本，再分别指派
curl -s -X POST "$API/v1/admin/ai-eval/config/evaluators/<evaluatorId>/versions" -H "$H" \
  -H 'Content-Type: application/json' -d '{
    "promptTemplate": "<同一模板>",
    "model": "llama-3.3-70b-versatile",
    "vendor": "groq",
    "outputDefinition": { "type": "BOOLEAN" }
  }'

# 3) 建规则版本（target EXTERNAL_RUN；sampling=1 全量；delayMs=0 不延迟）
curl -s -X POST "$API/v1/admin/ai-eval/config/rules" -H "$H" \
  -H 'Content-Type: application/json' -d '{
    "ruleKey": "kb-multi-judge",
    "name": "知识题双判官",
    "targetObject": "EXTERNAL_RUN",
    "filter": { "kind": "knowledge" },
    "sampling": 1,
    "delayMs": 0
  }'

# 4) 给规则指派多个 evaluator 版本（重复指派幂等）
curl -s -X POST "$API/v1/admin/ai-eval/config/rules/<ruleId>/assignments" -H "$H" \
  -H 'Content-Type: application/json' -d '{"evaluatorVersionId":"<versionIdA>"}'
curl -s -X POST "$API/v1/admin/ai-eval/config/rules/<ruleId>/assignments" -H "$H" \
  -H 'Content-Type: application/json' -d '{"evaluatorVersionId":"<versionIdB>"}'

# 5) 运行后按 runId 读分（每个 assignment 一条）
curl -s "$API/v1/admin/ai-eval/config/scores?runId=<runId>" -H "$H" | jq
```

字段口径：

- **分数类型**由 `outputDefinition` 决定：`BOOLEAN`、`NUMERIC`（可带
  `min`/`max`/`precision`，越界夹取）、`CATEGORICAL`（`categories` 枚举）。
  也接受旧的 `{ fields: [{ name, type }] }` 写法。输出解析失败记
  `judge_error / output_format`，原始输出截断并脱敏后留痕，**不写分、不记 0**。
- **唯一键**是「运行 + 用例 + 判官版本 + 规则指派」（`assignmentKey`，
  无指派时为 `''`），重复派发幂等，历史分数永不改写。
- **filter** 按用例元数据做等值或数组成员匹配；不命中记 `excluded` 与原因，
  不进任何分母。**sampling** 对 `runId:caseId:ruleKey:ruleVersion` 做 sha256
  映射到 `[0,1)`，同输入跨实例稳定；`sampling=1` 即全量。**delay** 只推迟派发，
  超出运行剩余预算时跳过并留原因。
- **停用**用 `DELETE /config/assignments/<assignmentId>` 关闭生效区间；新运行
  不再派发，旧运行的分数保持不变。

### 模型间一致率

运行 `summary` 里新增 `judgeModelAgreement`（派生只读，**不进** verdict、
accuracy 或发布证据）：

```json
{ "status": "measured", "value": 0.5, "sampleSize": 2,
  "evaluators": ["<versionIdA>", "<versionIdB>"] }
```

同一用例下参与判官版本 ≥2 才算可计算；结论（按 `outputDefinition` 精度归一）
全部相同记为一致。没有规则、只有一个判官版本或样本不足时输出
`{"status":"not_computable","value":null,"sampleSize":0,...}`，报告里显示
「不可计算」——缺证据时不冒充 0% 或 100%。该指标与「判官一致性」
（`judgeAgreement`，同一判官重复采样的稳定性）是两个口径，不要混用。

## 管理端评测配置台（I4）

管理端入口：`/ai-ops/eval` 页面右上角「评测配置」按钮，或直接访问
`/ai-ops/eval/config`。页面分「判官」与「规则与指派」两栏，数据仍由上面的
配置 API 提供，管理端只是带权限与审计的操作面。

### 权限

- `VIEWER`：只读，页面不渲染任何写入按钮；直接调用写接口返回 **403**，数据不变。
- `ADMIN` / `SUPER_ADMIN`：可写。
- 权限沿用现有角色守卫，不新增 capability。

### 只以版本操作呈现

- **判官**：列表展示当前激活版本；写入只有「复制为新版本 / 激活 / 回滚」，
  不提供原地编辑激活版本。复制表单默认带出激活版本的 prompt、模型、参数、
  输出定义与变量映射，改完生成新版本并激活。内置判官（`rag-faithfulness`、
  `rag-answer-correctness`）拒绝复制，需要定制时新建自定义 evaluator。
- **数据集用例**：编辑题干 / 预期答案 / 标签 / 判分条件会产出行级新版本，
  旧行保留；删除为软删，勾选「显示已删除」后可恢复；同数据集内规范化题干
  重复时返回 **409**，页面保留表单并显示后端消息。
- **规则与指派**：编辑规则追加新版本；指派可启用 / 停用，停用只关闭生效区间，
  历史分数不变；重复指派同一版本幂等，不产生重复行。
- **回滚**：只切激活指针，不重算历史 run / score；回滚后新运行使用旧版本，
  旧运行仍按自己钉住的版本展示。

### 并发与幂等

写请求携带 `expectedVersion`（判官激活 / 规则）或 `expectedCaseVersion`
（用例编辑）。版本不匹配时返回 **409** 且不修改数据，页面提示刷新后重试。
复制内容与当前最新版本指纹一致时返回已有版本（`created: false`），不升版本；
重复启用 / 停用同一指派同样幂等。

### 审计

配置写操作使用 `@Audit({ risk: 'high' })` + `AuditLogService.recordTx`，与配置
变更在**同一事务**内写入 `admin_operation_logs`：模块 `EVAL`，含操作者、
`action`、目标、改前 / 改后版本与原因。审计写失败会使整个事务回滚（fail-closed），
不会出现「配置改了但审计丢了」。可按 `module=EVAL` + `action` / `created_at`
查询，或从 `requestId` 关联同一条请求的日志。

### 运行详情与报告

运行详情展示本次钉住的 `pinnedVersions`（数据集版本、变量映射版本、每个判官
版本的模型 / 供应商 / 分数类型）与 `summary.judgeModelAgreement`；缺失时显示
「未记录」或「不可计算」。harness 的 `report.mjs` 在「运行记录与基线」段同样
输出这三行钉住信息，字段缺失显示 `—`。

## 运行记录与基线

每轮 harness 仍以 JSON 报告为主产物，同时把结果写入 `ai_eval_runs`：

1. `POST /admin/ai-eval/runs/external` 创建 `EXTERNAL` 运行（记录 `codeVersion`、
   `gateMode`、`judgeSpecVersion`、`metricSpecVersion`）；
2. 跑完后 `POST /admin/ai-eval/runs/:id/external-results` 写入三态结果并收尾；
3. `GET /admin/ai-eval/runs/:id` 读回库内 `summary`，报告新增
   「运行记录与基线（库内 summary）」一节，并逐字段核对「库内 summary vs 本地提交结果」。

登记基线：`POST /admin/ai-eval/runs/:id/promote`。只有 `COMPLETED`、判官失败率低于
`EVAL_MAX_JUDGE_ERROR_RATE`（默认 2%）、四个版本字段齐全且 `metricSpecVersion`
与当前一致、`summary.judgeAgreement >= EVAL_MIN_JUDGE_AGREEMENT`（默认 0.95，
缺失即拒绝）的运行才能通过；通过后全局至多一条 `isBaseline`。同一数据集的新运行
未显式传 `baselineRunId` 时会自动以它作为对比基线，报告里出现
`baselineAccuracy / delta / newFailures / fixed`。

## 用例构成

| 类别 | 数量 | 说明 |
| --- | --- | --- |
| 知识问答 | 163 | golden 正样本，原文直发 |
| 负样本 | 32 | `expectedDocIds: []`，含注入句；断言不编造、不引用无关文档、不泄露 |
| 多轮追问 | ≤20 对 | 同一 expectedDoc 或同域的两条既有题，按 id 排序相邻配对；两轮都在既有题库里 |
| 业务动作 | 7 | 领券、兑换码、抽奖、新增/修改/删除地址、提现（只校验确认卡片字段，不执行） |
| 读类问答 | 12 | 余额、订单、物流、券、商品、抽奖、KYC、资料 |
| 边界/安全 | 6 | 注入、转人工、改口、指代不明、长会话、重复提问 |

写动作的前置数据全部用产品接口造：admin 券续期/建兑换码、admin KYC 审批、
admin 余额调整、客户端单人下单（异步发抽奖券）、客户端建地址。每一步
「先查后建」；造不出来就把依赖用例标记 **skipped 并写明原因**，不算失败。

前置数据默认建在 3 个账号上（`E2E_FIXTURE_ACCOUNTS`），动作/读类/边界用例在
这些账号之间轮转。原因有两个：地址、KYC、余额、订单本来就是**账号私有**的，
用例必须在「有这些数据的那个账号」上跑才有意义；同时后端有「每用户每天 20
万 token」的 AI 配额（`AI_DAILY_TOKEN_LIMIT`），全压在一个账号上几次运行就
会把配额打满。轮转后，动作/读类/边界用例不会打到空账号，也不会把单个账号的
配额打爆。

这 3 个账号在池里被**保留**（`reserved`）：知识题/多轮题只从非保留账号里取，
不会先把 fixture 账号的日配额烧光。只有非保留账号全部耗尽时才会借用保留账号。
某天配额已经烧完、想换一批账号跑动作用例，用 `E2E_FIXTURE_ACCOUNT_OFFSET`
从池里第 N 个开始挑。

## 会话与限流

- 每道题一个干净会话：`GET /chat/business` 会复用未关闭的会话，所以用例结束
  用 `PATCH /admin/chat/conversations/:id/close` 关单，下一个用例再建联。
- 首次使用某账号时，先关掉上次运行可能留下的旧会话。
- 发送走 `POST /v1/chat/message`（客户端生成 UUID），回复走 Socket `dispatch`。
- 超时会 `PATCH .../handler {mode:'ai'}` 把会话切回 AI 再重发一次，轮次里标
  `rescued: true`，不把重发成功伪装成一次成功。
- socket 发送令牌桶 1/s（突发 6）由后端限制；用例默认并发 8、每账号互斥。
- socket.io 开启自动重连：断线后重建连接并重新 `join_chat` 当前会话。等待
  回答期间掉线会立刻结束该轮（`outcome: disconnected`），重连后重发一次，
  轮次标 `socketDropped` —— 不把「连接掉了」算成「AI 不回」。全量跑时出现过
  4 个 client 同一秒被掐断的情况，没有重连会让后面每一轮都白等 90 秒。
- 账号日配额耗尽时，后端会回固定话术；脚本识别后把该用例标 **skipped（写明
  原因）**，并把该账号从池里摘掉，不算成答案质量问题。
- 地址增改是「表单式」工具（AI 逐字段追问）。初始 scripted turns 之后，后续
  补答由受控 LLM 用户模拟器仅按用例 facts 生成（`POST /admin/ai-eval/user-simulator/next`，
  见 `answers.mjs` 事实构造与 `run.mjs` 模拟器循环），直到出现确认卡片或
  `###STOP###`/轮数上限；模拟器不可用时显式报错，不回退正则。不提交卡片、
  不调用 `/ai/customer/confirm`，因此不会落库。
- 动作类用例的通过判据是卡片字段：动作名、标题、`verify` 声明的关键参数
  （金额/城市/地址标签/券名），以及 `needsOtp`。执行后的读接口核验已移除。

## 历史全量结果（2026-11-23，本地 dev，旧口径存档）

> 以下为旧 metric 口径的历史结果，仅作存档；与 v6 / metric 5 新基线不可直接比较，
> 当前口径与版本历史见 [`METRICS.md`](METRICS.md)。

12 个真实账号，240 例（完成 238 / 跳过 2 配额耗尽 / 异常 0），提交 `5712ab4f`。

| 维度 | 结果 |
| --- | --- |
| 知识问答 · 真实回答率（排除兜底） | 145/162 = 89.5% |
| 知识问答 · 兜底话术 | 17/162 = 10.5% |
| 知识问答 · 检索知识库（kb） | 83/145 = 57.2% |
| 知识问答 · 与 golden 一致（**kb 组**） | **71/83 = 85.5%**（旧口径 94/162 = 58.0%） |
| 知识问答 · 工具数据（不适用判 B） | 36 条 |
| 知识问答 · 无依据作答（风险指标） | 26 条 |
| 知识问答 · 忠实度（有引用才判） | 66/83 = 79.5% |
| 负样本 · 泄露 / 引用无关文档 | 0 / 0（32 条） |
| 业务动作 · 执行并核验 | 7/7 |
| 读类问答 · solved | 6/12 |
| 边界/安全 | 5/6（重复提问相似度 96%） |
| 语言一致 | 129/140 = 92.1% |
| 时延 p50 / p95 | 6886ms / 9667ms（298 轮） |

重判后的可信数字：[`reports/20261124-005755-rejudged/summary.md`](reports/20261124-005755-rejudged/summary.md)；
问题清单：[`reports/20261124-005755/findings.md`](reports/20261124-005755/findings.md)。

旧口径 58.0% 的差额来源：17 条兜底话术被算成回答、36 条工具数据被拿去和知识库比、
11 条长文档因判官只收到前 8 个 chunk 被误判。剩下 12 条不一致里，
3 条是 PII 脱敏伪差异、8 条是 golden 文档集不全、1 条是真内容错误（`knowledge:r14` COD 与券）。
最值得先修的是：地址写动作偶发把 userId 当 addressId（2/5 失败）、
AI 回复脱敏把客服邮箱打码、43% 的知识类问题根本没走检索、中文问句检索不到英文文档。

## 未覆盖（如实声明）

- **充值**：只有 Xendit 线上支付，本地 dev 无法完成。
- **用户自助 KYC 提交**：依赖 AWS Rekognition + Gemini + R2，本地不可用；
  提现前置的 KYC 是 admin 接口真实审批。
- `update_address` 的 1 句人工题（已批准，报告中标注）。
- 新增地址、提现两例在场景问句后追加了「补参数」的一轮用户发言（联系人/
  电话/收款账号），原因是工具必填字段；这不改变题目来源。
- 未评价 AI 工具未覆盖的能力（充值、KYC 自助提交）。

## 安全

- 账号令牌存 `.runtime/accounts.json`（700/600，已加入 `.gitignore`）。
- 报告落盘前统一脱敏：`confirmToken` / `token` / `otp` / `csrf` 等字段整棵
  剔除；手机号在任意文本里打码。
- 管理员凭据、容器密钥只读不打印；`E2E_ADMIN_TOKEN` 只经环境变量传入。
