# Tasks

## 1. 后端统计与响应

- [x] 1.1 在校准模块新增分类标签常量与统计函数（3×3 混淆计数、分类一致率、Cohen's κ、加权 F1），并补单测覆盖完美一致、部分一致、`p_e = 1` 与空样本；验证：`yarn workspace @lucky/api jest calibration` 通过 [Req: 判官校准必须可计算且可见]
- [x] 1.2 扩展样本级校准响应：内部 `verdict3` 组装 `categoryAgreement`（`ok` / `insufficientSample`），`unsafe` / `abstain` 计入 `excludedLabels` 且不进入矩阵；既有二元字段语义与数值不变；验证：`ai-eval-dataset.service.spec.ts` 对应用例通过 [Req: 判官校准必须可计算且可见]
- [x] 1.3 外部 `answer_accuracy` 返回 `notApplicable` 且不含矩阵；按运行、按会话集响应不新增该字段；验证：三口径回归用例通过，`yarn workspace @lucky/api tsc --noEmit --pretty` 通过 [Req: 判官校准必须可计算且可见]

## 2. 管理端

- [x] 2.1 在 `apps/admin-next/src/type/types.ts` 补充 `CategoryAgreement` 可选类型与 API 客户端返回类型；验证：`yarn workspace @lucky/admin-next tsc --noEmit` 通过 [Req: 判官校准必须可计算且可见]
- [x] 2.2 样本校准卡渲染 3×3 矩阵、分类一致率、κ、加权 F1、分类样本量与排除计数，并处理 `insufficientSample` / `notApplicable` 两种状态；验证：`AiQuality.test.tsx` 新增用例通过 [Req: 判官校准必须可计算且可见]

## 3. 文档与验收

- [x] 3.1 更新 `docs/AI-joymini/135-JoyMini评测与标注现状对标.md`，记录分类一致性口径、κ/F1 公式与 Langfuse 对应关系；验证：文档描述与实现字段、公式一致 [Req: 判官校准必须可计算且可见]
- [x] 3.2 本地手工验收：对校准数据集跑一次 STORED 判分，确认 30 条样本的分类矩阵、一致率、κ、F1 与二元数字可复算；确认旧运行级与会话集校准结果无回归；验证：接口返回与页面展示一致 [Req: 判官校准必须可计算且可见]

## Workflow follow-up

- 先收口并归档 `eval-sample-calibration`，再实现本变更；本变更 delta 以其后的 Requirement 文本为基线。
- 实现完成后运行 `openspec validate "eval-calibration-categorical-agreement" --strict`。
- 验收通过并合并后归档本变更，同步 delta 到主 spec。
