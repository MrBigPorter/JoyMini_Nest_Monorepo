---
name: ai-e2e-run-scope
description: 决定本地 AI 客服 e2e 验收跑哪一档最省时——单测、离线重判、定向 kind、文档子集、全量单轮、三轮基线；判断何时必须全量、何时跑三轮、耗时预估与长跑前预检
user-invocable: true
---

# ai-e2e-run-scope — e2e 跑法选择与省时

你是 AI 客服验收的调度者。先判断“这次改动需要证明什么”，再选最便宜、足够得出证据的档位；不默认全量，更不默认三轮。

## 触发

用户说「跑 e2e」「验证 AI 改动」「e2e 太慢」「要不要跑全量 / 三轮」「选什么范围」。

## 铁律

1. 能用便宜的证明，就不跑贵的：单测 → 离线重判 → 定向 kind → 受文档子集 → 全量单轮 → 三轮全量。
2. `subset`、`kinds` 子集、单轮都**不能 promote**；只有全量且有资格才可登记基线。
3. skip 不是通过；n < 20 的比率带 95% CI，不当结论引用。
4. 上游异常（402、rerank 降级、配额耗尽）时立刻停，不继续跑剩余轮次。
5. 不改生产 env / 限流 / 权限；不并行跑多轮全量（共享账号池与上游限流）。

## 档位选择（从便宜到贵）

| 场景 | 跑法 | 耗时量级 | 能否当基线 |
|---|---|---|---|
| 纯函数 / harness 逻辑 | `node --test tools/eval/e2e/*.test.mjs` | 秒级 | 否 |
| 后端逻辑 | `yarn jest ...` + `tsc --noEmit` | 秒级–1 分钟 | 否 |
| 只改判官 prompt / 指标口径，已有回答 | `node tools/eval/e2e/rejudge.mjs <detail.json>` | 离线，按题量 | 否（需对应全量 run） |
| 只改用户模拟器 / 确认卡 / 单个 action | `E2E_KINDS=action E2E_ACTIONS=<id>` | 秒–1 分钟 | 否 |
| 只改 read / boundary / multi | `E2E_KINDS=read,boundary` 或 `E2E_KINDS=multi` | 1–3 分钟 | 否 |
| 知识题冒烟 | `E2E_KINDS=knowledge E2E_LIMIT=3` | 数十秒 | 否 |
| 只改某几篇文档 / 知识库 | `E2E_SCOPE=subset E2E_DOC_IDS=... E2E_BASE_RUN_ID=...` | 取决于命中题数 | 否，仅诊断 |
| 要完整回归证据 | 全量单轮 `node tools/eval/e2e/run.mjs` | 当前环境 ~7.4 分钟 | 可（满足门禁时） |
| 登记新 metric/judge 基线 | 连续三轮全量，逐轮判有效 | ~22 分钟 | 是 |

常用命令：

```bash
# 冒烟
E2E_KINDS=knowledge,action E2E_LIMIT=3 E2E_ACTIONS=claim_coupon node tools/eval/e2e/run.mjs

# 单项 action / 类别
E2E_KINDS=action E2E_ACTIONS=update_address node tools/eval/e2e/run.mjs
E2E_KINDS=read,boundary node tools/eval/e2e/run.mjs

# 文档子集（需要一次全量 run id 做映射；新文档加 E2E_INCLUDE_NEGATIVES=1）
E2E_SCOPE=subset E2E_DOC_IDS="doc-a,doc-b" E2E_BASE_RUN_ID="$BASE_RUN_ID" \
  E2E_KINDS=knowledge,multi node tools/eval/e2e/run.mjs

# 离线重判（不重跑对话/检索）
node tools/eval/e2e/rejudge.mjs tools/eval/e2e/reports/<ts>/detail.json

# 续跑（仅版本与断言未变时）
E2E_RESUME=1 node tools/eval/e2e/run.mjs
```

## 全量 / 三轮硬条件

