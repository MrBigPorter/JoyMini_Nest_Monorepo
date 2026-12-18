# Tasks

## 1. 判官输入与证据装配（后端）

- [x] 1.1 在 `apps/api/src/admin/rag/` 新增共享证据装配模块，按 golden 优先 / cited 补充解析、去重与预算分配，输出带角色证据与截断/缺失统计；在 `judge-input-spec.spec.ts` 新增单测覆盖角色区分、同 chunk 去重、golden 先占预算、截断/丢弃计数、输入 hash 稳定并通过 `yarn workspace @lucky/api jest src/admin/rag/judge-input-spec.spec.ts`。[Req: 正确性判官证据输入必须分角色且可追溯]
- [x] 1.2 在 `judge-input-spec.ts` 新增 `v6` 口径（`JUDGE_INPUT_SPEC_VERSION='v6'`、允许显式 v1–v6、默认回落 v6），生成固定顺序的 `QUESTION / ANSWER / EXPECTED_ANSWER / REFERENCE_SOURCES / CITED_SOURCES` 输入并让 `buildJudgeInputFromMapping` 的内置 v6 映射委托同一构建；在 `judge-input-spec.spec.ts` 断言 v5 内置输入与 `judgeInputHash` 原样重放、v6 角色块与来源标识正确，单测通过。[Req: 判官输入必须由变量映射驱动]
- [x] 1.3 在 `rag-faithfulness.service.ts` 增加 v6 correctness 分支：使用共享装配器、`expectedDocIds` 有值但无 golden chunk 时零模型调用返回 `judge_error` + `errorKind='evidence_unavailable'`，cited 缺失只记录不中断，`referenceKind` 保持 `expected_answer` 并返回 `evidenceRoles/missingCitedSources`；在 `rag-faithfulness.service.spec.ts` 覆盖上述分支与 `judge()` 调用次数断言，定向 jest 通过。[Req: 正确性判官证据输入必须分角色且可追溯]
- [x] 1.4 在 `rag-faithfulness.service.ts` 增加 `evidence_unavailable` 分类与统一 `judge_error` 记账，确保该分类不计入准确率分母、单独计数；在 `rag-faithfulness.service.spec.ts` 断言失败分类与 `faithful=null`，定向 jest 通过。[Req: 判官失败必须与回答错误分账]
- [x] 1.5 更新 `dto/judge-rag.dto.ts`、`rag.controller.ts` 与对应 spec 的 v6/证据字段说明与校验，并保留 `expectedAnswer` 缺失走 `missing_reference` 的既有语义；运行 `dto/judge-rag.dto.spec.ts`、`rag.controller.spec.ts` 通过。[Req: 答案准确率必须以预期答案为参照]

## 2. 正确性提示词与版本

- [x] 2.1 在 `judge-prompts.ts` 新增 `correctness-v2` 常量与 `CORRECTNESS_PROMPT_VERSION='correctness-v2'`，保留 `correctness-v1` 原文本与 hash 不变，并让服务按输入版本配对（v6→v2、显式 v5→v1）；在 `rag-faithfulness.service.spec.ts` 断言两种版本返回的 `judgePromptVersion` 正确，单测通过。[Req: 答案准确率必须以预期答案为参照]
- [x] 2.2 补充 `correctness-v2` 规则文本覆盖矛盾优先、必需事实按问题范围、额外事实按证据核验、预期答案优先于文档、省略问题外补充不判负；新增提示词 hash/版本契约测试确保修改文本必须升版本并通过定向 jest。[Req: 答案准确率必须以预期答案为参照]

## 3. 内部评测判官 v2 与证据接入（后端）

