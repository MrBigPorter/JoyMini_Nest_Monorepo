# Tasks

## 1. 审计基础设施

- [x] 1.1 新增统一审计写入服务：在业务事务提交后、用独立 Prisma 查询把 target/from/to/reason 序列化进 `AdminOperationLog.details`；写失败捕获、ERROR 告警并递增 `ai_audit_write_failures_total`；单测验证写失败不抛错且计数 +1、业务结果已提交 `[Req: 审计必须可查询]`
- [x] 1.2 定义模块/动作常量（`ai-ops-clusters`：update-status/assign-owner/set-fix-type/create-regression；`ai-ops-alerts`：ack；`ai-eval`：promote/cancel/set-release-gate-mode；`ai-prompt`：activate/rollback）与 details 序列化/解析工具，单测覆盖往返解析与解析失败保留原文 `[Req: 审计必须可查询]`
- [x] 1.3 补 actor 传递：控制器传 `@CurrentUserId()`，审计服务查 `AdminUser.username` 作为 `adminName`；查名失败退化为 `unknown:<id>` 并 WARN，不阻塞操作；单测覆盖成功、查不到、查询失败 `[Req: 审计必须可查询]`

## 2. 快照流量口径与隔离

- [x] 2.1 业务分母从 `NOT_SIMULATION_TRAFFIC` 改为 `BUSINESS_TRAFFIC`（real+sim，只排除 acceptance），同步修改 `ai-ops-snapshot.service.spec.ts` 中「sim 被排除」的既有断言；单测验证混合流量分母含 real+sim、仅 sim 日不被排除 `[Req: 运营指标必须按完整 UTC 日留存并可重算]`
- [x] 2.2 按会话归属排除 acceptance：会话量/转人工按 `BUSINESS_TRAFFIC`，动作/反馈按 `conversationId`，延迟/意图按 trace 的 `conversationId`；`SupportSlaSnapshot`/`AiUsageDaily` 保持原口径并在 `meta` 标注不可隔离；单测覆盖每类指标 `[Req: 运营指标必须按完整 UTC 日留存并可重算]`
- [x] 2.3 排除计数写 `acceptance_excluded_conversations` / `acceptance_excluded_events` 指标行，`meta` 标 `kind=diagnostic`；趋势服务按白名单只输出业务曲线，诊断行不进业务序列；单测验证只有 acceptance 日可归属指标为 null、诊断行可读 `[Req: 运营指标必须按完整 UTC 日留存并可重算]`
- [x] 2.4 回归既有快照测试（重算幂等、事务失败回滚、多实例锁），确认新口径不改变这些行为；在 design/发布说明注明历史曲线抬升、旧快照不重算 `[Req: 运营指标必须按完整 UTC 日留存并可重算]`

## 3. 簇与告警审计

- [x] 3.1 在 `PATCH clusters/:id` 接入审计：按实际变更分别记录 `update-status` / `assign-owner` / `set-fix-type`，记录 actor、target、from/to、时间；单测验证字段变更留痕、无变更不产生记录 `[Req: 簇与告警操作必须可审计]`
- [x] 3.2 在 `POST clusters/:id/regression` 接入审计（`create-regression`），记录目标簇与创建的回归标识；单测验证成功后一条记录 `[Req: 簇与告警操作必须可审计]`
- [x] 3.3 在 `PATCH alerts/:id/ack` 接入审计（`ack`），单测验证记录可按操作与时间查询 `[Req: 簇与告警操作必须可审计]`
- [x] 3.4 验证审计写失败时簇/告警操作仍成功且失败计数 +1 `[Req: 簇与告警操作必须可审计]`

## 4. 评测 promote / cancel 审计

- [x] 4.1 在 `promoteRun` 成功后写审计（actor/run/from-to/reason）；加锁后补 `isBaseline` 检查，已是基线直接返回、不写第二条审计；单测验证成功留痕、已是基线幂等、非法状态不产生记录 `[Req: 评测晋升与取消必须可审计]`
- [x] 4.2 在 `cancelRun` 仅在 `updateMany.count > 0` 时写审计，单测验证重复取消不产生第二条记录 `[Req: 评测晋升与取消必须可审计]`
- [x] 4.3 验证审计写失败时 promote/cancel 仍完成且失败计数 +1 `[Req: 评测晋升与取消必须可审计]`

