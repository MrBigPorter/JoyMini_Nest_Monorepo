# 变异检查清单（131 §8.3 / §8.4）

> 目的：发版前故意打坏一处，确认评测分数会下降。分数不降 = 尺子失灵，先停发版修尺子。

## 1. 离线回答层变异（已实现，可重复执行）

脚本：`tools/eval/mutation/run-offline.mjs`

- 输入：一份 `tools/eval/e2e/reports/<run>/detail.json`
- 样本：从基线判官判对（`judge.goldenAgreement.faithful === true`）的知识题里按 id 均匀取 `--limit` 条（默认 10）
- 变异：把每条答案轮换成下一条样例的答案，保持问题、预期答案不变（等价于「换错文档/答了另一题」），再用同一个判官端点重判
- 只读 detail、只调判官端点；不改配置、不写数据库，报告写到 `tools/eval/mutation/reports/<timestamp>/`

```bash
node tools/eval/mutation/run-offline.mjs \
  --detail tools/eval/e2e/reports/<run>/detail.json \
  --limit 10
```

判定：`judgeErrors = 0` 且 `mutatedPass / total < baselinePass / total` 才算 PASS。
若判官错误不为 0 或分数不降，判 FAIL 并先排查判官/指标。

## 2. 实时变异（待最终发布轮执行，需先确认配置变更）

实时变异会临时改运行配置（例如 `retrieval.relevanceFloor=1` 关掉检索命中，或改一句 prompt），跑知识子集后恢复原值。由于会改管理端 AI 配置，执行前必须：

- [ ] 记录原配置值（`GET /v1/admin/ai-config` 或管理端）
- [ ] 获批后写入变异值，跑一个固定知识子集（例如 `E2E_KINDS=knowledge` + 少量题）
- [ ] 用恢复值写回并核对（值与版本号）
- [ ] 把「基线子集分数 → 变异子集分数」写入下方记录表

> 说明：离线回答层变异已覆盖「换错答案/换错文档 → 判官分数下降」；实时变异用于补「关检索/改 prompt → 整条链路分数下降」。

## 3. 记录

| 日期 | 类型 | 输入/版本 | 基线 | 变异后 | 结论 | 报告 |
| --- | --- | --- | ---: | ---: | --- | --- |
| 2026-12-16 | 离线回答层 | detail `20261216-004820` / `offline-answer-swap-v1` / judge v5 | 10/10 = 100% | 0/10 = 0% | PASS（分数下降，尺子有效） | `tools/eval/mutation/reports/20261216-024440/report.md` |
| 2026-12-19 | 实时关检索 | 固定 3 题 knowledge（r01/r02/r03）；基线 run `cmxu10izj000ew7s2uzuwb9nx` / 变异 run `cmxu10yu2003dw7s2p9soicc3`；`retrieval.relevanceFloor=1` + `retrieval.cjkVectorAnchor=1`，跑完已 reset 回 default v0 | complete 3/3、Hit@3 3/3、KB 引用 3/3 | complete 0/3、Hit@3 0/3、KB 引用 0/3、无依据 3（grounded 分母 `—` 0/0） | PASS（关检索后无引用/无依据，complete 3→0；配置已恢复 default v0） | `tools/eval/e2e/reports/20261219-141836/summary.md`、`tools/eval/e2e/reports/20261219-141857/summary.md` |
