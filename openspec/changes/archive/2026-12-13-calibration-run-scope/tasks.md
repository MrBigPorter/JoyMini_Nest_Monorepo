# Tasks

## 1. 校准口径归一

- [x] 1.1 保留并验证工作区已有的首轮配对修复（`CALIBRATION_FIRST_TURN = 1`），运行 `yarn workspace @lucky/api jest ai-eval-dataset` 确认会话级配对回归通过 [Req: 判官校准必须可计算且可见]
- [x] 1.2 在 `CalibrationPair` 上增加 `humanPass` / `judgePass`，按「人工 solved=通过、其余=不通过；内部 verdict solved=通过、partial/unsolved=不通过」归一，并把 `summarizeCalibration` 改为二元比较；用单测覆盖 partial 与 unsolved 计为一致 [Req: 判官校准必须可计算且可见]
- [x] 1.3 删除 `getRunCalibration` 对非内部指标族的整体早退，外部运行按 `answerVerdict` 归一（correct=通过、incorrect=不通过、judge_error/缺失=不可用），判官不可用计入 `unavailable` 且不进入 n；用单测覆盖 20 条外部样本、全部 judge_error、内部运行回归 [Req: 判官校准必须可计算且可见]

## 2. 会话集校准按指标族分组

- [x] 2.1 在 `getConversationCalibration` 中补查会话所属运行的 `mode/summary`，按 `metricFamily` 分组调用汇总；把响应改为 `groups[] + unlinked + excluded`，每组独立过 20 条门槛；用类型检查与服务单测确认单族输出一张分组、无运行关联计入 `unlinked` [Req: 判官校准必须可计算且可见]
- [x] 2.2 增加混族单测：内部与外部会话同批出现时返回两个分组，各自计算样本量与一致率，断言响应中不存在跨族单一一致率 [Req: 判官校准必须可计算且可见]
- [x] 2.3 增加数据库失败单测或异常映射测试：校准查询抛数据库不可用时返回 503 与可读原因，不返回 0 样本 [Req: 判官校准必须可计算且可见]

## 3. 标注队列按运行取数

- [x] 3.1 控制器增加 `runId` 查询参数并透传；服务入口在 `runId` 存在时走独立 `queueFromRun`，先校验运行存在（不存在 404），再按 `evalRunId` 取全部关联会话并按稳定顺序返回，不调用窗口/去重/30 条上限；用队列单测覆盖 404、空运行 200 + 原因、稳定排序 [Req: 生产标注样本必须从生产会话派生且可复现]
- [x] 3.2 把生产路径的消息/反馈/轨迹查询与行装配抽成共享私有方法，生产路径只保留候选过滤与抽样；运行 `yarn workspace @lucky/api jest annotation-queue` 确认既有 21 条用例不回归 [Req: 生产标注样本必须从生产会话派生且可复现]
- [x] 3.3 给 `AnnotationRow` 增加 `runId` / `evalCaseId`，给 `AnnotationQueueMeta` 增加 `source: 'production' | 'run'` 与 `runId`；运行作用域忽略 traffic 过滤但保留每行真实来源；用单测断言行字段与空集 reason [Req: 生产标注样本必须从生产会话派生且可复现]
- [x] 3.4 增加运行作用域回归测试：首问与窗口内其它会话重复时仍返回该运行会话；关联会话超过 30 条时不截断 [Req: 生产标注样本必须从生产会话派生且可复现]

## 4. 管理端接线

- [x] 4.1 更新 `aiOpsApi.getAnnotationQueue` 与前端类型：支持 `runId`、`AnnotationRow.runId/evalCaseId`、`meta.source='run'`、会话集校准 `groups`；运行 `yarn workspace @lucky/admin-next tsc --noEmit` 或等价类型检查 [Req: 生产标注样本必须从生产会话派生且可复现]
- [x] 4.2 标注页用 `useSearchParams` 读取 `runId` 并传入队列，默认导出包 `Suspense`；顶部显示当前运行与清除入口，行内显示运行/用例徽标；用页面测试断言带 runId 时请求参数与渲染 [Req: 生产标注样本必须从生产会话派生且可复现]
- [x] 4.3 评测面板在已完成运行上增加「去标注该运行会话」链接到 `/ai-ops/annotations?runId=<id>`；用组件测试断言链接只在 `COMPLETED` 出现 [Req: 生产标注样本必须从生产会话派生且可复现]
- [x] 4.4 会话集校准卡改为遍历 `groups`（族标签、每组 n/通过率/一致率/样本不足/分歧），并给运行级判官结论补 `correct` / `incorrect` / `judge_error` 文案；用页面测试断言单族与混族渲染 [Req: 判官校准必须可计算且可见]

## 5. 集成验证

- [x] 5.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与相关 Jest 套件，确认 API 侧全部通过 [Req: 判官校准必须可计算且可见]
- [x] 5.2 运行 admin-next 相关测试与构建，确认 `useSearchParams` 的 Suspense 包裹不触发构建错误 [Req: 生产标注样本必须从生产会话派生且可复现]
- [x] 5.3 本地走通「外部运行详情 → 去标注该运行会话 → 标注 ≥20 条 → 会话集校准显示 n / 人工通过率 / 判官通过率 / 一致率」；不足 20 条时确认只显示「样本不足」 [Req: 判官校准必须可计算且可见；生产标注样本必须从生产会话派生且可复现]
- [x] 5.4 运行 `openspec validate "calibration-run-scope" --strict`，确认 delta spec 与任务引用通过校验 [Req: 判官校准必须可计算且可见]

## Workflow follow-up

- 实现与验收通过后，按项目流程归档 `calibration-run-scope` 并同步主 spec。
- 归档前确认工作区中首轮配对修复已随本变更提交，不留在未提交状态。
