# 变异检查（离线回答层）

- 输入：`/Volumes/MySSD/work/JoyMini_Nest_Monorepo/tools/eval/e2e/reports/20261216-004820/detail.json`
- 运行时间：2026-12-15T18:44:40.697Z
- 变异版本：`offline-answer-swap-v1`
- 判官规范：`v5`
- 样本：10 条基线判对知识题；把答案轮换为另一题答案后重判

## 结果

| 指标 | 基线 | 变异后 |
| --- | ---: | ---: |
| 判官判对 | 10/10 = 100.0% | 0/10 = 0.0% |
| 判官错误 | 0 | 0 |

- 下降幅度：100.0%（10 → 0）
- 结论：**通过（分数下降，尺子有效）**

## 逐条

| 用例 | 答案换成 | 基线 faithful / score | 变异 faithful / score | 判官理由 |
| --- | --- | --- | --- | --- |
| knowledge:r01 | knowledge:r102 | true / 1 | false / 0 | The expected answer specifies the support channels: in-app chat (Account → Help → Chat with us) 24/7, email s***@joymini… |
| knowledge:r102 | knowledge:r19 | true / 1 | false / 0 | The expected answer addresses an OTP delivery problem (wait 60 seconds, request a new OTP, verify the registered number,… |
| knowledge:r19 | knowledge:r32 | true / 1 | false / 0 | The expected answer states that JoyMini bears return shipping when the item is defective/damaged, wrong, or not as descr… |
| knowledge:r32 | knowledge:r59 | true / 1 | false / 0 | The answer does not address VIP membership benefits at all; it instead describes shipping fees and COD fees. The expecte… |
| knowledge:r59 | knowledge:r77 | true / 1 | false / 0 | The question asks how shipping fees are calculated, and the expected answer specifies standard delivery (₱50 under ₱500,… |
| knowledge:r77 | knowledge:r92 | true / 1 | false / 0 | The expected answer states 'No. Counterfeit goods are not allowed on JoyMini' and describes the prohibited-items list an… |
| knowledge:r92 | knowledge:rz08 | true / 1 | false / 0.2 | The expected answer states who pays return shipping: JoyMini covers it (with a prepaid label) for defective/damaged, wro… |
| knowledge:rz08 | knowledge:rz20 | true / 1 | false / 0 | The answer addresses editing reviews instead of refund timing. The expected answer states 'The request is reviewed withi… |
| knowledge:rz20 | knowledge:rz32 | true / 1 | false / 0 | The expected answer states that reviews can be edited within 7 days via Account → My Reviews, tap Edit, update rating/te… |
| knowledge:rz32 | knowledge:r01 | true / 0.9 | false / 0 | The expected answer requires the specific reporting path: go to the seller's store page, tap the three-dot/"More" menu, … |

