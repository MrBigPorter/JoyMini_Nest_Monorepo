# eval-config-foundation 验收记录（本地）

> 日期：2026-12-12
> 环境：本地 `make dev-api`（localhost:3000）+ Docker `lucky-db` / `joy_mini`；
> 迁移 `20261212120000_eval_config_foundation` 已应用（`prisma migrate status`：up to date）。
> 鉴权：演练脚本在内存中生成一次性 dev 密钥并签发短期 SUPER_ADMIN token，
> 不读取 `.env`、不打印密钥/token、不落盘。

## 1. 迁移与种子

| 项 | 结果 |
|---|---|
| 新增表 | `eval_evaluators` / `eval_evaluator_versions` / `eval_rules` / `eval_rule_evaluator_assignments` / `eval_scores` / `ai_eval_case_versions` |
| 新增列 | `ai_eval_datasets.input_schema/expected_output_schema`；`ai_eval_cases` 版本列 + `expected_answer` + `external_key` |
| 内置判官种子 | `rag-faithfulness v1`、`rag-answer-correctness v1`，source=BUILTIN，启动时幂等写入 |

## 2. 导入（任务 5.4）

| 轮次 | total | created | updated | skipped | failed |
|---|---|---|---|---|---|
| 首导（100 + 95 两批） | 195 | 195 | 0 | 0 | 0 |
| 重导（100 + 95 两批） | 195 | 0 | 0 | 195 | 0 |

数据集 `golden-kb`：195 行有效用例（`ai_eval_cases` join 校验 195）。

## 3. 并发导入（任务 5.2）

临时数据集 `drill-conc-*`，同一批 5 行并发提交两次：

| 指标 | 结果 |
|---|---|
| 事务返回 created 之和 | 5 |
| 事务返回 skipped 之和 | 5 |
| 数据集最终行数 | 5 |
| 重复行 | 0 |

演练后按名称级联删除临时数据集，复检 `drill-conc-%` 行数为 0。

## 4. 双读一致性（任务 6.4）

- JSONL 195 条，DB 195 条，逐条按 `id` 对齐后 **195/195 字段一致**；
  比较字段：`question`、`expectedDocIds`（含顺序）、`expectedAnswer`、`domain`、`lang`、`sourceType`、`goldenFile`。
- 正/负样本：163 / 32。
- 抽样 5 条（r01–r05）用真实 `buildJudgeInput`（spec v5，固定 answer）分别从两种来源构造：
  `judgeInputHash` **5/5 相同**。
  - r01 `41fe2fc4…69b5`
  - r02 `04b3710d…e8ba`
  - r03 `b4ec7f88…e957`
  - r04 `a99418f9…0588`
  - r05 `50afd3cb…c5dc`

## 5. 回退演练（任务 6.5）

| 步骤 | 结果 |
|---|---|
| `EVAL_DATASET_SOURCE` 未设置 → 回读 JSONL | `source=jsonl`、`degraded=false`、195 条 |
| 与 DB 内容比对 | 195 条 `id/query/expectedDocIds/expectedAnswer` 全等 |
| DB 行数（切换前 → 切换后） | 195 → 195（未被删改） |

## 6. 指纹说明（记录用）

- JSONL 与 DB 规范化内容的 SHA-256 都是 `1d20635d…f755d`（内容等价）。
- harness 的 `datasetFingerprint` 仍按来源区分：JSONL 用文件原文，DB 用规范化用例内容并带 `db:` 前缀。
  来源切换本身视为一次 provenance 变更，跨来源登记基线需要重新 promote；
  已记入 living doc 决策台账（不是缺陷，I2 切主源时再统一）。

## 7. 自动化回归

| 命令 | 结果 |
|---|---|
| `yarn workspace @lucky/api tsc --noEmit --pretty` | 0 错误 |
| `jest src/admin/ai-eval src/admin/rag` | 53 套件 / 746 通过 |
| `node --test tools/eval/e2e` | 181 通过 |
| `openspec validate "eval-config-foundation" --strict` | 通过 |
