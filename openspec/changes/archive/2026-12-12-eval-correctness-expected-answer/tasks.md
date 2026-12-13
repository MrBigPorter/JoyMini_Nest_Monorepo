# Tasks

## 1. 数据集

- [x] 1.1 在 `tools/eval/rag/golden.jsonl` 与 `golden.realistic.jsonl` 为 163 条正样本补 `expectedAnswer`（2–4 句、非空、≤4000 字符），并人工复核（[Req: 答案准确率必须以预期答案为参照]）；验证：逐行解析无缺字段，`expectedAnswer` 长度校验全通过
- [x] 1.2 `tools/eval/e2e/cases.mjs` 的 loader 透传并校验 `expectedAnswer`，负样本（无 `expectedDocIds`）不要求该字段（[Req: 答案准确率必须以预期答案为参照]）；验证：`node --test cases.test.mjs` 覆盖有/无字段与超长拒绝

## 2. 判官端点

- [x] 2.1 `JudgeRagDto` 新增 `expectedAnswer`（可选字符串，≤4000），controller 透传到 faithfulness service（[Req: 答案准确率必须以预期答案为参照]）；验证：DTO/controller 单测断言字段透传
- [x] 2.2 `judge-input-spec.ts` 升到 v5：`expectedAnswer` 存在时生成 `QUESTION / ANSWER / EXPECTED_ANSWER` 输入，不拼任何文档；`EVAL_JUDGE_SPEC=v4` 保留旧口径（[Req: 答案准确率必须以预期答案为参照]）；验证：`judge-input-spec.spec.ts` 断言 v5 输入不含 SOURCES、v4 行为不变
- [x] 2.3 为 B 增加独立 correctness 提示词 `correctness-v1`（区分「矛盾」与「未提及」），A 保持 `strict-v2`；响应记录实际使用的 `judgePromptVersion` 与 `referenceKind`（[Req: 答案准确率必须以预期答案为参照]）；验证：service 单测断言两套提示词按口径选择并回传版本
- [x] 2.4 缺 `expectedAnswer` 时端点直接返回 `faithful: null`、`reason: missing_reference`、`errorKind: not_applicable`，不发起模型调用（[Req: 答案准确率必须以预期答案为参照]）；验证：service 单测断言零判官调用、响应字段正确
- [x] 2.5 判官失败仍走既有 `judge_error` 分类，不记为 `missing_reference` 或回答错误（[Req: 答案准确率必须以预期答案为参照]）；验证：`rag-faithfulness.service.spec.ts` 覆盖超时/限流场景

## 3. Harness 与指标

- [x] 3.1 `admin.mjs`、`judge.mjs` 的 golden 判定改为发送 `expectedAnswer`；用例缺字段时 harness 不发请求并返回 `missing_reference`（[Req: 答案准确率必须以预期答案为参照]）；验证：`judge.test.mjs` 断言请求体与缺参照分支
- [x] 3.2 `rejudge.mjs` 同步按 `expectedAnswer` 重判；旧运行缺少该字段时整批标 `missing_reference`（[Req: 答案准确率必须以预期答案为参照]）；验证：`rejudge` 相关测试断言缺参照不调用判官
- [x] 3.3 `metrics-spec.mjs` 升到 v4：准确率分母排除 `missing_reference`，单列计数；数据集指纹纳入 `expectedAnswer`（[Req: 答案准确率必须以预期答案为参照]）；验证：`metrics-spec.test.mjs` 断言分母/单列/fingerprint
- [x] 3.4 `report.mjs` 渲染 `missing_reference` 单列与参照版本提示，不把缺参照写成错误（[Req: 答案准确率必须以预期答案为参照]）；验证：`report.test.mjs` 断言输出段落与计数
- [x] 3.5 更新 `tools/eval/e2e/METRICS.md` 的准确率定义到 v4（参照物、分母排除项、版本）（[Req: 答案准确率必须以预期答案为参照]）；验证：文档中的字段与代码常量一致

## 4. 本地验收

- [x] 4.1 全量门禁：`yarn workspace @lucky/api tsc --noEmit --pretty`、三个 RAG jest 套件、`node --test judge.test.mjs report.test.mjs metrics-spec.test.mjs cases.test.mjs` 全绿（[Req: 答案准确率必须以预期答案为参照]）；验证：命令退出码 0
- [x] 4.2 重启 `lucky-backend-dev` 后，对 r24/r47/r96/rz16/rz20 五例按 v5 实跑重判，记录输入字符数、`judgeInputTruncation`、`referenceKind` 与判定翻转；断言输入不含文档正文、无来源截断，临时脚本跑完删除（[Req: 答案准确率必须以预期答案为参照]）；验证：五例结果表留档在对话中

## Workflow follow-up

- 五例验收通过后，按项目评审要求归档本 change，并把 delta 同步到主 spec。
- 全量正样本重判另排（DeepSeek 配额按 UTC 日切），不在本次任务内。
