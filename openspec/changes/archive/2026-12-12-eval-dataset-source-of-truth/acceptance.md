# eval-dataset-source-of-truth 验收记录（本地）

> 日期：2026-12-12
> 环境：本地 API（dist，含 I2 变更）+ `lucky-db` / `joy_mini`，迁移
> `20261212180000_eval_dataset_source_of_truth` 已应用（19 张 eval 表可见）。
> 鉴权：演练时在 3901 端口临时起一个隔离实例，内存生成一次性 `ADMIN_JWT_SECRET`
> 并签发 10 分钟 SUPER_ADMIN token；不读取 `.env`、不打印/不落盘密钥与 token，
> 演练结束即杀实例并确认端口释放。生产与本地常驻实例均未改动。

## 1. 迁移与对象

| 表 / 列 | 结果 |
|---|---|
| `eval_dataset_versions` | 存在；`@@unique(datasetId, version)`、`@@unique(datasetId, contentHash)` |
| `eval_variable_mappings` / `eval_variable_mapping_versions` | 存在；内置 `judge-input-v5` 1 条、版本 1 条 |
| `ai_eval_runs.dataset_version_id` / `variable_mapping_version_id` | 存在；历史运行两列为 null 仍可读 |
| `golden-kb` 有效用例 | 195（163 正 / 32 负，未变） |

## 2. 发布 / 激活 / 版本读取（任务 6.1）

| 步骤 | 结果 |
|---|---|
| `POST /config/datasets/<id>/versions/publish`（首次） | `created=true`，version=1，快照 195 条 |
| 重复发布同一内容 | `created=false`，仍指向 version 1（幂等，不产生重复版本） |
| `GET .../versions/active` | version=1，id=`cmxk127on0001w7lqhk8ukncp` |
| `GET .../versions/1/cases` | 195 条（按钉住版本读取） |
| DB 行数（演练前后） | `ai_eval_cases` 195 → 195；`eval_dataset_versions` 0 → 1 |

回滚（激活上一版本）在只有一个版本时不改变内容，语义由 2.2/2.3 单测覆盖：
激活/回滚只写 `activeVersionId`，不触碰版本内容与历史运行。

## 3. 双读比对（任务 6.1 / 5.3）

`node tools/eval/e2e/dataset-compare.mjs --dataset golden-kb`（指向隔离实例）：

| 字段 | 结果 |
|---|---|
| `ok` | `true` |
| `compared` | 195 |
| `dbCount` / `jsonlCount` | 195 / 195 |
| `dbOnly` / `jsonlOnly` / `changed` | 空 / 空 / 空 |
| 退出码 | 0 |

逐条 `judgeInputHash` 按服务端 v5 口径（QUESTION / ANSWER / EXPECTED_ANSWER，
answer 固定为 `answer-<id>`，两侧同样脱敏与 4000 截断）计算，195/195 一致。

抽样（同样的固定答案口径）：

| 用例 | `judgeInputHash` |
|---|---|
| r01 | `8b41e59d…718e` |
| r02 | `9088e6ac…3d73` |
| r03 | `1d63a94c…4c36` |
| r04 | `76143bb3…aab6` |
| r05 | `1860ce12…5e25` |

**与 I1 基线的关系（如实记录）**：I1 acceptance 里记录的 r01–r05 哈希
（`41fe2fc4…69b5` 等）使用了当时演练的固定 answer，但该 answer 文本没有留存，
本轮无法逐字复现，因此两串数字不可直接对比。本轮改用**来源不变性**作为
可复现基线：同一用例从 DB 与 JSONL 两种来源装配出的哈希 195/195 完全一致，
且用例内容与 I1 导入时相同（195 行未改）。这比抽样 5 条更强，也未发现口径漂移。

## 4. 回切演练（任务 5.5 / 6.1）

| 步骤 | 结果 |
|---|---|
| 显式 `EVAL_DATASET_SOURCE=jsonl` | 195 条，`degraded=false`，不产生任何写请求 |
| 默认（DB） | 195 条，`degraded=false` |
| JSONL 与 DB 逐条对比 | `jsonl==db: true` |
| 再切回 JSONL | `after-switch-back: true`（与 DB 结果一致） |
| DB 行数（切换前后） | 195 → 195（未被删改） |

不设置变量时默认 `db`；显式 `jsonl` 仅用于回切/演练。DB 读取失败自动回退
JSONL 并标 `datasetDegraded=true` 时，harness 跳过外部运行登记，服务端同样拒绝
降级运行与基线登记。

## 5. 自动化回归（任务 6.2）

| 命令 | 结果 |
|---|---|
| `yarn workspace @lucky/api tsc --noEmit --pretty` | 0 错误 |
| `jest src/admin/ai-eval src/admin/rag` | 55 套件 / 766 通过 |
| `node --test tools/eval/e2e` | 196 通过 |
| `openspec validate "eval-dataset-source-of-truth" --strict` | 通过 |

本轮回归修复了两处因 I2 新增字段而失效的契约：

- `eval-dataset.dto.spec.ts`：外部运行 500/501 条上限用例补上两个必填版本 id；
- `quality-contract.registry.ts`：`answer_accuracy-v3` 摘要登记
  `datasetVersionId` / `variableMappingVersionId`。

## 6. 遗留与说明

- 本轮未在生产/常驻实例上改任何配置；3901 隔离实例已杀，端口已释放。
- 回滚到旧 datasetVersion 的 live 演练只有一个版本可切，语义由单测覆盖；
  真正多版本回滚待 I4 管理端可编辑后用真实 v1→v2 演练补一次。
- 判官输入 hash 的历史基线（I1 固定 answer）不可逐字复现，已按上面的
  来源不变性口径记录；若后续需要跨版本 hash 对比，应把固定 answer 写进演练脚本。