- [x] 3.1 在 `judge-prompts.ts` 的 `BUILTIN_EVALUATORS` 保留 `rag-answer-correctness` v1 原样并新增同 key v2（correctness-v2、相同输出定义与模型默认值）；在 `judge-prompts` 相关测试断言 v1 文本/hash 未变、v2 存在且 promptHash 匹配，单测通过。[Req: 内置判官必须以可追踪的内置版本预置]
- [x] 3.2 在 `variable-mapping.definitions.ts` 新增 `judge-input-v6` 定义（QUESTION/ANSWER/EXPECTED_ANSWER/REFERENCE_SOURCES/CITED_SOURCES）并保持不变 `judge-input-v5`；在 `judge-input-spec.spec.ts` / 变量映射测试断言 v5 重放逐字一致、v6 证据分角色、必填变量缺失抛含变量名的 `JudgeMappingError`，单测通过。[Req: 判官输入必须由变量映射驱动]
- [x] 3.3 调整 `eval-config-seed.service.ts`：按 key 分组创建 evaluator 与全部内置版本，空库首次预置激活答案正确性 v2、已有库已有激活指针时不静默切换、`activate: true` 才恢复、幂等与并发唯一键回读不产生重复或改写；在 `eval-config-seed.service.spec.ts` 覆盖空库、已有 v1 激活升级、重复/并发与停用恢复，单测通过。[Req: 内置判官必须以可追踪的内置版本预置]
- [x] 3.4 在 `ai-eval-dataset.service.ts` 接入共享证据装配：`dispatchCaseFields` 透传 `expectedDocIds`，`runLiveCase` 的 `sources` 转 cited 证据、case 的 golden 按共享规则解析，`runAssignmentJudgements` 向内置 v6 映射提供 `result.referenceSources/citedSources`；缺失 golden 证据时按 `judge_error/evidence_unavailable` 记入 evaluator 失败而非 `unsolved`；在 `ai-eval-dataset.service.spec.ts` 断言映射输入含两角色块、失败记账正确，定向 jest 通过。[Req: 判官输入必须由变量映射驱动]
- [x] 3.5 为内部路径补充判官错误分类与汇总断言（新分类单列、`judge_error` 不折算 `unsolved`、错误率计数）；运行 `eval-assignment-judge` / dataset 相关定向 jest 通过。[Req: 判官失败必须与回答错误分账]

## 4. 外部 harness、指标版本与文档

- [x] 4.1 升级 `tools/eval/e2e/metrics-spec.mjs` 的 `METRIC_SPEC_VERSION=5`、`rejudge.mjs` 的 `REJUDGE_VERSION='v5'`，同步 `metrics-spec.test.mjs` / `version-alignment.test.mjs` 并确保 `METRICS.md` 标题与版本历史写为 5 / v6 / correctness-v2、旧基线不可直接比较；运行相关 Node 测试通过。[Req: 答案准确率必须以预期答案为参照]
- [x] 4.2 修正 `judge.mjs` 的补判/主判请求参数与 `referenceKind` 判断（正确性判定始终带 `expectedDocIds/citedDocIds/citedChunkIds`，v6 `referenceKind='expected_answer'` 不误判为来源判定，展示 `judgePromptVersion/evidenceRoles/missingCitedSources`），同步 `judge.test.mjs` 断言请求体完整与不误判 `golden_doc_chunks_missing`，Node 测试通过。[Req: 答案准确率必须以预期答案为参照]
- [x] 4.3 修正 `run.mjs` 补判路径缺失的 `citedChunkIds` 与版本记录，`report.mjs` / `external-sync.mjs` 识别 v6 版本链、`evidence_unavailable` 分类及判官错误率，`E2E_RESUME=1` 拒绝混用旧版本缓存；在 `run.test.mjs` / `report` 测试断言版本记录与拒混规则，Node 测试通过。[Req: 判官失败必须与回答错误分账]
- [x] 4.4 更新 `tools/eval/e2e/METRICS.md` §1.1/版本历史/公式与 `README.md` 中过时的 v3/v5-only 描述；运行版本一致性及文档相关测试通过，人工核对文档所述命令可执行。[Req: 答案准确率必须以预期答案为参照]

## 5. 集成验证与基线

- [x] 5.1 运行后端类型检查与相关单测：`yarn workspace @lucky/api tsc --noEmit --pretty`、rag 与 ai-eval 相关 jest、harness Node 测试全绿；记录失败修复后结果。[Req: 判官失败必须与回答错误分账]
- [x] 5.2 对 `tools/eval/e2e/reports/20261217-204232` 原始回答离线执行 v5 与 v6 重判对照，逐条审查所有翻案（重点 r82、rz24）是否由真实证据支持，统计一致率、`judge_error` 分类、耗时与 token 并留档。[Req: 答案准确率必须以预期答案为参照]
- [x] 5.3 运行对抗样本验证：证据支持的额外事实通过、无证据额外事实失败、缺必需事实失败、与预期答案冲突失败、问题外补充省略通过、golden 不可用返回 `evidence_unavailable` 且不入分母；记录结果。[Req: 正确性判官证据输入必须分角色且可追溯]
- [x] 5.4 在 v6 口径下连续跑三轮全量 e2e（skip 单列、不计通过），确认 judge 失败率未超阈值后登记新基线，并明确旧 metric 4 基线不可直接比较。[Req: 答案准确率必须以预期答案为参照]

## Workflow follow-up

- 实现与验证评审通过后归档 change，并同步主 specs。
- 将新基线 run id、重判对照与对抗日志结论记录到评测报告/必要文档。
