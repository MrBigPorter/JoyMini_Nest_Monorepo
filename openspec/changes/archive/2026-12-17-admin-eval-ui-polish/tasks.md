# Tasks

## 1. 分歧展示公共组件

- [x] 1.1 先写 `calibration-disagreement-lib` 的失败测试，覆盖：结论代码到中文标签映射（含 `unsafe`/`abstain` 与未知代码兜底）、分歧方向（判官不通过人工通过=偏严，判官通过人工不通过=偏宽，同为不通过但代码不同=结论不同）、方向筛选、标识大小写不敏感搜索、基于全量条目的计数与分布；随后实现纯函数工具并验证 `yarn workspace @lucky/admin-next test calibration-disagreement-lib` 通过 [Req: 校准分歧明细必须易读可筛]
- [x] 1.2 先写 `CalibrationDisagreementList` 组件测试，覆盖：折叠行只显示中文结论与方向且不显示英文 verdict 代码、展开显示题目/判官理由/人工备注、字段缺失或只读裁剪时不渲染对应区域且无 `undefined`/`null` 文案、方向筛选与标识搜索（顶部计数仍为全量）、初始只渲染 10 条且「加载更多」每次 +10、展示完后不再出现加载更多、复制标识调用剪贴板、仅 `conversationId` 条目显示打开会话链接；随后实现组件并验证该测试文件通过 [Req: 校准分歧明细必须易读可筛]
- [x] 1.3 在组件测试中补充剪贴板不可用时的静默降级与过滤后为空提示，并验证通过 [Req: 校准分歧明细必须易读可筛]

## 2. 三处校准分歧接入

- [x] 2.1 先更新标注页会话集校准测试断言（结构化列表、中文结论、展开理由、筛选/搜索可用），运行确认失败；再把 `annotations/page.tsx` 的分歧 `<ul>` 替换为公共组件并验证相关测试通过；如无页面级测试文件则新增；同步移除该处直接渲染 `judgeVerdict`/`humanCorrectness` 的旧代码 [Req: 校准分歧明细必须易读可筛]
- [x] 2.2 先更新 `AiQuality.test.tsx` 中样本校准卡与运行校准卡的分歧断言（结构化列表、中文结论、展开、无英文 verdict 代码），运行确认失败；再把 `eval-panel.tsx` 两处分歧 `<ul>` 替换为公共组件并验证 `AiQuality.test.tsx` 通过 [Req: 校准分歧明细必须易读可筛]

## 3. 发布与版本面板主题样式

- [x] 3.1 先更新 `DatasetPublishPanel.test.tsx`：保留现有行为断言（草稿提示、发布确认与必填原因、冻结拒绝、版本历史与回滚、只读隐藏操作、可访问名称），新增主题断言（面板与对话框使用带 `dark:` 的主题类、不含硬编码内联边框/浅色 `style`、历史项不使用逐条内联 `borderBottom`、只读/错误/激活状态使用区分主题类），运行确认新断言失败 [Req: 数据集发布与版本面板视觉必须与主题一致]
- [x] 3.2 重写 `DatasetPublishPanel.tsx` 与 `DiffCaseRow` 样式为管理端主题类，保持分组结构、文案与可访问名称不变，验证 `DatasetPublishPanel.test.tsx` 全部通过 [Req: 数据集发布与版本面板视觉必须与主题一致]

## 4. 集成验证

- [x] 4.1 运行 `yarn workspace @lucky/admin-next test` 与 `yarn workspace @lucky/admin-next check-types`，确认全部通过 [Req: 校准分歧明细必须易读可筛, 数据集发布与版本面板视觉必须与主题一致]
- [x] 4.2 经既有入口 `http://admin-dev.joyminis.com` 目检标注校准页与数据集「发布与版本」面板（浅色与深色），确认分歧列表可筛选/搜索/展开/加载更多、发布面板无叠层边框且行为不变 [Req: 校准分歧明细必须易读可筛, 数据集发布与版本面板视觉必须与主题一致]
- [x] 4.3 运行 `openspec validate "admin-eval-ui-polish" --strict`，确认通过且未新增 `docs/superpowers/specs/**` 或 `docs/superpowers/plans/**` [Req: 校准分歧明细必须易读可筛, 数据集发布与版本面板视觉必须与主题一致]

## Workflow follow-up

- 实现与验证通过后按项目流程归档本 change（`openspec archive admin-eval-ui-polish`），避免规格与代码漂移。
- 归档前如需调整展示细节，先更新本 change 的 delta spec 再改代码。
