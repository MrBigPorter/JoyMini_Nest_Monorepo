# Tasks

## 1. 后端评测用户模拟端点

- [x] 1.1 新增 `user-simulator-spec.ts`（`user-sim-v1` prompt：事实边界、跟随语言、确认、`###STOP###`）并用单测断言 prompt 规则与版本常量 [Req: 评测用户模拟器必须仅按用例事实生成回复]
- [x] 1.2 新增 `user-simulator.dto.ts` 校验 action 枚举、goal/facts/history 结构与长度，并用 DTO 校验测试覆盖非法输入 [Req: 评测用户模拟器必须仅按用例事实生成回复]
- [x] 1.3 新增 `ai-eval-user-simulator.service.ts` 复用 `EvalJudgeInvoker`（temperature 0、history 截尾/截断、`###STOP###`、空输出/缺密钥/调用失败显式错误、日志不输出 facts/history/密钥），并完成单测 [Req: 评测用户模拟器必须仅按用例事实生成回复]
- [x] 1.4 在 `ai-eval.controller.ts` 增加 `POST /admin/ai-eval/user-simulator/next`（SUPER_ADMIN/ADMIN、`assertEnabled()`、不写库）并在 `ai-eval.module.ts` 注册，补 controller 鉴权/开关/成功/失败测试；运行相关 jest 与 `yarn workspace @lucky/api tsc --noEmit --pretty` [Req: 评测用户模拟器失败必须显式且不得回退正则]

## 2. e2e harness 用户模拟器驱动

- [x] 2.1 在 `tools/eval/e2e/admin.mjs` 增加 `simulateUserTurn(input)` 走现有 `request()`，并补 admin client 测试 [Req: e2e 动作用例补答必须由用户模拟器驱动并记录留痕]
- [x] 2.2 重写 `tools/eval/e2e/answers.mjs`：移除所有补答正则，实现 `buildUserSimulationSpec` 事实构造（7 个 action、必填事实校验、不包含 expectedAnswer/判官标准/轨迹）与 transcript 组装，并用 Node 测试覆盖 [Req: 评测用户模拟器必须仅按用例事实生成回复]
- [x] 2.3 改造 `tools/eval/e2e/run.mjs` 的 `runActionCase` 为异步模拟器循环（确认卡 `confirm_card`、`###STOP###` `simulator_stop`、重复/空 `simulator_stalled`、请求失败 `simulator_error`、达到上限 `max_steps`），删除正则补答与 fallback consent，并用 fake simulator 测试覆盖且断言不回退正则 [Req: 评测用户模拟器失败必须显式且不得回退正则]
- [x] 2.4 更新 `tools/eval/e2e/report.mjs` 记录 simulator provenance（vendor/model/promptVersion/stopReason/turns）并在报告头展示，处理旧缓存缺 provenance 的 resume 行为，补报告测试 [Req: e2e 动作用例补答必须由用户模拟器驱动并记录留痕]

## 3. 定向验证

- [x] 3.1 运行 `node --test tools/eval/e2e/answers.test.mjs tools/eval/e2e/run.test.mjs tools/eval/e2e/admin.test.mjs`、后端 ai-eval jest 与 `tsc --noEmit`，确保全绿 [Req: 评测用户模拟器失败必须显式且不得回退正则]
- [x] 3.2 重启 `lucky-backend-dev`（health 200）后跑 action 7 条定向 e2e，确认报告含模拟器 provenance、transcript 来自模拟器、确认卡断言通过且无真实写操作 [Req: e2e 动作用例补答必须由用户模拟器驱动并记录留痕]

## Workflow follow-up

- 实现与验证通过后运行 `openspec archive e2e-llm-user-simulator`，同步主 spec 并归档 change。
