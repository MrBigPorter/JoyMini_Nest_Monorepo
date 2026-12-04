# Tasks

## 1. Schema 与迁移

- [x] 1.1 在 `apps/api/prisma/schema.prisma` 新增 `EvalTriggerRequest`（状态、服务端派生参数、`githubRunId/Url`、`error`、可空唯一 `activeKey`、时间线）与两个查询索引，生成迁移；用 `npx prisma validate` 和人工审阅确认迁移只含建表/索引、无数据删除 [Req: 回归子集必须可由管理端受控触发]
- [x] 1.2 定义状态常量与终态集合（`PENDING/DISPATCHED/RUNNING/SUCCEEDED/FAILED`），单元测试断言终态只包含 `SUCCEEDED/FAILED` 且 `activeKey` 只在终态释放 [Req: 回归子集必须可由管理端受控触发]

## 2. GitHub 客户端

- [x] 2.1 实现 `GithubActionsClient` 的令牌解析：`GITHUB_ACTIONS_TOKEN` 优先，否则用 `jsonwebtoken` 签 RS256 App JWT 换安装 token，并缓存到过期前 5 分钟；单元测试 mock fetch 覆盖 PAT、App 换 token 与缓存命中 [Req: 回归子集必须可由管理端受控触发]
- [x] 2.2 实现 `dispatchEvalRegression`、`findRunAfter`、`findActiveRuns`、`getRun`，repo/workflow/ref 只从服务端配置读取，请求带 10 秒超时与错误映射；单元测试覆盖 204、401、超时、queued/in_progress 检测与 run 关联 [Req: 回归子集必须可由管理端受控触发]

## 3. 触发服务与接口

- [x] 3.1 实现 `KbRegressionTriggerService.trigger`：开关校验、从 `getKbRegressionStatus()` 派生 `docIds/baseRunId/kinds/baseUrl`、四类前置 400、5 分钟冷却 429、`activeKey` 事务创建与 P2002→409；单元测试覆盖每个分支并断言请求体中的自定义参数不生效 [Req: 回归子集必须可由管理端受控触发]
- [x] 3.2 实现派发成功/失败落库：成功写 `DISPATCHED` 与 run 链接，失败写 `FAILED`、释放 `activeKey`、返回 502；成功时写 `OperationLogService`；单元测试断言失败后立即可重试且日志含操作人、docIds、baseRunId 与链接 [Req: 回归子集必须可由管理端受控触发]
- [x] 3.3 在 `AiEvalController` 增加 `POST/GET kb-regression/trigger`，写接口限 ADMIN/SUPER_ADMIN、读接口含 VIEWER，并复用 `assertEnabled()`；控制器测试覆盖 202、VIEWER 403 与开关关闭 403 [Req: 回归子集必须可由管理端受控触发]
- [x] 3.4 在 `AiOpsFeaturesController` 增加 `evalTriggerEnabled` 只读字段；控制器测试断言 env 开关映射正确 [Req: 回归子集必须可由管理端受控触发]

## 4. 状态同步与保留

- [x] 4.1 新增 `KbRegressionTriggerTask`：每分钟同步在途行的 GitHub 状态、5 分钟无 run id 标失败、2 小时超时终结、终态释放 `activeKey`；单元测试覆盖 queued/in_progress/completed/success/失败 conclusion 与超时 [Req: 回归子集必须可由管理端受控触发]
- [x] 4.2 增加每日清理 180 天前终态行；单元测试断言只删除终态且不动在途行 [Req: 回归子集必须可由管理端受控触发]
- [x] 4.3 在 `AiEvalModule` 注册客户端、服务与 task，并导入 `OperationLogModule`；运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 确认依赖注入类型完整 [Req: 回归子集必须可由管理端受控触发]

## 5. 前端卡片

- [x] 5.1 在 `apps/admin-next/src/api/index.ts` 增加触发与查询方法，在 `@/type/types` 增加触发类型；`yarn workspace @lucky/admin-next check-types` 通过 [Req: 回归子集必须可由管理端受控触发]
- [x] 5.2 在 `KbRegressionCard` 增加「运行子集回归」按钮、`window.confirm` 成本确认、派发后 10 秒轮询与终态展示；组件测试覆盖有变更时显示按钮、VIEWER 禁用、409 展示在途运行 [Req: 回归子集必须可由管理端受控触发]
- [x] 5.3 开关关闭时保留降级入口：本地 API 显示 shell 命令，远程 API 显示 Actions 链接与「自动触发未开启」；组件测试覆盖本地/远程两种渲染 [Req: 回归子集必须可由管理端受控触发]

## 6. 配置与文档

- [x] 6.1 在 `docs/release-checklist.md` §2 增加「管理端一键触发」步骤与回退方式（`gh workflow run`），并在对应运维文档写明 GitHub App 创建/安装/私钥轮换与 `EVAL_TARGET_API_BASE_URL` 配置；核对文档中的 env 名与代码一致 [Req: 回归子集必须可由管理端受控触发]
- [x] 6.2 更新 `deploy/.env.example` 或等价模板（若存在）列出新增 env，不写入任何真实凭据；检查 diff 中无密钥 [Req: 回归子集必须可由管理端受控触发]

## 7. 集成验收

- [x] 7.1 运行后端目标单测、前端组件测试、两端类型检查与 `openspec validate kb-regression-admin-trigger --strict`，确认全绿 [Req: 回归子集必须可由管理端受控触发]
- [x] 7.2 本地以 `EVAL_TRIGGER_ENABLED=false` 启动，确认卡片无按钮、命令降级正常；用 mock 打开开关走一次 202→轮询→终态的组件流程 [Req: 回归子集必须可由管理端受控触发]

## Workflow follow-up

- 代码评审通过后归档 change，同步 `admin-ai/kb-regression` 主 spec。
- 部署生产并配置 GitHub App 与 `EVAL_TARGET_API_BASE_URL` 后，执行一次真实子集回归，确认 Actions 运行、`ai_eval_runs` 记录、操作日志与卡片状态；随后再开 `EVAL_TRIGGER_ENABLED`。
