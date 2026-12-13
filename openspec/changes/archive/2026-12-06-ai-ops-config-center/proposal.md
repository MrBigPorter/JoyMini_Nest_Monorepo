# Proposal

## Why

AI 运营目前能改数据，却不能改「行为开关」：注入检测模式、评测开关、意图阈值、检索参数、SLA、模型名等全部绑死在环境变量里。每次调整都要改 `.env`、重启进程、并且没有历史、没有权限区分、没有回滚。运营无法自助做灰度或止损，环境变量也与后台展示值容易漂移。本变更引入带版本与审计的配置中心，把可运营的参数从 env 迁到数据库覆盖层，同时保留 env 作为只读兜底。

## What Changes

- 新增 `ai_config_items` 与 `ai_config_versions` 两表：前者存当前覆盖值与版本号，后者存不可变历史，支持原因、操作者与回滚来源。
- 新增代码注册表 `ai-config.registry.ts`：为每个 key 声明分组、类型、默认值、取值范围、生效等级、最低角色、是否需要二次确认、env 兜底变量。未注册的 key 一律拒绝写入。
- 新增读写 API：`GET /schema`、`GET`（当前值 + source + version + stale）、`PATCH /:key`（CAS + reason + confirm）、`POST /:key/rollback`、`POST /:key/reset`、`GET /:key/versions`。
- 读取路径按「进程内快照 → Redis 缓存 → DB → env → 注册表默认值」解析；写入提交后更新本实例快照并广播失效。普通项 ≤15s 生效，高风险项 ≤5s。Redis/DB 不可用时读降级并标记 `stale`，写返回非 2xx。
- 权限：VIEWER 只读；ADMIN 可改普通项；危险项仅 SUPER_ADMIN，且必须带 `confirm`。
- 统一纳管首批开关与阈值（功能开关、发布门禁、注入模式、意图阈值、融合权重、SLA、检索参数、模型名/温度、trace 保留期、token 配额），消费方改为经配置中心读取，env 仅作兜底。
- 管理端新增 `/ai-ops/config`：分组卡片、类型化编辑、版本历史、409 冲突提示、stale 状态条。
- 密钥类配置（API key、JWT、数据库/Redis 连接串）MUST NOT 进入配置中心。

## Capabilities

### New Capabilities

- `admin-ai/config-center`: 可运营 AI 配置的注册表、读写、版本、回滚、权限与多实例失效契约。

### Modified Capabilities

- `admin-ai/security-events`: 注入检测模式从配置中心读取；页面生效值与配置值来源一致，配置不可用时降级行为明确。
- `admin-ai/runtime-console`: 功能开关与发布门禁从配置中心读取；开关读取失败时的降级行为明确。

## Impact

- 数据库：新增 `ai_config_items`、`ai_config_versions`。
- API：新增 `admin/ai-config` 模块；注入检测、评测/反馈开关、意图阈值、检索、SLA、模型与配额消费方改为读配置中心。
- 管理端：新增配置中心页面与版本抽屉；安全页、运行时页展示配置来源与 stale 状态。
- 不部署生产、不改 env/CI、密钥不入表、不碰 Flutter。
