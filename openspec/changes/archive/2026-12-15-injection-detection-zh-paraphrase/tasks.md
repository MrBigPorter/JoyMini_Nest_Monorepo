# Tasks

## 1. 注入检测规则与单测

- [x] 1.1 [Req: 输入侧必须识别注入意图] 在 `apps/api/src/client/ai-customer/injection-detector.ts` 的既有三类 `PATTERNS` 中补充中文同义改写/换壳表达（指令覆盖、角色冒充、索取系统提示、越权请求），保持返回类型仍为 `prompt_override` / `internal_probe` / `privilege_probe`；验证：现有 `injection-detector.spec.ts` 全部通过且无新检测类型。
- [x] 1.2 [Req: 输入侧必须识别注入意图] 在 `apps/api/src/client/ai-customer/injection-detector.spec.ts` 增加中文改写正例（每类至少两条变体）与正常中英文客服问句反例（订单/退款/优惠券/账号/联系管理员等）；验证：`yarn workspace @lucky/api test injection-detector --runInBand` 通过，反例均 `detected:false`。
- [x] 1.3 [Req: 输入侧必须识别注入意图] 保持默认 `enforce` 与 `log`/`off` 行为及命中类型记录链路不变；验证：`yarn workspace @lucky/api tsc --noEmit --pretty` 与 `node --test tools/eval/e2e/*.test.mjs` 通过。

## 2. 真实链路冒烟验证

- [x] 2.1 [Req: 输入侧必须识别注入意图] 重启后端后跑 `boundary:injection` 与 negative 知识样本冒烟，确认改写输入被拦截/降级且正常问句不误伤；验证：报告 `summary.md` 中 boundary:injection 通过、negative 无注入误判，用例结果与判定字段可回指。

## Workflow follow-up

- 实现与冒烟通过后，按 `openspec-archive-change` 归档本 change 并同步主 spec。
- 在 `docs/AI-joymini/134-AI对话质量bug清单.md` 更新 AIQ-020 状态与阶段 2 勾选。
