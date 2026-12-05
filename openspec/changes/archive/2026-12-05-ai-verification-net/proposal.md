# Proposal

## Why

关键路径目前只有零散单测：管理端治理接口的鉴权与参数校验没有 controller 级证据，PG checkpointer 的多实例共享、评测队列重复投递、SSE 断连取消也缺少集成级用例。一旦这些契约被改坏，现有测试抓不住，问题会直接落到生产。

## What Changes

- 新增管理端 AI 接口契约：鉴权、角色、参数校验先于副作用，失败不留部分写入或审计。
- 为 `agent-runtime` 补多实例状态共享、SSE 断连取消、任务重复投递的验证场景。
- 为 `quality-loop` 补评测队列重复投递、processor 失败终态、监听器失败原因可见的验证场景。
- 补管理端 AI 治理 controller 单测与关键路径集成用例，使契约可在本地一键复跑。

## Capabilities

### New Capabilities

- `admin-ai/api-contract`: 管理端 AI 接口的鉴权、参数校验与失败无副作用契约。

### Modified Capabilities

- `ai-customer/agent-runtime`: 会话状态多实例共享、断连中止推理、任务幂等追加验证场景。
- `admin-ai/quality-loop`: 评测队列幂等与失败终态、监听器失败原因追加验证场景。

## Impact

- 代码：`apps/api/src/admin/**` 控制器单测；`apps/api/src/client/ai-customer`、`apps/api/src/admin/ai-eval` 集成测试与必要的最小修复。
- 测试基础设施：Jest 单测与 e2e 配置内运行，不新增外部服务依赖。
- 不涉及 schema、env、config、workflow、admin-next、Flutter。
