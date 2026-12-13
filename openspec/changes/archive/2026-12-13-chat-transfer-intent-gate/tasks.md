# Tasks

## 1. 转人工判定分档

- [x] 1.1 在 `TransferDecision.reason` 增加 `support_consultation`，检测器先识别「渠道名词 + 疑问特征」的咨询式表达，再按原顺序匹配请求式、负面情绪与重复意图 [Req: human_support 不得出现在注册表、示例或分类逻辑中]
  - 验证：`transfer-detector.spec.ts` 增补「怎么联系人工客服」「客服电话是多少」「我要人工客服的电话」→ `support_consultation` 且 `shouldTransfer=false`；「我要转人工」「帮我找客服」仍为 `explicit_request`。
- [x] 1.2 补边界夹具：请求式含疑问词（「能帮我转人工吗」）归请求式，纯渠道问句归咨询式；确认两类判定互斥且顺序稳定 [Req: human_support 不得出现在注册表、示例或分类逻辑中]
  - 验证：新增 `it.each` 夹具全绿，既有「子串误判不命中」「商品词里的垃圾」用例不回归。

## 2. 编排层统一出口

- [x] 2.1 新增固定站内渠道指引常量（客服中心 / 留言入口），不含电话号码，供咨询未命中与检索失败时使用 [Req: 客服渠道咨询必须先检索再作答]
  - 验证：常量被单测直接断言包含站内路径、不包含电话或编造联系方式。
- [x] 2.2 编排层按 `reason` 分流：`support_consultation` 调用既有检索前置逻辑，命中返回带来源答案，未命中返回渠道指引且 `transferToHuman` 保持 false [Req: 客服渠道咨询必须先检索再作答]
  - 验证：`orchestrator.node.spec.ts` 覆盖「命中 → 有来源答案」「未命中 → 渠道指引 + 不转人工」两条。
- [x] 2.3 检索超时或异常时返回渠道指引，写 `retrievalMeta.attempted=false, skipReason='service_error'`，MUST NOT 静默转人工或返回空回复 [Req: 客服渠道咨询必须先检索再作答]
  - 验证：注入检索抛错的单测断言回复非空、`transferToHuman=false`、skipReason 正确。
- [x] 2.4 把 `negative_sentiment` 的「先检索、无命中再转人工」合并到同一出口，负面情绪与咨询式同时命中时：检索命中作答，未命中仍按情绪转人工 [Req: human_support 不得出现在注册表、示例或分类逻辑中]
  - 验证：既有负面情绪先查库用例保持通过，新增「咨询 + 负面词 + 未命中 → 转人工」用例通过。
- [x] 2.5 intent 事件在咨询出口补 `fallback: 'support_channel_guide'`，与知识作答路径可区分 [Req: 客服渠道咨询必须先检索再作答]
  - 验证：编排层单测断言事件字段；请求式转人工事件字段不变。

## 3. 回归与验收

- [x] 3.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty`，确认无类型遗漏 [Req: human_support 不得出现在注册表、示例或分类逻辑中]
  - 验证：命令零错误退出。
- [x] 3.2 运行受影响 Jest 套件：`transfer-detector`、`orchestrator.node`、`ai-customer.transfer`、`sensitive-content`（共享检测器回归） [Req: 客服渠道咨询必须先检索再作答]
  - 验证：全部用例通过。
- [x] 3.3 重启本地后端后定向验证 3 条输入：咨询式 → 有来源答案或渠道指引且不转人工；请求式 → 仍转人工；负面情绪信息题 → 先检索 [Req: 客服渠道咨询必须先检索再作答]
  - 验证：记录三条实际回复与 `transferToHuman` / `retrievalMeta` 结果，`docker restart lucky-backend-dev` 后复测。
- [x] 3.4 下一次全量 e2e 运行中确认客服渠道类用例不再落到离线兜底，且无新增失败 [Req: 客服渠道咨询必须先检索再作答]
  - 验证：`node tools/eval/e2e/run.mjs` 报告对照基线 `cmxknagyh004drr3zrfziu716` 的 per-case 状态。

## Workflow follow-up

- 验收通过后按项目规则执行 `openspec archive chat-transfer-intent-gate`，同步 delta 到主 spec。
- 归档后进入计划中的 C2（敏感闸门）。
