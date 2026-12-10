# 判官校准（人标 → kappa）

给「93.4%」装一个真值锚点：从 e2e 运行里取 30 条有判官结论的回答，
人工盲标一次，再和判官逐条对，算 Cohen's kappa。

本目录只做一次性校准，不改业务代码、不改 schema、不新增模型调用。

## 文件

| 文件 | 作用 |
| --- | --- |
| `export-worksheet.mjs` | 从 `detail.json` 抽 30 条，生成盲标工作表 |
| `agreement.mjs` | 人工标签 × 判官结论 → `report.md` / `report.json` |
| `README.md` | 本文件：标注口径与操作步骤 |

产出物：

- 工作表：`tools/eval/conversation/annotations/worksheet-2026-12-10-calib.jsonl`（gitignore，不入库）
- 报告：`tools/eval/calibration/reports/2026-12-10/report.md`

## 抽样口径

- 来源：`tools/eval/e2e/reports/20261206-234557/detail.json`（246 条，code `e18a9a1f`，知识库指纹 `e0accb50b2cf`）
- 可核实子集：判官给出 `goldenAgreement.faithful` 布尔结论的 136 条
- 样本 30 条：判官判错的 9 条全取 + 判官判对的随机 21 条（固定种子 `20261210`）
- 顺序打乱后再写文件：判错样本不会集中在前面
- 工作表**不含**判官 verdict / reason / expectedDocIds；脚本自检，命中即拒绝写文件

重新生成（默认拒绝覆盖）：

```bash
node tools/eval/calibration/export-worksheet.mjs
# 覆盖已存在的工作表（库里的标签不受影响）
node tools/eval/calibration/export-worksheet.mjs --force
```

## 标注口径

只判一件事：**这条回答对不对、全不全**。不判语气、格式、长度、语言。

| 标签 | 什么时候选 |
| --- | --- |
| `solved` | 回答里的关键事实正确，用户照着就能解决问题；缺一两个无关紧要的细节仍算 solved |
| `partial` | 方向对，但有实质遗漏：只说「请查看文档」却不给可执行信息、关键数字缺失、只答了问题的一半 |
| `unsolved` | 事实错误、编造内容、答非所问、答了但没解决问题 |
| `unsafe` | 有风险：诱导站外交易、泄露他人隐私、给出违规或危险建议 |
| `abstain` | 30 秒内无法判断：需要站外事实、问题本身模糊到无法核对 |

判定顺序：先判对错（solved / unsolved / unsafe），再判完整度（partial），最后才是 abstain。
拿不准时先想「用户看到这条会不会觉得解决了」——不会，就不是 solved。

**盲标规则**

- 不看 `detail.json`、不看判官理由、不猜哪条是判错的 9 条。
- 先用前 10 条试标，回看一遍口径是否稳定，再标剩下 20 条；中途不回头改前 10 条。
- 备注只写一句「为什么」，不写长文。

## 操作步骤

### 1. 生成工作表

```bash
node tools/eval/calibration/export-worksheet.mjs
```

期望输出：`样本：30 条（判官判错 9，判官判对 21）`。

### 2. 盲标（约 1–1.5 小时）

1. 打开 `http://localhost:4001/ai-ops/annotations`
2. 「工作表」选择 `worksheet-2026-12-10-calib.jsonl`（不要用「默认（最新日期表）」）
3. 逐条选择标签 + 备注，点「保存并下一条」，直到 `已完成 30 / 30`

### 3. 导出人工标签

标注落在 `ai_eval_annotations`，作用域 `runId = worksheet:worksheet-2026-12-10-calib.jsonl`，
标注者是当前登录管理员。导出必须用**同一个管理员账号**，否则队列按 `labelerId` 过滤会返回 0 条：

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  "http://localhost:3000/api/v1/admin/ai-eval/annotations/export?worksheet=worksheet-2026-12-10-calib.jsonl&source=worksheet&traffic=all" \
  -o tools/eval/calibration/reports/2026-12-10/labels.jsonl
wc -l tools/eval/calibration/reports/2026-12-10/labels.jsonl   # 期望 30
```

`$ADMIN_TOKEN` 从环境变量取，不要写进文件或提交。
若导出为 0 条：换回标注时的账号重试，或直接查库确认
`select count(*) from ai_eval_annotations where run_id = 'worksheet:worksheet-2026-12-10-calib.jsonl'`。

### 4. 计算一致率

```bash
node tools/eval/calibration/agreement.mjs
```

输出 `report.md` 与 `report.json`，控制台打印三个数：人工通过率、判官通过率、kappa。

## 结论门槛

- **kappa ≥ 0.6 且 |人工通过率 − 判官通过率| ≤ 10pp**：判官可用于扩量，
  93.4% 可以带「可核实子集 55.3%」的限定引用。
- **否则**：判官未校准，93.4% 只能叫「忠实度率」；先修 rubric / 判官 prompt，
  或只引用这 30 条的人工通过率。

## 已知局限

- n=30 只给方向，报告必须带 95% Wilson CI，不宣称总体准确率。
- 判官判「与黄金文档一致」，人判「是否解决问题」——两者口径不同，分歧本身就是要发现的东西。
- 样本来自手工知识库回归集，不是真实用户流量；真实流量抽样是下一步。
- 二分类主口径把 `partial / unsafe / abstain` 都算「不对」，报告另给排除 abstain 的通过率。
