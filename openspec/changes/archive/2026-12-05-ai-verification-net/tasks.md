# Tasks

## 1. 管理端接口契约单测

- [x] 1.1 新增 `ai-analysis.controller.spec.ts`：断言各写接口的角色元数据为 SUPER_ADMIN/ADMIN，非法 DTO（错误日期、缺 datasetId）产生校验错误，拒绝角色时服务不被调用；运行 `yarn jest src/admin/ai-analysis/ai-analysis.controller.spec.ts` 通过 `[Req: 管理端 AI 接口必须鉴权、校验且失败无副作用]` — 11/11 通过
- [x] 1.2 新增 `ai-prompt.controller.spec.ts`：断言创建/更新/删除/激活的角色元数据，创建缺必填字段时 DTO 校验失败，拒绝角色时服务不被调用；运行 `yarn jest src/admin/ai-prompt/ai-prompt.controller.spec.ts` 通过 `[Req: 管理端 AI 接口必须鉴权、校验且失败无副作用]` — 13/13 通过
- [x] 1.3 新增 `operation-log.controller.spec.ts`：断言查询接口角色元数据为 SUPER_ADMIN/ADMIN/VIEWER，非法 module/日期参数产生校验错误，拒绝角色时服务不被调用；运行 `yarn jest src/admin/operation-log/operation-log.controller.spec.ts` 通过 `[Req: 管理端 AI 接口必须鉴权、校验且失败无副作用]` — 7/7 通过
- [x] 1.4 在 1.1–1.3 中补依赖失败用例：service 抛错时 controller 原样上抛、不返回成功值，且不写审计；运行对应 spec 通过 `[Req: 管理端 AI 接口必须鉴权、校验且失败无副作用]` — 三份 spec 合计 36/36 通过；controller 不注入审计写入（审计在服务层），用例钉住失败原样上抛

## 2. HTTP 契约 e2e

- [x] 2.1 新增 `test/ai-ops/api-contract.e2e-spec.ts`（复用 QA API 环境）：对 ai-analysis 写接口、ai-prompt 写接口、operation-log 查询分别验证 401（无 token）、403（越权角色）、400（非法参数），并查询数据库确认无新增写入/审计；运行 `yarn test:e2e:ai-ops --testPathPattern api-contract` 通过 `[Req: 管理端 AI 接口必须鉴权、校验且失败无副作用]` — 14/14 通过。实际命令为 `yarn jest --config ./test/jest-e2e.json --runInBand --forceExit test/ai-ops/api-contract.e2e-spec.ts`（既有 `test:e2e:ai-ops` 脚本硬编码 batch1 文件，未改 package.json）。无头写请求先被 CSRF 中间件以 403 拦截，套件用无效 Bearer 触发 401，并另测无凭证写请求被任一层拒绝；QA 库端口按 55432 解析（qa/.env.qa 的 5433 实际是 blog-db）
- [x] 2.2 在 2.1 中补一条合法请求用例，确认对应接口返回 2xx，证明契约用例不是一律拒绝；重跑 2.1 的命令通过 `[Req: 管理端 AI 接口必须鉴权、校验且失败无副作用]` — operation-log 查询与 ai-analysis 运行列表均返回 200（code 10000）

## 3. 会话状态多实例

- [x] 3.1 新增 `test/ai-customer/checkpointer-multi-instance.e2e-spec.ts`：用两个独立 checkpointer 实例连同一 QA Postgres，A 写入唯一 thread 的 checkpoint，B 读取并断言内容一致；`afterAll` 清理该 thread；运行 e2e 通过 `[Req: 会话状态可从持久化存储重建]` — 2/2 通过（A 写入、B 读到 `state-written-by-instance-a`）
- [x] 3.2 在 3.1 中补反向用例：实例 A 未写入时实例 B 读不到该 thread，避免测试因共享缓存假通过；重跑 e2e 通过 `[Req: 会话状态可从持久化存储重建]` — 未写入 thread 返回 undefined

## 4. 任务幂等

- [x] 4.1 在 `ai-message.listener.spec.ts` 补两个 listener 实例共享同一 Redis 替身、同时消费同一任务的事件，断言只执行一次且只写一份结果；运行该 spec 通过 `[Req: AI 任务至少投递一次且幂等]` — 16/16 通过。测试暴露真实缺口：done 标记仅在锁外检查，并发重复投递会各执行一次；已在锁内补权威检查并改为锁内写标记（见文末修复记录）
- [x] 4.2 补重复投递后的副作用断言：第二次投递不新增用量、不回写第二条 AI 消息；运行该 spec 通过 `[Req: AI 任务至少投递一次且幂等]` — chatStream 只调用 1 次、messageId 只透传 1 次、done 标记只写 1 次、重复追问反馈只记 1 次

## 5. 断连取消

- [x] 5.1 新增 `ai-stream.handler.abort.spec.ts`：用可控事件流模拟生成中断连，断言循环停止消费、断连后不再调用 `onToken`、部分输出保留；运行该 spec 通过 `[Req: 连接关闭必须中止推理]` — 3/3 通过；断连后 token-3 未推送，已推送的 token-1/token-2 保留
- [x] 5.2 在 5.1 中断言断连后不再新增用量汇总（token 计数停在断连点），并验证断连发生在工具执行期间时工具结果不再写入；重跑该 spec 通过 `[Req: 连接关闭必须中止推理]` — 用量停在 10（断连后 99 未计入）；工具执行中断连后 toolSpans 为空且只有 tool_start 事件

## 6. 评测队列与失败可见

- [x] 6.1 在 `ai-eval.processor.spec.ts` 补用例：`executeRun` 抛错时 job 冒泡失败，且 `executeRun` 已把 run 落 FAILED（用 dataset stub 断言调用与终态）；运行该 spec 通过 `[Req: 评测启动必须互斥且幂等]` — 4/4 通过；worker failed 事件日志含 `run=run-1`
- [x] 6.2 在 `ai-eval-dataset.service.spec.ts` 补用例：`executeRun` 遇到未捕获异常时 run 进入 FAILED 且 `summary.error` 保留原因，不会永久停在 RUNNING；运行该 spec 通过 `[Req: 评测启动必须互斥且幂等]` — 结果写入两次失败后冒泡，条件更新 `where {status:'RUNNING'}` 落 FAILED，summary.error=db write failed、failureCategory=unhandled
- [x] 6.3 补监听器失败可见断言：运行详情查询返回 `summary.error` 与 run 标识；运行 `yarn jest src/admin/ai-eval/ai-eval-dataset.service.spec.ts src/admin/ai-eval/ai-eval.processor.spec.ts` 通过 `[Req: 评测失败必须可见]` — 两 spec 合计 108/108 通过；`getRun('run-failed')` 返回 id/status/summary.error

## 实施中发现并修复

- `apps/api/src/client/ai-customer/ai-message.listener.ts`：done 标记原先只在锁外检查、锁外写入，两个实例并发消费同一 messageId 时会各执行一次。改为拿到 Redis 锁后再做权威检查，并在锁内写标记；`recordRepeatedQuestionIfAny` 同步移入锁内，只由真正执行的投递记录一次（任务 4.1/4.2 暴露，单测转绿）。

## Workflow follow-up

- 全部任务完成后运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与相关 Jest/e2e 套件，记录通过数。
- 验收通过后归档本 change，并同步 delta 到主 spec。
- 5 个 MVP 收口前不做生产部署；部署与仓库变量对齐另行确认。