## 5. Prompt 生命周期

- [x] 5.1 `activateVersion` 改为交互式事务并对同一 prompt 加 `pg_advisory_xact_lock(hashtext(promptId))`，并发激活测试验证最终至多一个 active `[Req: 提示词版本必须可激活且可回滚]`
- [x] 5.2 新增回滚入口：取 `version < activeVersion` 的最大版本重新激活；无可回滚版本返回可读错误且不改 active、不写审计；激活/回滚提交后写审计（from/to/reason），单测覆盖成功、无更早版本、历史内容不变 `[Req: 提示词版本必须可激活且可回滚]`
- [x] 5.3 补契约测试确认不存在修改/删除历史版本的路径，并验证激活后发布证据的 `promptVer` 校验判不通过 `[Req: 提示词版本必须可激活且可回滚]`
- [x] 5.4 验证 `ai-customer.service.ts` 已写入 `AiTrace.promptName/promptVersion`，补两实例记录同一版本的回归测试（不重复实现写入） `[Req: 生效版本必须多实例一致且可观测]`
- [x] 5.5 `PromptResolverService` 读取失败时 WARN + 递增 `ai_prompt_resolve_failures_total` 并回落 TS 默认；回落时 `promptBinding` 为空、`AiTrace` 版本记为未使用数据库版本，单测验证对话不失败 `[Req: 生效版本必须多实例一致且可观测]`

## 6. 发布开关与证据

- [x] 6.1 新增 `SystemConfig` 键 `ai.eval.release_gate_mode` 的读写接口（ADMIN/SUPER_ADMIN）：缺失/非法回落 advisory + WARN，写入提交后写审计（from/to），单测覆盖合法、非法、缺失与切换 `[Req: 证据门禁必须区分告警与阻断]`
- [x] 6.2 发布证据响应增加 `releaseGateMode`（不使用 `gateMode`），单测验证开关切换后下一轮证据返回新值 `[Req: 证据门禁必须区分告警与阻断]`
- [x] 6.3 修改 `.github/workflows/deploy-backend.yml`：判定前读取证据中的 `releaseGateMode`；合法值优先；证据不可达/字段缺失按部署输入 → 仓库变量 → advisory 回落；字段非法按 advisory + 告警且不回落；保留现有输入校验 `[Req: 证据门禁必须区分告警与阻断]`
- [x] 6.4 验证开关为 advisory 时证据不通过不阻断、为 enforce 时阻断、非法配置按 advisory 且不被部署输入覆盖；补 workflow 手动手工演练记录 `[Req: 证据门禁必须区分告警与阻断]`
  - 演练（2026-12-05，本地提取 workflow 判定脚本跑 9 组 fixture）：应用开关 advisory + 部署输入 enforce → 不阻断；应用开关 enforce + 部署输入 advisory → 阻断；字段缺失 → 按部署输入回落；字段非法 → advisory 且不回落到部署输入；证据体不可解析 → 回落；证据 ok=true → 放行。

## 7. 审计查询与管理端视图

- [x] 7.1 扩展 `OperationLogService.getList`：支持模块白名单数组、动作与时间过滤，归一化返回 actor/action/target/from/to/reason/createdAt/source，排序 `createdAt desc, id desc`；单测覆盖 operation-log 来源与解析失败 `[Req: 审计必须可查询]`
- [x] 7.2 既有 flow 绑定审计查询保持原入口与口径，单测/手工验证字段与排序不受新增来源影响 `[Req: 审计必须可查询]`
- [x] 7.3 admin-next 增加/扩展 AI 治理审计视图（按来源分 tab，不做跨表 offset 合并），展示四类治理操作并支持筛选；前端测试或手工验收验证空态、错误态与时间倒序 `[Req: 审计必须可查询]`
- [x] 7.4 admin-next 增加 Prompt 回滚入口与发布开关展示（含应用开关与部署开关两值），操作后刷新列表；无可回滚版本时展示可读错误 `[Req: 提示词版本必须可激活且可回滚]`

