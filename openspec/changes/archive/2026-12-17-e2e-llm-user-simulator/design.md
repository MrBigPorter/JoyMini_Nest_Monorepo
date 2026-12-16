# Design

## Context

见 `proposal.md` · Why。当前 `tools/eval/e2e/run.mjs` 的 `runActionCase` 在 scripted turns 之后调用 `answers.mjs` 的同步 `createAnswerDriver`，纯正则返回 `null` 即结束补答；后端已有 `EvalJudgeInvoker`（`apps/api/src/admin/ai-eval/eval-judge-invoker.ts`）可复用模型供应商解析与 temperature 0 调用。管理端 e2e client 在 `tools/eval/e2e/admin.mjs`，报告写入在 `tools/eval/e2e/report.mjs`。

## Goals / Non-Goals

**Goals:**
- 用 τ²-bench 风格 LLM 用户模拟器替换 action 路径的全部补答正则，事实边界只来自 fixture slots 与用例。
- 端点沿用 `admin/ai-eval` 鉴权、`assertEnabled()` 与 `EvalJudgeInvoker`，不新增必填 env、不写库。
- 停止、错误、provenance 与测试全部显式；模拟器故障不静默回退正则。

**Non-Goals:**
- 不改初始 scripted turns、确认卡断言（`judge.mjs`）与判官口径。
- 不改 knowledge/multi/read/boundary、RAG、产品对话链路，不做真实写操作与生产部署。

## Decisions

1. **模拟器放在后端 admin 端点而不是 harness 直连 LLM**
   - 复用现有密钥解析与 `createLLM`，密钥不下发到本地脚本；沿用 `@Roles(SUPER_ADMIN, ADMIN)` + `assertEnabled()`。
   - 替代方案「harness 自己读 key 调模型」会把密钥与供应商配置散到评测脚本，且绕过评测开关。

2. **新增 `user-simulator-spec.ts` + `ai-eval-user-simulator.service.ts` + `user-simulator.dto.ts`**
   - prompt 版本 `user-sim-v1`，要求只用 `<facts>`、跟随助手语言、回答当前问题、按常识确认写操作、完成/无法继续输出 `###STOP###`。
   - 复用 `EvalJudgeInvoker.invoke()`，temperature 0，默认沿用现有 judge 供应商/模型配置（可选读取现有 ConfigService 覆盖，无必填新 env）。
   - history 截尾 16 轮、单条截断 4000 字符；输出 trim 后解析 `###STOP###`；空输出与调用失败抛显式错误。
   - DTO 用 `class-validator` 限制 action 枚举、goal/facts/history 结构与长度；日志只记耗时/轮数/stop，不记 facts/history/密钥。

3. **事实契约由 `answers.mjs` 纯数据函数构造**
   - `buildUserSimulationSpec({ action, testCase, slots })` 仅产出 `{ action, goal, facts }`；地址增删改取 `fixtures.mjs` 的 slots 与 `ADDRESS_LABELS`，提现取渠道/账号/户名/金额，券码/抽奖取场景意图。
   - 不传 `expectedAnswer`、判官标准、确认卡断言、内部轨迹；必填事实缺失在跑例前显式失败。

4. **harness 改为异步循环并移除正则兜底**
   - `admin.mjs` 增加 `simulateUserTurn(input)` 走现有 `request()`。
   - `runActionCase`：出确认卡即停 `confirm_card`；否则调用模拟器，`stop` 停 `simulator_stop`，空/重复回复记 `simulator_stalled`，请求失败记 `simulator_error`，达到 `MAX_FOLLOW_UP_STEPS` 记 `max_steps`；每轮记录 `source: scripted|simulator`。
   - 删除 `createAnswerDriver`、`confirmReplyFor`、`isConfirmationInvite` 与 `shouldSendFallbackConsent`；`judgeActionCase` 不变。

5. **留痕与旧缓存隔离**
   - detail.json 记录 `simulator: { vendor, model, promptVersion, stopReason, turns }`；报告头展示模拟器模型与 prompt 版本。
   - `E2E_RESUME=1` 读到缺 simulator provenance 的旧 action 缓存时重跑或显式标注旧口径，不混算。

## Risks / Trade-offs

- [模拟器回复不稳定导致偶发失败] → temperature 0、事实边界清晰、记录 prompt 版本与 transcript；失败显式暴露而非正则兜底。
- [facts 缺字段导致模型编造] → 构造时校验必填事实，缺失直接报准备错误；prompt 禁止编造。
- [复用 judge 模型带来角色偏差] → 模拟器只负责用户发言、判分仍由 judge 独立负责；后续可通过现有配置覆盖模型而不改契约。
- [token/历史超限] → history 截尾与单条截断，DTO 限制最大长度。
- [E2E_RESUME 混入旧结果] → 缺 simulator 字段的旧缓存不直接复用。
