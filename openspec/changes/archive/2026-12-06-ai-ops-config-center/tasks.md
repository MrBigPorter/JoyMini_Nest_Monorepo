# Tasks

## 1. Schema 与迁移

- [x] 1.1 新增 `AiConfigItem`、`AiConfigVersion` 模型与迁移，本地执行确认表存在 [Req: 配置写入必须版本化且可回滚]
- [x] 1.2 在 `packages/shared` 增加 `AUDIT_MODULE.AI_CONFIG` 与 `AUDIT_ACTION.CONFIG_UPDATE/ROLLBACK/RESET`，重建 shared [Req: 配置写入必须与审计同事务]

## 2. 注册表

- [x] 2.1 创建 `ai-config.registry.ts`：26 项声明（key/group/type/default/bounds/enum/minRole/confirm/highRisk/appliesAt/env）+ 密钥语义拒绝 + 校验/归一化函数 [Req: 配置键必须先注册]
- [x] 2.2 单测：未注册/密钥类/越界/枚举外均拒绝；默认值与 env 兜底一致 [Req: 配置键必须先注册]

## 3. 读取、缓存与多实例

- [x] 3.1 `AiConfigCacheService`：进程内快照 + TTL（15s/5s）、Redis 缓存、DB 回落、stale 标记、启动预热不阻塞 [Req: 配置读取必须标识来源与新鲜度]
- [x] 3.2 Redis pub/sub：订阅 `ai:config:invalidate`，写入后 publish；订阅失败仅记日志 [Req: 多实例配置必须收敛生效]
- [x] 3.3 `ai-config.runtime.ts` 模块级单例：`getAiConfig/getAiConfigEntry`，未初始化回退 env/default [Req: 行为参数必须由配置中心生效]
- [x] 3.4 单测：Redis 断开 stale 读取、无覆盖走 env/default、过期后刷新、广播失效 [Req: 配置读取必须标识来源与新鲜度]

## 4. API

- [x] 4.1 `GET /admin/ai-config`（解析值 + source/version/stale）、`GET /schema`、`GET /:key/versions` [Req: 配置读取必须标识来源与新鲜度]
- [x] 4.2 `PATCH /:key`：expectedVersion CAS、类型校验、reason、confirm；409/400/403 语义 [Req: 配置写入必须版本化且可回滚]
- [x] 4.3 `POST /:key/rollback`、`POST /:key/reset`：以新版本恢复历史值/默认值 [Req: 配置写入必须版本化且可回滚]
- [x] 4.4 权限：VIEWER 只读；ADMIN 普通项；危险项 SUPER_ADMIN + confirm；伪造 body 角色无效 [Req: 配置权限必须分级]
- [x] 4.5 审计：配置与 `recordTx` 同事务，from/to/reason/actor；审计失败回滚 [Req: 配置写入必须与审计同事务]
- [x] 4.6 单测：CAS 并发只成功一次、rollback/reset round-trip、审计断言、权限矩阵 [Req: 配置写入必须版本化且可回滚]

## 5. 消费方接入

- [x] 5.1 开关：`ai-ops-features`、`ai-feedback`、`ai-eval` 门禁、`kb-regression-trigger` 改读配置中心，env 兜底 [Req: 运行时开关必须可配置且失败安全]
- [x] 5.2 安全：注入检测 mode 改读配置中心（highRisk），页面汇总值同源并显示 stale [Req: 未启用必须明确]
- [x] 5.3 意图阈值与融合权重：`intent-thresholds` 改为可解析函数，更新 classifier/orchestrator/router 调用点 [Req: 行为参数必须由配置中心生效]
- [x] 5.4 检索四阈值、SLA 分钟数、日/会话 token 配额改读配置中心 [Req: 行为参数必须由配置中心生效]
- [x] 5.5 trace 保留期、判官尝试保留期、评测门禁阈值（error rate/agreement/token budget/harness failure）改读配置中心 [Req: 行为参数必须由配置中心生效]
- [x] 5.6 模型名与判官模型：启动期解析改读配置中心（restart 生效） [Req: 行为参数必须由配置中心生效]
- [x] 5.7 单测：每类消费方覆盖「DB 覆盖生效」与「无覆盖走 env 默认」 [Req: 行为参数必须由配置中心生效]

## 6. 前端

- [x] 6.1 新增 `/ai-ops/config` 页面：分组卡片、当前值/来源/版本/stale、按角色禁用写入 [Req: 配置权限必须分级]
- [x] 6.2 类型化编辑抽屉：bool/number/enum/string、范围提示、危险项 confirm、原因、409 冲突提示 [Req: 配置写入必须版本化且可回滚]
- [x] 6.3 版本历史抽屉：列表、恢复、重置默认、restart 生效提示 [Req: 配置写入必须版本化且可回滚]
- [x] 6.4 API 方法与类型；audit 标签补 `ai-config`/`config-*` [Req: 配置写入必须与审计同事务]
- [x] 6.5 安全页与运行时页展示配置来源与 stale（如适用） [Req: 未启用必须明确]

## 7. 验证

- [x] 7.1 `yarn workspace @lucky/api tsc --noEmit --pretty` 与 admin-next `tsc --noEmit` 退出码 0 [Req: 配置键必须先注册]
- [x] 7.2 相关单测通过 [Req: 配置写入必须版本化且可回滚]
- [x] 7.3 本地 e2e：GET→PATCH→GET→rollback→reset；409 冲突；VIEWER 403；注入模式 5s 生效；停 Redis 读取 stale [Req: 配置读取必须标识来源与新鲜度]
