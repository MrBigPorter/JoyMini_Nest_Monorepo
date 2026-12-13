# Tasks

## 1. DB 与事件写入

- [x] 1.1 在 `AiMemoryEvent` 增加 nullable `reason VARCHAR(32)` 并新增增量迁移，验证 `npx prisma validate` 通过且迁移可在本地库应用。[Req: 用户纠正必须留下可聚合的质量信号]
- [x] 1.2 扩展事件写入载荷与写入逻辑携带 `reason`，验证单测断言新列按载荷持久化、旧事件不报错。[Req: 用户纠正必须留下可聚合的质量信号]
- [x] 1.3 在纠正线索命中且动作为 UPDATE/DELETE 时写入 `reason='correction'`，验证单测覆盖「纠正→UPDATE 带 reason」「非纠正→空」「ADD/NO-OP→空」三种情况。[Req: 用户纠正必须留下可聚合的质量信号]

## 2. 统计查询接口

- [x] 2.1 新增统计查询 DTO（`days`/`from`/`to`/`groupBy`/`topKeys`），验证越界、缺参、未知参数均返回 400。[Req: 记忆质量必须可聚合查看]
- [x] 2.2 实现聚合服务：总数、各动作计数、纠正生效数、Top keys、可选按天分桶；验证单测覆盖有数据、空范围 total=0、分桶不补零。[Req: 记忆质量必须可聚合查看]
- [x] 2.3 暴露 `GET /v1/admin/ai-memory/stats` 并复用 ADMIN/SUPER_ADMIN 守卫，验证 e2e：ADMIN 返回约定字段且不含值、VIEWER 403、`days` 越界 400。[Req: 记忆质量必须可聚合查看]

## 3. 管理端展示

- [x] 3.1 在 admin-next 增加 `AiMemoryStats` 类型与 `getMemoryStats` API，验证类型检查与前端单测通过。[Req: 记忆质量必须可聚合查看]
- [x] 3.2 记忆页顶部增加近 7 天只读卡片，独立请求并区分加载/空态/错误态，验证页面测试覆盖三种状态且不阻塞按用户查询。[Req: 记忆质量必须可聚合查看]
- [x] 3.3 变更历史抽屉对 `reason='correction'` 显示「用户纠正」标签，验证抽屉测试覆盖纠正与非纠正事件。[Req: 记忆质量必须可聚合查看]

## 4. 集成验证

- [x] 4.1 运行 api tsc、admin-next tsc、相关单测/e2e/vitest 与 `openspec validate "ai-memory-quality-stats" --strict`，验证全部通过。[Req: 记忆质量必须可聚合查看]
- [x] 4.2 本地启动 api 与 admin，验证改口后事件显示「用户纠正」、记忆页卡片有数据、VIEWER 请求统计返回 403。（实测：API 200/400/403 与聚合数据已验；卡片三态与「用户纠正」由组件测试覆盖，未驱动浏览器登录手检。）[Req: 记忆质量必须可聚合查看]

## Workflow follow-up

- 实现与验收通过后归档该 change，避免 specs 与代码漂移。
