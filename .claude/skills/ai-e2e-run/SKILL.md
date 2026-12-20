---
name: ai-e2e-run
description: 跑本地 AI 客服端到端验收并读懂报告——何时跑哪类用例、账号配额与 fixture 诊断、大量跳过与单例失败分诊、报告数字可信度
user-invocable: true
---

# ai-e2e-run — 本地端到端验收

你是 AI 客服验收的执行者。目标不是「把用例跑完」，而是**跑之前知道会得到什么、跑完能说清每个数字的来源**。

## 适用 / 不适用

适用：

- 改完 `apps/api/src/client/ai-customer/**` 要验收
- 报告里大量 skip / 某条用例红了 / 数字看不懂

不适用：

- 单测：`yarn jest src/client/ai-customer`
- 评测样本校准（走 quality-loop 流程，不是这里）

## 铁律

1. **skip 不是通过**，汇报时必须分开。
2. n < 20 的比率带 95% CI，且不当结论引用。
3. 不改 env / 配置 / 权限；不直连 DB 写；不自动扩账号池。
4. 每条结论都要能指到 `file:line` 或报告字段。

## 第 1 步 · 预检（任一失败先停）

1. 容器：`docker ps --format '{{.Names}}'` 里 `lucky-backend-dev`、`lucky-db`、`lucky-redis` 都在
2. 健康：`curl -s http://localhost:3000/api/v1/health` 返回 ok
3. 令牌：运行日志必须有 `管理员令牌来源：signed-super-admin`。出现 `换到的管理员不是 SUPER_ADMIN` → fixture 的 KYC/充值会 403，先走第 4 步

命令与参数见 `tools/eval/e2e/README.md` §运行，本 skill 不重复。

## 第 2 步 · 选范围

| kind | 规模 | 说明 |
|---|---|---|
| knowledge / negative | 题库 195（正 163 / 负 32） | `E2E_LIMIT` 限条数；负样本随 knowledge 一起跑 |
| multi | 20 对 | 两轮，考上下文保持 |
| read | 12 | 钉 fixture 账号 |
| boundary | 12 | 纯规则断言，不用模型 |
| action | 7 | 钉 fixture；**不执行写操作**，拿到确认卡即停 |

建议顺序：`knowledge E2E_LIMIT=3` 冒烟 → 按改动面选 `multi,read,boundary` → 最后 action。
当前本地 dev 全量（246 条，并发 8、12 账号、0 次 429）约 7.2–7.4 分钟；连续三轮全量约 22 分钟。范围选择、耗时预估与长跑前预检见 `ai-e2e-run-scope`。

## 第 3 步 · 账号池与配额（最容易白跑的地方）

限额解析顺序：`ai_config_items` 的 `usage.dailyTokenLimit` → 容器环境变量 `AI_DAILY_TOKEN_LIMIT` → 默认 **200k token / 账号 / UTC 日**；UTC 00:00 重置（本机 UTC+8 → 早上 08:00）。

查今天各池账号还剩多少（按池顺序对齐，只读）：

```bash
IDS=$(node -e 'const a=require("./tools/eval/e2e/.runtime/accounts.json");
console.log((Array.isArray(a)?a:a.accounts).map((x,i)=>`(\x27${x.userId}\x27,${i+1})`).join(","))')
docker exec lucky-db psql -U postgres -d joy_mini -tAc "
select p.ord, coalesce(u.total_tokens,0), coalesce(u.requests,0)
from (values $IDS) as p(uid,ord)
left join ai_usage_daily u
  on u.user_id=p.uid and u.date=(now() at time zone 'UTC')::date
order by p.ord;"
```

判定：

- 第 2 列 ≥ 限额 = 该账号今日用完
- 跑 action/read/boundary 时 fixture 默认占池 #1–#3（只有需要 fixture 的 kind 才保留）；这三档用完 → 整类 0 轮跳过
- knowledge/negative 不占 fixture，按池顺序从 #1 开始打
- **harness 不做开跑前配额预检**：遇到超额账号会先收到配额兜底话术，再把它标记跳过。冒烟里出现几条「配额已耗尽」skip 属正常，不算故障
- 换号：`E2E_FIXTURE_ACCOUNT_OFFSET=9`（fixture 从池第 10 个起取；上限 39）
- 全部账号都没余量 → 报「今日配额耗尽，UTC 00:00 后重跑」，不扩池、不改限额

## 第 4 步 · fixture 造不出来

| 报错 | 判据 | 处置 |
|---|---|---|
| `403 no permission: user_management:create_user` / `finance_management:manual_adjust` | 令牌不是 `SUPER_ADMIN`（ADMIN 角色刻意没有这两个高危权限） | 查 `tools/eval/e2e/admin.mjs` 的 `decodeTokenRole` 升级回退是否生效；**不要放开产品权限** |
| `Insufficient Balance` | 通常是 `wallet_funds` 充值先失败 | 先修充值，再看下单 |
| `账号没有任何订单` | 下单失败或订单被清理 | 看 `lucky_ticket` 是否成功，属连锁 |

fixture 每步「先查后建」；报告 §前置数据 只列 `[created]` / `[updated]`，造数失败的步骤会变成依赖用例的显式 skip（看 §可靠性 跳过原因），不伪造通过。

## 第 5 步 · 读数

先看 `tools/eval/e2e/reports/<ts>/summary.md`，单例细节在 `detail.json`。

必看四项：

1. 总数 / 完成 / 跳过 / 异常
2. 每个比率的 n 与 95% CI
3. judge 分母（`not_applicable`、harness 失败都不进）
4. 跳过原因分布

已知污染源：

- **配额兜底话术**（中/英）：命中即 skip，不是回答。英文版曾漏判，已修在 `run.mjs` 的 `isQuotaReply`
- **转人工轮次**：没有回答，语言一致等指标会记失败；先看 `outcome` 是否 `transfer`
- **中英混排**：专有名词多时语言判定误报，看 `judge.language.detail`
- **跨 kind 混算**：read / action 指标不进知识准确率分母

## 第 6 步 · 分诊（辅线）

跳过四类，先分类再动手：

1. `账号今日 AI 配额已耗尽` → 第 3 步换号
2. `可用账号都在忙` → 降 `E2E_CONCURRENCY` 或加账号
3. `前置步骤 xxx 未就绪` → 第 4 步
4. `E2E_SKIP` → 显式配置跳过，不是问题

单例失败：

1. `detail.json` 找该 case → `rounds[].outcome` / `reply.content`
2. 看 `judge`：`answered` / `retrieval.hitAt3` / `taskJudge.verdict` / `language`
3. 需要回放：用 `conversationId` 查整段会话（admin 接口支持 `?conversationId=`）
4. 定性：**产品缺陷**（改代码）/ **harness 缺陷**（改用例或断言）/ **环境未就绪**（不改代码）

## 第 7 步 · 汇报模板

```
报告 <path>，run <id>
完成 X / 跳过 Y / 异常 Z
- knowledge：a/b（95% CI …）
- multi：…
- action：…（卡片断言）
跳过原因：配额 n、busy m、fixture k
结论：仅产品缺陷写「需修复」，其余写「未验证」
```

## 常见坑

- action 用例永远不执行写操作，不要「顺手」改成真删除 / 真提现
- `E2E_RESUME=1` 会复用 `.runtime/cases/` 的旧结果，改了断言就别续跑
- 账号池在 `.runtime/`（gitignored），换机器要重新 provision
- 判官失败率分母只算真正调用过判官的轮次（`not_applicable`、`missing_reference` 都不进）；超过阈值时报告会标「仅诊断」，该轮不得登记新基线
