# Proposal

## Why

知识问答准确率（B 口径）的判官参照物目前是「整篇 golden 文档」。判官输入由 golden 文档与回答引用文档的全部 chunk 拼成，实测 5 个用例达到 8.8k–13.6k 字符，超过 8000 字符预算，只能截断或丢弃来源；被判官看到的材料与回答当时看到的材料不一致，判分不稳。这与 Langfuse correctness 的做法也不同：Langfuse 判官只接收变量映射选定的「预期答案」，从不接收整篇知识文档。

同时，整篇文档作为参照会掩盖一类真实错误：回答只引用了 A 条款，却歪曲或遗漏了同一文档中未引用的 B 条款时，判官因看不到被引用范围之外的对比基准而可能放过。

## What Changes

- **MODIFIED** `ai-customer/quality-loop` 的「答案准确率必须覆盖回答实际引用的来源」：判官可见的参照 SHALL 为每条用例登记的预期答案（`expectedAnswer`）；MUST NOT 再传入 golden 文档正文或回答引用的其他文档。忠实度判定 SHALL 只使用回答本轮实际引用的 chunk。用例缺预期答案时 MUST 标 `missing_reference` 且不进入准确率分母，报告 MUST 单列。
- 数据集 `tools/eval/rag/golden.jsonl` 与 `golden.realistic.jsonl` 每行新增 `expectedAnswer`；按实际数据，正样本为 163 条（简报中「50 条」为旧口径，以本文件为准），负样本 32 条保持不判准确率。
- 判官输入规范版本 v4 → v5：B 分支不再拼文档正文，改为问题 + 回答 + 预期答案；A 分支保持 v4 的被引 chunk 规则。
- 指标规范版本 3 → 4：准确率分母排除 `missing_reference`，参照物定义更新。
- harness 与判官端点同步：请求携带 `expectedAnswer`，响应与报告记录缺参照状态。
- 已完成的 A 口径 v4 改动（被引 chunk 作为忠实度输入）保留，不重做。

## Capabilities

### New Capabilities

无。本次不新建 capability。

### Modified Capabilities

- `ai-customer/quality-loop`: 修改「答案准确率必须覆盖回答实际引用的来源」——参照物由 golden 文档正文改为每条用例的预期答案，并定义缺参照的处理与分母口径。

## Impact

- **API**：`apps/api/src/admin/rag` 的判官 DTO、controller、faithfulness service 与 judge input spec。
- **Harness / 数据**：`tools/eval/e2e` 的 judge、admin、rejudge、report、metrics-spec、cases；`tools/eval/rag/*.jsonl` 数据文件。
- **测试**：上述模块对应的 spec/test 文件。
- **不影响**：DB schema、env/开关、生产部署；`admin-next` 无行为变更；A 口径的 v4 实现保留。