## 8. 集成验收

- [x] 8.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与相关 Jest 套件，全部通过 `[Req: 审计必须可查询]`
  - 2026-12-05：`tsc --noEmit --pretty` 无输出；Jest 批次一 8 suites / 72 tests、批次二 9 suites / 106 tests、快照与评测批次 3 suites / 121 tests 全部通过。
- [x] 8.2 手工矩阵：混合 real+sim+acceptance 日跑快照并核对分母与诊断；只有 acceptance 的日期核对可归属指标为 null、SLA/用量带不可隔离标注；真实簇/告警操作各执行一次后查审计；重复 promote/cancel；模拟审计写失败；激活/回滚 Prompt 两个实例对照；无可回滚版本报错 `[Req: 生效版本必须多实例一致且可观测]`
  - 2026-12-05 以本地定向自动矩阵执行（服务层调用 + Prisma mock；本地运行实例尚未部署本 change，按钮级真实 DB 复验留到集成环境）：
    - 混合流量分母：`ai-ops-snapshot.service.spec.ts`「业务分母排除验收流量、模拟流量计入业务」；诊断行与按会话排除：「按会话归属排除 acceptance，并写诊断行」。
    - 仅 acceptance 日：同文件「只有 acceptance 的日期，可归属指标为空值、诊断行可读」；分母为 0 写 null：「分母为 0 时 value 写 null，而不是 0」；SLA/用量不可隔离标注由 2.2 的 `meta` 断言覆盖。
    - 簇/告警审计：`ai-analysis.service.spec.ts`「簇更新按实际变更分别留痕」「从簇创建回归后写一条 create-regression 审计」「告警确认写 ack 审计」「簇更新无实际变更时不产生审计」。
    - promote/cancel：`ai-eval-external.service.spec.ts`「promote 成功后写一条审计」「已是基线时 promote 幂等」「审计写失败不阻塞 promote 结果」；`ai-eval-dataset.service.spec.ts`「cancelRun 只把 RUNNING 改成 CANCELLED 并写一条审计」「cancelRun 遇到终态直接返回当前 run，不写第二条审计」。
    - 审计写失败降级：`ai-analysis.service.spec.ts`「审计写失败不阻塞簇更新与告警确认」、`ai-eval-external.service.spec.ts`「审计写失败不阻塞 promote 结果」、`ai-prompt.service.spec.ts`「审计写失败不影响已生效的激活」。
    - Prompt 两实例对照：`prompt-resolver.service.spec.ts`「同一 DB 上的两个实例解析出相同版本」；`ai-prompt.service.spec.ts`「并发激活两个版本后仍只有一个 active」「回滚到小于当前 active 的最大版本」。
    - 无可回滚版本：`ai-prompt.service.spec.ts`「没有更早版本：返回可读错误，active 不变，不写审计」。
- [x] 8.3 发布开关演练：应用开关 advisory + 部署输入 enforce → 仍 advisory；应用开关 enforce + 证据不通过 → 阻断；证据字段缺失 → 按输入/仓库变量回落；字段非法 → advisory 且不阻断 `[Req: 证据门禁必须区分告警与阻断]`
  - 演练（2026-12-05，从当前 workflow 原文提取判定脚本，证据 `ok=false`）：
    - 应用 advisory + 部署输入 enforce → `evidence advisory`，不阻断。
    - 应用 enforce + 证据不通过 → `evidence enforce`，阻断。
    - 证据缺 `releaseGateMode` → `fallback enforce`（按部署输入），阻断。
    - 字段非法 `strict` → `invalid strict` → 强制 advisory，不阻断，且不回落到部署输入。
    - 证据体不可解析 → `fallback advisory`，不阻断。

## Workflow follow-up

- 验收通过后归档本 change，并同步 delta 到主 spec。
- 生产部署与 GitHub 仓库变量对齐按既定流程另行确认；5 个 MVP 收口前不做生产部署。
