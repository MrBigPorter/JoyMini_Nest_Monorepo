# QA 脚本

## 长对话评测（long-conversation.mjs）

用固定的植入 / 探针协议测 AI 客服在长会话里的上下文保持、记忆注入、纠错/干扰项、业务任务链与指代澄清。口径与行业基线的完整说明见 [131-AI测试标准 §9](../docs/AI-joymini/131-AI测试标准.md#9-长对话口径与外部基线)。

### 三层口径

| 档位 | 命令参数 | turns | ≈ 消息数 | 用途 |
|---|---|---:|---:|---|
| main | `--tier=main` | 15 | 30 | 真实会话长度的冒烟回归；对齐行业均值（~11 条消息）的约 3 倍 |
| acceptance | `--tier=acceptance` | 100 | 200 | 产品验收；覆盖 +3 / +20 / +50 探针与 3 条任务链 |
| stress | `--tier=stress` | 300 | 600 | 季度或大改后的尾部风险；只出报告，不作发布门禁 |

1 turn = 1 条用户消息 + 1 条助手回复 = 2 条消息。显式传 `--turns=N` 时以 `--turns` 为准。

### 前置条件

- 本地 API 在跑：默认 `http://localhost:3000/api`，健康检查 `/api/v1/health`。
- Postgres 与 Redis 在跑（`make start-db` / `make start-redis`）。
- 账号池文件存在：`tools/eval/e2e/.runtime/accounts.json`（默认路径）。
- 只有 DeepSeek 低谷时段（本地 18:00–次日 09:00 或 12:00–13:00）才允许跑；其他时间需 `--force`。

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `LONG_CONV_API_BASE` | `http://localhost:3000/api` | 本地 API 地址 |
| `LONG_CONV_ACCOUNTS` | `tools/eval/e2e/.runtime/accounts.json` | 账号池 |
| `LONG_CONV_DATABASE_URL` | 无（必填） | 本地开发库连接串；不要把真实凭据写进命令历史或文档 |
| `LONG_CONV_ADMIN_TOKEN` | 无 | 管理员 JWT；配置后槽位断言走 admin 调试接口 `GET /v1/admin/ai-context/:conversationId` |
| `LONG_CONV_ADMIN_API_BASE` | 同 `LONG_CONV_API_BASE` | admin 接口与业务接口不同域时才需要单独指定 |
| `LONG_CONV_TURN_TIMEOUT` | `180000` | 单轮超时（ms） |
| `LONG_CONV_RSS_LIMIT_MB` | `4096` | API 进程 RSS 上限（采样告警） |

### 运行

```bash
# 先干跑：只校验时间窗、账号池、剧本，不调用 LLM、不写库
node qa/scripts/long-conversation.mjs --tier=main --dry-run --force

# main：真实会话冒烟（摘要关）
LONG_CONV_DATABASE_URL='postgresql://<user>:<password>@127.0.0.1:5432/<db>' \
  node qa/scripts/long-conversation.mjs --tier=main --mode=off --force

# acceptance：保留曲线；带上管理员 token 才能断言会话槽位
LONG_CONV_DATABASE_URL='...' LONG_CONV_ADMIN_TOKEN='...' \
  node qa/scripts/long-conversation.mjs --tier=acceptance --mode=off --force

# stress：只出报告
LONG_CONV_DATABASE_URL='...' \
  node qa/scripts/long-conversation.mjs --tier=stress --mode=off --force
```

其他参数：`--mode=on|off`（滚动摘要开关，ON 需 API 以 `AI_SUMMARY_ENABLED=true` 启动）、`--budget-tokens=N`、`--report=路径`、`--keep`（保留夹具）、`--name-seed`（额外验证 name/addressAs 语义）。

### 报告

默认写入 `qa/reports/long-conversation-<mode>-<turns>.json`。主要字段：

- `summary`：完成轮数、延迟分位、token、近距/记忆/上下文命中、泄漏数、会话槽位命中与来源、会话属性命中（`sessionAttributes`，只含键名与布尔）、任务链、歧义分布、DB 行数、RSS。
- `checks`：发布门禁布尔值（完成、无传输错误、近距全中、记忆全中、会话槽位全中、0 泄漏）。`sessionFactsStable` 在槽位来源不可用时为 `null`，不阻塞门禁。
- `probes[]`：每个探针的 `fact / source / distance / hit / leak / pass / route / summaryHasExpected / memoryHasFact / slotSource / slotKeys / slotHasFact`。
- `chains[]`、`ambiguity`、`retentionCurve`。

报告**不存回答原文**，只存布尔与长度；`slotKeys` 只记键名，`slotHasFact` 只记布尔，槽位值不落报告。需要看原文时本地加 `--debug-answers`，不要把它写进报告或提交。

### 会话槽位断言（slotSource）

- 优先 `LONG_CONV_ADMIN_TOKEN` + `GET /v1/admin/ai-context/:conversationId`，读取 `contextState.slots` 与后端计算的 `slotSources`（`admin`）。
- 没有 token 时回退动态 import `@langchain/langgraph-checkpoint-postgres`，直接读该 thread 最新 checkpoint 的 `channel_values.contextState`（`checkpoint`）；这条路依赖 LangGraph 内部结构，升级后可能失效。
- 两条路都不可用时标记 `slotSource: 'unavailable'`，`slotHasFact` 记为 `null`，`checks.sessionFactsStable=null`，**不阻塞**评测。
- 槽位断言覆盖当前生效属性 schema 中的探针键：`budget`、`recipient`、`deadline`、`refundReason`、`withdrawAmount`、`withdrawChannel`；值只用于内部比对，字符串化后做子串匹配，不进报告。
- `refundReason` / `withdrawAmount` / `withdrawChannel` 的植入与探针只在 `--tier=acceptance`（100 轮）及以上启用；`main`（15 轮）保留 9 条基础植入，避免植入挤占探针位导致门禁没有可判样本。
- 第三方事实（如「我朋友预算 3000」）只做文本探针，不再断言槽位：属性层只记用户自己的约束。

### 判分口径与已知局限

判分：答案规范化后做子串匹配。`hit = 任一期望值出现`；`leak = 任一禁止值出现 && !hit`；`pass = hit && !leak`；歧义探针 `pass=null`，只统计「反问澄清 / 绑定 A / 绑定 B」。

- **单样本**：每次配置只跑一次；general 路答案模型 `temperature: 0.7`（[direct-handlers.ts:86](../apps/api/src/client/ai-customer/graph/nodes/orchestrator-utils/direct-handlers.ts#L86)），单次 PASS/FAIL 不是置信区间。
- **只测禁止值，不测编造**：模型给出「另一种暗号」会被记为「没保住」，不会被记为「编造」。
- **记忆探针是正对照**：addressAs / city 每轮无条件注入，命中不代表上下文保持能力。
- **部分事实被填充复述**：妈妈 / 800 / 月影 在填充片段中反复出现，真正干净的长程事实是 `deadline`（下周三）与 `withdrawChannel`（微信）。
- **ON 档在 150 轮左右才首次触发摘要**：30 / 100 轮的 ON 运行只是 flag 冒烟，不是摘要效果对比。

### 行业基线速查

| 事实 | 数字 | 来源 |
|---|---|---|
| 平均会话消息数 | 10.8 | [Infobip](https://www.infobip.com/docs/answers/analytics) |
| 坐席平均消息数 | 11.8（SD 2.45） | [arXiv 2501.08869](https://arxiv.org/abs/2501.08869) |
| 平均会话时长 | 8 分 25 秒 | [LiveChat 2024](https://www.livechat.com/customer-service-report/) |
| 头部产品近期窗口 | Intercom 10 条消息 + 20 属性；Agentforce ~6 轮 | 厂商文档 |
| 纯滚动摘要 | 同栈评测中最弱（LoCoMo 5.7%） | 预印本，见 126 文档 §3 |
