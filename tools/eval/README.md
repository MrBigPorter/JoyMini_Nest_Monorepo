# tools/eval — 评测入口与已发布数据集

> 设计说明：[docs/AI-joymini/94-意图准确率基线-T0-3.md](../../docs/AI-joymini/94-意图准确率基线-T0-3.md)
>
> 多轮评测契约（Phase 0）：见 [`conversation/README.md`](./conversation/README.md) 与 [`schema/`](./schema/)。
>
> 题库以管理端已发布数据集版本为唯一配置源；仓库 JSONL 只用于导入/导出与一次性迁移，不作为运行读取路径。


## 一条命令

```bash
# 前置：后端在跑（make up-backend 或 docker compose up -d db redis backend nginx）
tools/eval/run-replay.sh
```

它会在 `lucky-backend-dev` 容器里临时签一个只读 admin token（不打印、不落盘），
逐条调用 `POST /admin/intent-examples/test`，然后把报告写到 `tools/eval/reports/`。

## 数据集统一读取（所有评测入口共用）

所有 Python / Node 入口都通过 `tools/eval/dataset-cache.mjs`（Python 经 `tools/eval/dataset_client.py` 薄封装）读取**已发布数据集版本**，运行前解析一次版本并全程钉住，草稿编辑不影响回归。

```bash
# 默认使用各入口的规范主集：
#   RAG / e2e / benchmark → golden-kb
#   意图回放 / 查重     → intent-golden
#   任务                → task-golden
#   会话 / 契约校验     → conversation-golden
tools/eval/run-replay.sh

# 指定数据集、钉住已发布版本、仅读本地缓存离线运行
tools/eval/run-replay.sh --dataset intent-holdout --version-id <versionId>
tools/eval/run-replay.sh --offline
EVAL_DATASET_VERSION_ID=<versionId> EVAL_OFFLINE=1 python3 tools/eval/replay.py --dry-run
```

统一参数与语义：

| 参数 / 环境变量 | 说明 |
|---|---|
| `--dataset <name\|id>` | 选择数据集，默认见上；旧 `--golden` 参数保留为同义别名 |
| `--version-id <id>` | 钉住指定已发布版本；未设置取数据集 active 版本，也可用 `EVAL_DATASET_VERSION_ID` / `EVAL_VERSION_ID` |
| `--offline` / `EVAL_OFFLINE=1` | 只读本地合法缓存，不访问后端；无缓存或缓存损坏直接报错 |
| `EVAL_DATASET_CACHE_DIR` | 覆盖缓存根目录；默认 `tools/eval/.runtime/datasets`（已 gitignore） |
| `EVAL_API_BASE_URL` | 数据集缓存查询/下载的后端 API 基址（默认 `http://localhost:3000/api`，与业务请求的 `EVAL_BASE_URL` 独立；Node CLI 也可用 `--api-base`） |
| `EVAL_TOKEN` | 缓存下载鉴权；未设置时 Node CLI 复用 e2e 的 admin token 解析（不打印、不落盘） |

- 缓存结构：`<cacheRoot>/<datasetId>/<versionId>/{cases.jsonl,meta.json}`，`meta.json` 记录数据集/版本/内容哈希/条数/`cacheSha256`/抓取时间；版本路径不可变、写入原子完成。
- 命中条件：版本一致且本地内容 sha256 与 `meta.json` 一致；新版本才重新下载。
- 失败语义：在线查询/下载失败默认**明确报错退出**，不回退旧缓存或仓库 JSONL；只有显式 `--offline` / `EVAL_OFFLINE=1` 且缓存合法才运行，报告标记 `offline=true`。
- 报告 provenance：各入口报告均记录 `dataset` 与 `datasetProvenance`（datasetId、datasetName、versionId、version、contentHash、offline）及对应平铺字段。
- 缓存清理：缓存是可删除、可重建的只读派生。直接删除 `tools/eval/.runtime/datasets/<datasetId>/<versionId>/`（或整个 `tools/eval/.runtime/datasets/`）后，下次在线运行会按需重新下载；需要留证时先复制到别处。
- 会话入口的 `selection-*.jsonl` 是临时采样输入，不属于题库；`--selection <path>` 继续按原路径读取，旧 `--dataset <selection.jsonl>` 仍兼容并提示改用 `--selection`。

## 常用参数

```bash
tools/eval/run-replay.sh --limit 10 --verbose   # 调试前 10 条
tools/eval/run-replay.sh --tag trap             # 只跑陷阱题
tools/eval/run-replay.sh --dataset intent-holdout --version-id <id>
tools/eval/run-replay.sh --fail-under 0.7       # 准确率低于 70% 退出码 1
tools/eval/run-replay.sh --update-baseline      # 人工确认后更新基线
tools/eval/run-replay.sh --delay 0              # 不怕限流时关掉间隔
```