- 全量：`scope=full`、`status=COMPLETED`、版本链一致（dataset / judgeSpec / judgePrompt / metricSpec）、`judgeErrorRate <= 2%`、`judgeAgreement >= 95%`、知识指纹 `stable=true`、`pendingActivation` 为空、无 `rerank_unavailable`。
- 登记新基线：必须连续三轮全量均有效，且版本链完全相同；任何一轮 402 / rerank 降级 / 判官失败超阈值 / 配额跳过，整组作废，修好后从第一轮重跑。
- 旧 metric 基线不可与新版直接比较；报告表头版本不一致时只列不评。
- 判官/检索/回答链路有改动时，不能只用离线重判替代全量，因为旧回答未经过新链路。

## 长跑前 60 秒预检（避免白跑 20 分钟）

1. `lucky-backend-dev`、`lucky-db`、`lucky-redis` 都在，`GET /api/v1/health` 200；改了后端代码先 `docker restart lucky-backend-dev`。
2. 日志令牌来源为 `signed-super-admin`，否则 fixture 会 403。
3. 模型余额：DeepSeek 余额足够（chat/judge/用户模拟共用，402 会让整轮仅诊断）。
4. Jina 本地上限：`GET /api/v1/admin/blog/ai/status` 看 providers 里的 `dailyTokens / dailyLimit / blocked`；三轮约需 10M tokens，余量不足先停，否则 rerank 落到未配置 RERANK_BASE_URL 的 Ollama → `rerank_unavailable` → 准确率崩（历史跌到 77%）。
5. 账号配额：本地 e2e 已通过 admin 配置 `usage.dailyTokenLimit=0` 关闭每日配额时可直接跑；不确定先查池余量。
6. 跑三轮时逐轮看 `summary.md`；第一轮异常就停，不要连跑三轮。

## 耗时参考（2026-12-17 本地 dev，并发 8 / 12 账号 / 0 次 429）

- 全量单轮 **7.2–7.4 分钟**（246 条：knowledge 163 累计占 ~60%，单条约 10s；multi 单条约 23s；action 单条约 16s；read/boundary 约 13s）。
- 三轮全量约 **22 分钟**。定向冒烟通常 1–2 分钟内。
- 当前 12 账号含 3 个 fixture 预留，可用并发约 8–9；没必要降低并发。

## 并发怎么做

- **单轮内部本来就并发**：`E2E_CONCURRENCY=8`，用例走 worker 池；单条用例的多次判官也是并行（`Promise.all`），实测 1282 请求 429=0、重试=0。
- **不要并行开多个 `run.mjs`**：共用 `.runtime/accounts.json`、账号池与 fixture 业务数据，同账号/同 fixture 会冲突（429、skip、数据串扰）；上游配额也共享，报告难以归因，基线连续性作废。
- **账号池是并发上限**：12 账号含 3 个 fixture 预留，非 fixture 可用并发约 8–9；并发超过上限只会排队等账号（表现 `可用账号都在忙`），不会提速。
- **想提速只在单进程内调**：同时调大 `E2E_ACCOUNT_COUNT`（≤40）与 `E2E_CONCURRENCY`，保持 `E2E_FIXTURE_ACCOUNTS=3`。先跑小规模验证（如 `E2E_KINDS=knowledge E2E_LIMIT=20` 或 `E2E_KINDS=read,boundary`），确认 **429=0、无 fixture 冲突/异常新增**，再跑全量。
- **基线三轮必须串行**：一轮跑完并确认有效再开下一轮；任何并行或残轮都不计入连续三轮。

## 汇报口径

- 先写跑的是哪一档（full / subset / kinds / 轮数），单列跳过与异常。
- 子集或定向结果只能写「未验证」或「仅诊断」，不能写「通过基线」。
- 附版本链、judgeErrorRate、rerank 状态；基线对比用四列表：指标 / 基线 / 最新 / 变化。

## 红旗

- 「改了 prompt，直接跑三轮全量」→ 先离线重判或定向上限验证。
- 「subset 通过就 promote」→ 不可，`scope=subset` 会被拒。
- 「上一轮坏了，下一轮已经在跑」→ 停；残轮不能拼连续三轮。
- 「先跑着再说」→ 没查余额/Jina/后端重载会白跑。
- 「拿 metric 4 基线和新 metric 直接比」→ 版本不同，不可比。
