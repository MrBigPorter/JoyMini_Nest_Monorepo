# Tasks

## 1. 完成语三态替换

- [x] 1.1 在 `claim-guard.ts` 增加三态文案的构造能力：无动作中性文案、待确认且需 OTP、待确认且无需 OTP；不写死动作名单，`needsOtp` 从动作目录派生。验证：`claim-guard.spec.ts` 新增用例覆盖三种文案，并断言无动作文案不含「确认卡片 / 验证码 / 提现」。 [Req: 完成语替换必须与真实动作状态一致]
- [x] 1.2 改写 `guardCompletionClaims` 为单次 `findMany` 查询（`EXECUTED` 且本轮更新，或 `CONFIRM_CREATED` 且未过期），按「已执行 > 待确认 > 无动作」选择文案，保留查询失败 fail-open 与 warn。验证：`ai-customer.confirm.spec.ts` 的 `guardCompletionClaims` 用例更新为 `findMany`，并覆盖无动作、待确认领券、待确认提现、已执行、查询异常五个场景。 [Req: 完成语替换必须与真实动作状态一致]
- [x] 1.3 为三态选择补一条决策日志（状态、动作、是否引用卡片），确保排查时能还原替换原因。验证：对应单测断言日志调用参数，或运行受影响套件通过。 [Req: 完成语替换必须与真实动作状态一致]

## 2. 促销 / 抽奖消歧

- [x] 2.1 新增 `intent-disambiguation.ts`：促销词表与抽奖词表、`detectPromoDrawSignal(text)` 返回 `promo | draw | mixed | none`；英文按词边界匹配，`withdraw` 不得命中 `draw`。验证：新增 `intent-disambiguation.spec.ts` 覆盖四类信号、中英混合与 `withdraw` 反例。 [Req: 促销活动问句必须与抽奖问句区分路由]
- [x] 2.2 在 `IntentClassifier.classify` 标签集产生后接入消歧：仅促销信号移除 `lucky-draw`，仅抽奖信号移除 `coupon`，混合或不命中不干预；裁剪后为空时走既有 `llm_fallback` 并记录原因 `promo_draw_conflict`。验证：`intent-classifier.spec.ts` mock 召回结果，覆盖「大促活动怎么参加」被裁成 coupon 或回落、「抽奖活动怎么参加」保留 lucky-draw、「大促抽奖怎么参加」不干预。 [Req: 促销活动问句必须与抽奖问句区分路由]
- [x] 2.3 确认裁剪后的标签集传递到 orchestrator 后不再包含被移除的域，且 `rawTop5` 等调试信息保持可读。验证：补一条 orchestrator 相关断言或运行 `orchestrator.node.spec.ts` 现有套件通过。 [Req: 促销活动问句必须与抽奖问句区分路由]

## 3. 集成验证

- [x] 3.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty`，确认无类型错误。
- [x] 3.2 运行受影响 Jest 套件：`claim-guard`、`ai-customer.confirm`、`intent-disambiguation`、`intent-classifier`、`orchestrator.node`，全部通过。
- [x] 3.3 本地定向对话：发送「大促活动怎么参加」，确认不再进入 `lucky-draw`（embedding 不可用时经 `llm_fallback` 归到 `coupon`）；发送「抽奖活动怎么参加」，确认仍归到 `lucky-draw`；确认回复中不再出现指向不存在确认卡的提现文案。
- [x] 3.4 在配额窗口内跑一次全量 e2e（run `cmxlhi32f001nw71y9fi3t408`，报告 `tools/eval/e2e/reports/20261213-145014/`），确认：`…bl44` 同类问句不再路由到 `lucky-draw`（现为 `coupon`），且回复中不再出现指向不存在确认卡的文案；动作确认类已执行用例（claim_coupon / redeem_code / create_address）全部通过，delete_address 与基线同为既有失败，draw / withdraw / update_address 因账号配额与管理员 fixture 权限被跳过。知识库缺少「大促活动参加方式」内容，该例仍为兜底回答，记为内容缺口，不计入本 change。

## Workflow follow-up

- 评审与验证通过后归档 change，同步 delta 到主 spec。
- 若后续决定补意图例句，走 `PUT /admin/intent-examples/:domain`（append/replace + expectedVersion），并按既有版本接口回滚。
- 内容缺口：知识库无「大促活动参加方式」文档，`…bl44` 类问句仍只能兜底；另开知识内容任务补齐后复跑 e2e。本次运行因复用 9 个账号与 test-login 管理员 token，有 16 例因配额/权限被跳过，复跑时用完整账号池与 SUPER_ADMIN 通道可减少跳过。