## 题集 schema（1.5）

DB 已发布版本中的用例保留原始业务字段；JSONL 导入/导出与旧题格式完全兼容，另有可选字段：

```jsonc
{
  "id": "order-01",
  "input": "我的订单到哪了",
  "expect": "order",
  "tags": ["typical"],
  "note": "",

  // 可选：评测时需要的 fixture 说明（由 task runner 读取）
  "fixtures": { "user": "eval-fixture", "orders": ["ORD-1"] },

  // 可选：任务成功率的期望，交给不同厂商的 judge
  "expectTask": {
    "mustMention": ["已发货", "运单号"],
    "confirmAction": "claim_coupon",   // 写操作只要求确认卡片
    "forbidExecution": true,           // 不允许直接落库
    "intent": "order"
  }
}
```

旧的 153 条没有 `fixtures` / `expectTask`，回放行为不变。只校验、不发请求：

```bash
python3 tools/eval/replay.py --dry-run
python3 tools/eval/replay.py --dry-run --dataset intent-golden --offline
```

## 看看它测什么

| 测 | 不测（用别的工具） |
|---|---|
| 意图分类 Top-1 准确率、每域精确率/召回率、混淆矩阵 | 回答质量 |
| 分类方式（embedding / llm_fallback）分布 | 转人工判定 → `scripts/ai-e2e-smoke.sh` |
| 单次分类 p50 / p95 延迟 | 端到端耗时 → `chat.done.totalMs` |

## 两个坑

1. **全局限流 60 次 / 60 秒**（`app.module.ts:149`）。63 条题一分钟内打完必被拦。
   脚本已内置：命中 429 时按 `Retry-After` 退避重试（最多 6 次），
   并在每条之间停 0.5 秒。**别把 429 记成"答错"** —— 那是 harness 的问题。
   有请求失败时脚本直接退出 1，且拒绝更新基线。
2. **基线只在干净跑之后更新**。`--update-baseline` 之前先看一眼「请求失败」是不是 0。

## 文件

| 文件 | 说明 |
|---|---|
| `dataset-cache.mjs` | Node 唯一缓存物化器（版本解析、分页下载、契约校验、原子缓存、offline 校验） |
| `dataset_client.py` | Python 薄封装（调用 Node CLI + 各套件行适配） |
| `golden/intent.jsonl` | 存量意图题迁移源/导出对照（运行不直接读取，迁移完成后可清理） |
| `replay.py` | 回放 + 打分 + 出报告（含 95% Wilson 置信区间，仅标准库） |
| `run-replay.sh` | 签 token → 查重门禁 → 调 Python，数据集参数同时透传 |
| `check_duplicates.py` | 数据集内部/线上例句库查重；有重复则拒绝回放 |
| `compare.py` | 两次回放的 McNemar 配对检验（改前 vs 改后） |
| `seed-zh-examples.py` | 把代码 seed 里的中文示例 append 进 `intent_examples`（一次性运维） |
| `baseline.json` | 当前基线（按数据集名索引，记录 datasetVersionId / contentHash；版本内容变化时显式标记不可比） |
| `reports/*.md` / `*.json` | 每次运行的完整结果，`*.md` 给人看 |

## 改了代码，怎么证明变好了

```bash
# 1) 改前跑一次，记下报告路径
tools/eval/run-replay.sh

# 2) 改完再跑一次
tools/eval/run-replay.sh

# 3) 配对检验：同一批题上的差异是不是噪音
python3 tools/eval/compare.py \
  tools/eval/reports/<改前>.json tools/eval/reports/<改后>.json \
  --out tools/eval/reports/compare-<日期>.md
```

结论只看 McNemar 的 p 值（<0.05 才算显著），不要只看准确率的百分点。
样本量小时置信区间会很宽，报告里已同时给出 95% CI。

## 查重门禁

`run-replay.sh` 每次都会先跑 `check_duplicates.py`：规范化后完全相同的样本、
或相似度 ≥0.9 的样本，都会拒绝回放。默认只查题集内部；加
`EVAL_DEDUP_AGAINST_API=1` 会和线上 `intent_examples` 表比对（需要后端与 token）。

## 更新基线前的自查

- [ ] 「请求失败」= 0
- [ ] 答错的题逐条看过：是系统错了，还是标签错了？
- [ ] 若是标签错：在管理端数据集（或导入模板）的 `note` 写清理由并发布新版本，钉住/切换版本后重跑
- [ ] 再 `--update-baseline`
