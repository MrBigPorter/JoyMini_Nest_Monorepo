# Proposal

## Why

生产管理端的「知识库回归」卡片只提供一条默认指向 localhost 的 shell 命令或 Actions 链接；运营管理员没有仓库写权限，无法在有知识库变更时自助跑子集回归，每次都要开发/QA 代跑。管理端已经有实时回归状态，缺的是把「知道要跑什么」变成「能直接跑」。

## What Changes

- 管理端回归卡片新增「运行子集回归」按钮（仅 ADMIN/SUPER_ADMIN）；后端从当前回归状态派生 `docIds`、`baseRunId`、`kinds` 与目标 API，直推 GitHub Actions 的现有 `eval-regression.yml`。
- 新增触发记录与状态机（`PENDING → DISPATCHED → RUNNING → SUCCEEDED / FAILED`）；同一目标 API 同时只允许一个在途触发，终态释放。
- 新增 `GET/POST /admin/ai-eval/kb-regression/trigger` 与 `EVAL_TRIGGER_ENABLED` 开关；GitHub App/PAT 凭据只存在服务端，不接受客户端传仓库、分支或 API 基址。
- 运行完成后结果仍由既有 harness 写入 `ai_eval_runs`，卡片「最近子集运行」自然回显；管理端只负责触发与状态展示。
- **不包含**：全量一键触发、`.github/workflows/` 改动、harness 改动、既有回归状态计算改动。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `admin-ai/kb-regression`：新增 Requirement「回归子集必须可由管理端受控触发」；既有 8 条 Requirement 不变。

## Impact

- **API**：`apps/api/src/admin/ai-eval/` 新增触发服务、GitHub 客户端与状态同步 task；控制器与模块注册；`admin/ai-ops/features` 增加 `evalTriggerEnabled` 只读开关。
- **DB**：新增 `EvalTriggerRequest` 表与迁移（含 `activeKey` 唯一约束）。
- **Admin**：`ai-ops/quality` 的回归卡片增加按钮、确认与状态轮询；API 客户端与类型补两个端点。
- **配置/运维**：生产 env 新增 `EVAL_TRIGGER_ENABLED`、`EVAL_TARGET_API_BASE_URL`、GitHub App（或细粒度 PAT）凭据；GitHub App 只授 `Actions: write` + `Metadata: read`，仅安装本仓库。
- **不改**：`.github/workflows/eval-regression.yml`、`tools/eval/`、既有回归状态与证据计算。
