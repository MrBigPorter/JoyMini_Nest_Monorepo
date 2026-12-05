# Design

## Context

当前「知识库回归」卡片调用 `GET /admin/ai-eval/kb-regression/status` 拿到实时差异（`changedDocs`、`baseline.runId`、`affectedCaseCount`、`pendingActivation`），再把参数拼成一条 shell 命令。后端 `AiEvalController` 已有 `AI_EVAL_ENABLED` 门禁与角色守卫；`eval-regression.yml` 已支持 `workflow_dispatch` 且自带 `concurrency: eval-regression`。仓库没有 octokit，但 `jsonwebtoken`、`@nestjs/schedule`、`OperationLogService` 都已存在。

约束：生产 API 新增一个 GitHub 写凭据；运营管理员没有仓库写权限；只做子集；不改 workflow 与 harness。

## Goals / Non-Goals

**Goals:**

- 管理员在卡片上点一次即可派发子集回归，参数全部由服务端派生。
- 同一目标 API 同时只有一个在途触发；跨实例安全，进程重启不丢锁。
- 触发、失败、完成都可审计、可重试、可关闭。

**Non-Goals:**

- 不做全量一键触发；不实现 GitHub 运行日志的实时流式展示。
- 不引入队列/worker：派发是单次 HTTP 调用，失败即返回。
- 不改 `eval-regression.yml`、`tools/eval/`、`computeKbRegressionStatus`。

## Decisions

### 1. 直推 GitHub（GitHub App，PAT 兜底）

后端调 `POST /repos/{owner}/{repo}/actions/workflows/eval-regression.yml/dispatches`，`ref` 固定 `main`。

- 选 App 而不是把 token 放前端：前端拿不到仓库凭据；App 安装 token 1 小时自动过期，权限只授 `Actions: write` + `Metadata: read`，只装本仓库。
- 选直推而不是「GitHub 定时来拉」：定时任务最小 5 分钟且可能被平台静默停用，发版闸门不能依赖它；直推失败会立刻以 502 暴露。
- 仓库/分支/workflow 名只从服务端 env 读，代码里不接受客户端传值。`Actions: write` 不能改代码（无 `contents: write`），但仍能触发仓库内已有 workflow，因此范围必须写死。

### 2. 服务端派生，客户端零参数

`POST kb-regression/trigger` 不接收业务参数。服务端调用 `getKbRegressionStatus()`：

- `docIds = unique(changedDocs.map(d => d.docId))`
- `baseRunId = baseline.runId`
- `kinds = ['knowledge','multi']`
- `targetApiBaseUrl = EVAL_TARGET_API_BASE_URL`

前置校验按顺序返回 400：无基线、无变更、有待激活文档、受影响用例为 0。这样客户端无法把运行引到别的环境或塞任意 docId。

### 3. 用 `activeKey` 唯一约束做在途锁

新表 `EvalTriggerRequest.activeKey String? @unique`：创建时写入目标 API 基址，进入 `SUCCEEDED/FAILED` 时置 null。并发创建撞唯一约束（P2002）后查现有在途行返回 409。

- 相比 Redis 锁：不需要额外基础设施，进程重启/多实例都成立，且锁与审计记录是同一行，不会出现「锁在、记录没了」。
- 相比内存 Map：多实例下无效。
- 派发前再查一次 GitHub 的 queued/in_progress 运行，避免和开发手动触发的全量在 `concurrency` 组里排队却让用户以为卡住。

### 4. 状态机与超时回收

`PENDING → DISPATCHED → RUNNING → SUCCEEDED / FAILED`。

- 创建行先写 `PENDING`，派发成功后更新 `DISPATCHED` 并回写 GitHub run id/url；派发抛错则同一行置 `FAILED`、`activeKey=null`、返回 502。
- `@Cron(EVERY_MINUTE)` 同步在途行：`queued/in_progress → RUNNING`，`completed/success → SUCCEEDED`，其余 conclusion → `FAILED`；`PENDING/DISPATCHED` 超过 5 分钟仍无 run id 视为关联失败；超过 2 小时一律终结。
- 终态统一释放 `activeKey` 并写 `finishedAt`。`@Cron(EVERY_DAY_AT_4AM)` 清理 180 天前的终态行。

### 5. 触发状态单独查询，不污染回归状态

新增 `GET kb-regression/trigger` 返回 `{ enabled, targetApiBaseUrl, active, recent }`；`GET kb-regression/status` 保持只描述语料差异。开关通过既有 `GET /admin/ai-ops/features` 暴露为 `evalTriggerEnabled`，与页面现有的 `evalEnabled` 同一来源，前端不渲染就代表后端会 403。

### 6. 冷却与确认

- 最近 5 分钟内同一目标有 `SUCCEEDED` → 429；`FAILED` 不冷却，允许立即重试。
- 前端 `window.confirm`（本页既有模式）写明：变更文档数、受影响用例数、会在目标环境真实注册 4 个测试账号并消耗 AI 配额。
- `EVAL_TRIGGER_ENABLED` 是最终 kill switch；关闭后按钮不渲染，接口 403。

### 7. 凭据与配置

| env | 说明 |
|---|---|
| `EVAL_TRIGGER_ENABLED` | 总开关，默认关 |
| `EVAL_TARGET_API_BASE_URL` | 派发目标，生产为 `https://api.joyminis.com/api` |
| `EVAL_TRIGGER_REPO` | 默认 `MrBigPorter/JoyMini_Nest_Monorepo` |
| `EVAL_TRIGGER_REF` | 默认 `main` |
| `GITHUB_APP_ID` / `GITHUB_APP_INSTALLATION_ID` / `GITHUB_APP_PRIVATE_KEY_BASE64` | App 方案 |
| `GITHUB_ACTIONS_TOKEN` | PAT 兜底；存在时优先使用 |

`jsonwebtoken` 签 RS256 App JWT（9 分钟），换安装 token 后缓存到过期前 5 分钟。私钥 base64 解码后只在内存中使用，不写日志。

## Risks / Trade-offs

- **生产持有 GitHub 写凭据** → 只授单仓库 `Actions: write`，repo/workflow/ref 写死，全部触发写审计，私钥可在 GitHub 侧随时吊销。
- **派发成功但关联不到 run** → 记录保留 Actions 页链接，cron 5 分钟后标失败；人工可从 Actions 页确认，不会静默卡住。
- **目标环境配错** → 卡片展示 `targetApiBaseUrl`；harness 读取 `base_run_id` 失败会明确报错。
- **QA 复用** → 仓库 `E2E_*` secrets 指生产，QA 开启会登录失败；v1 只在生产开启，QA 保持关闭。
- **App 私钥轮换** → 通过 env 替换并重启 API；无数据库依赖。

## Migration Plan

1. 生成并审阅只含建表/索引的 Prisma 迁移。
2. 部署 API（开关默认关，凭据可先不配）。
3. 生产配置 GitHub App/PAT 与 `EVAL_TARGET_API_BASE_URL`，打开 `EVAL_TRIGGER_ENABLED`。
4. 用一个真实子集验证全链路；异常时关开关即回退到「复制命令/链接」。
5. 回滚：关开关 + 回滚镜像；新表可保留，不影响旧代码。

## Open Questions

（无）
