# Tasks

## 1. 管理端创建入口（G1 / G2）

- [x] 1.1 在 `eval-config-panel.tsx` 的判官页新增「新建判官」入口（仅 canWrite 渲染），表单提交 `createEvaluator`；验证：本地页面新建 key 后出现 CUSTOM 判官 v1，重复 key 提交返回 409 且列表不新增 `[Req: 评测配置必须提供判官与规则的新建入口]`
- [x] 1.2 将规则页空态替换为「新建规则」表单，并在有规则时保留顶部入口，提交 `appendRuleVersion`（expectedVersion: 0）；验证：空列表新建 ruleKey 后出现 v1 且可指派判官，重复提交返回 409 `[Req: 评测配置必须提供判官与规则的新建入口]`
- [x] 1.3 内置判官的「复制为新版本」按钮不渲染（`source !== 'BUILTIN'`），CUSTOM 判官保留；验证：页面内置判官卡片只有版本历史/停用，CUSTOM 卡片有复制 `[Req: 内置判官必须只读]`
- [x] 1.4 补 Jest 用例锁定内置判官复制返回 400；验证：`yarn workspace @lucky/api jest src/admin/ai-eval` 对应用例通过 `[Req: 内置判官必须只读]`

## 2. 内部运行版本快照（G3）

- [x] 2.1 `AiEvalDatasetService.startRun` 注入 `EvalDatasetVersionService`，创建 run 前发布并写入 `datasetVersionId`；验证：管理端启动运行后数据库该 run 的 `dataset_version_id` 非空，重复启动同内容复用同一版本 `[Req: 运行与报告必须展示钉住的版本与模型]`
- [x] 2.2 `buildPinnedVersions` 返回 `taskJudge`（run 行的 judgeSpecVersion/judgeModel/judgeVendor），运行详情展示数据集版本与判官版本/模型；验证：新运行显示数据集 vN 与 task-judge 模型，历史 run 仍显示未记录 `[Req: 运行与报告必须展示钉住的版本与模型]`
- [x] 2.3 补 API 测试断言内部运行快照字段；验证：`yarn workspace @lucky/api jest src/admin/ai-eval` 对应用例通过 `[Req: 运行与报告必须展示钉住的版本与模型]`

## 3. 用例版本历史刷新（G4）

- [x] 3.1 编辑、软删、恢复用例成功后，若版本历史面板正展开则重新拉取 `listCaseVersions`；验证：恢复软删用例后展开面板立即显示结束时间清空，编辑后立即出现新版本 `[Req: 用例写操作后页面状态必须与版本历史一致]`

## 4. 运行结果上下文（G5）

- [x] 4.1 运行详情展示用例总数、判定成功数与判官失败率，并在 `judged < 20` 时显示「不构成发版证据」标注；验证：3 条样本运行出现标注，20 条以上运行不出现 `[Req: 运行结果必须提供样本量与低分行动上下文]`
- [x] 4.2 未选基线时提供「选择对比基线」入口（滚动到启动区），unsolved/partial 结果可展开原始回答与预期答案并提供「发起新运行」；验证：本地页面点击入口定位到基线下拉，低分行可展开并启动新运行 `[Req: 运行结果必须提供样本量与低分行动上下文]`

## 5. 并发与幂等回归（D6）

- [x] 5.1 为判官重复创建（唯一键 409）与同一 ruleKey 并发追加（不产生重复版本）补测试；验证：`yarn workspace @lucky/api jest src/admin/ai-eval` 对应用例通过 `[Req: 配置写操作必须乐观并发且幂等]`

## 6. 集成验证

- [x] 6.1 类型检查与本地全链路手测：`yarn workspace @lucky/api tsc --noEmit --pretty` 通过；在 `http://admin-dev.joyminis.com` 走完新建判官 → 新建规则 → 指派 → 启动运行 → 查看钉住版本/样本量提示 `[Req: 评测配置必须提供判官与规则的新建入口]`
- [x] 6.2 运行 `openspec validate "eval-config-console-gaps" --strict` 通过 `[Req: 运行与报告必须展示钉住的版本与模型]`

## Workflow follow-up

- 实现与验证完成后执行 `openspec archive "eval-config-console-gaps"`，将 delta 合并进 `openspec/specs/admin-ai/quality-loop/spec.md`。
