# Design

## Context

见 proposal.md — Why。现状（已核实）：

- 判官校准分歧在三处各自内联渲染：`apps/admin-next/src/app/(dashboard)/ai-ops/annotations/page.tsx`（会话集卡片 `group.disagreements`）、`apps/admin-next/src/components/ai-ops/eval-panel.tsx`（样本校准卡 `sampleCalibrationCard.disagreements` 与运行校准卡 `calibrationCard.disagreements`）。三处都用 `<ul>` 直接拼一整行文本，外层限高滚动，结论对多数值直接打印英文 verdict 代码，没有展开、筛选、搜索或分批。
- 三处数据都来自同一个接口字段 `RunCalibrationDisagreement`（`apps/admin-next/src/type/types.ts`）：`caseId`、`conversationId?`、`question?`、`judgeVerdict`、`humanCorrectness`、`judgeReason?`、`humanComment`、`labelerId`。只读角色下后端会剥离 `judgeReason`、`humanComment`、`question`。
- 中文结论标签已有 `RESULT_VERDICT_LABELS`（`apps/admin-next/src/components/ai-ops/quality-shared.tsx`），覆盖 `solved/partial/unsolved/correct/incorrect/judge_error`；人工侧还有 `unsafe/abstain` 两个值未收录。
- `apps/admin-next/src/components/ai-ops/dataset-governance/DatasetPublishPanel.tsx` 整块使用内联 `style` 与硬编码 `#e5e7eb` / `#d1d5db` / `#6b7280` 等浅色值，圆角与间距写死，无深色适配；外层面板、发布确认区、版本历史逐层叠边框。同一抽屉其他卡片使用 `rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900` 这类主题类（参考 `DatasetImportPanel.tsx`）。

不改接口、后端、数据库、评测口径。

## Goals / Non-Goals

**Goals:**

- 用一份公共展示组件替代三处分歧渲染，视觉与交互完全一致；组件只消费现有字段，不新增请求。
- 分歧列表先看分布、再筛方向/搜标识、最后按需展开看完整理由；默认折叠、分批渲染，长列表不撑爆页面。
- 发布与版本面板改用与抽屉其余卡片一致的主题样式类，浅/深色都正确，同时保留现有行为与可访问名称。

**Non-Goals:**

- 不改后端校准计算、一致率口径、字段裁剪逻辑；不调整接口返回字段。
- 不改 `RunCalibrationDisagreement` 类型与 `quality-shared.tsx` 现有导出的语义。
- 不做「待抽查」等无数据来源的功能，不新增持久化（筛选/展开状态仅组件内）。
- 不改发布、差异预览、版本历史、回滚的业务请求与回调；不重排 `DatasetPublishPanel` 的分组结构以外内容。

## Decisions

### D1. 抽一个无数据依赖的公共组件 + 纯函数工具

- 新增 `apps/admin-next/src/components/ai-ops/CalibrationDisagreementList.tsx`（默认展示组件）与同目录 `calibration-disagreement-lib.ts`（纯函数：结论中文标签、分歧方向、筛选/搜索/计数）。三处只替换渲染块，props 为 `disagreements: RunCalibrationDisagreement[]` 与可选 `emptyNote`。
- 备选：把状态和逻辑直接写进每个调用点。会重复三份状态机且后续再改还要三处同步，不选。
- 备选：引入通用 Table 组件或虚拟列表库。当前单组分歧量级在几十到几百条，分批渲染 10 条足够，不引入新依赖。

### D2. 分歧方向按二元「通过」口径计算

- 定义：判官通过 = `judgeVerdict` ∈ {`solved`, `correct`}；人工通过 = `humanCorrectness` ∈ {`solved`, `correct`}。
  - 判官不通过、人工通过 → `strict`（标签「判官偏严」）。
  - 判官通过、人工不通过 → `lenient`（标签「判官偏宽」）。
  - 两侧通过性相同但结论代码不同（如 `partial` vs `unsolved`）→ `other`（标签「结论不同」）。
- 标签与颜色：偏严用 amber 系，偏宽用 sky 系，其他用 gray 系，均带深色变体。
- 顶部汇总基于**全部分歧**（不受筛选/搜索影响）：`共 N 条 · 判官偏严 X · 判官偏宽 Y`，`other` 数量大于 0 时才额外显示「结论不同 Z」。
- 筛选控件选项：全部 / 判官偏严 / 判官偏宽 / 结论不同（仅当存在 `other` 条目时出现）。搜索对 `conversationId`、`caseId` 做大小写不敏感的包含匹配。
- 备选：按「判官与人工是否一致」布尔值判断方向。无法区分「偏严/偏宽」两种不同风险，不选。

### D3. 折叠行 + 按需展开 + 分批渲染

- 每条折叠行：方向徽标、标识（`conversationId` 存在时前缀「会话」，否则「用例」）、判官结论与人工结论的中文标签（如「判官 部分解决 / 人工 解决」），不出现英文 verdict 代码（未知代码才原样兜底）。
- 展开区：题目（`question` 非空才渲染）、完整判官理由（`judgeReason` 非空才渲染）、人工备注（`humanComment` 非空才渲染）；操作区始终有「复制标识」按钮，`conversationId` 存在时额外有「打开会话」链接（`/ai-ops/context?conversationId=<encodeURIComponent(id)>`，与 traces 页现有会话链接一致）；仅 `caseId` 的条目只提供复制。
- 复制使用 `navigator.clipboard.writeText`，成功时短暂把按钮文字切换为「已复制」，失败或剪贴板不可用时静默不抛错（保持现有页面不因权限报错）。
- 状态：`direction`、`keyword`、`expandedKey: string | null`（同时只展开一条，降低视觉噪音）、`visibleCount`（初始 10）。`direction` 或 `keyword` 变化时 `visibleCount` 重置为 10；列表派生用 `useMemo`。过滤后为空时显示「没有匹配的分歧」。
- 行 key 沿用现有 `${conversationId ?? caseId}-${labelerId}`，同 key 重复时追加序号兜底。
- 分页：`filtered.slice(0, visibleCount)`，未显示完时底部提供「加载更多」按钮（每次 +10）；显示完不再渲染按钮。
- 只读降级：字段缺失或被后端裁剪时对应区域不渲染，不写 `undefined`/`null`；组件无权限判断。

### D4. 三处调用点替换

- `annotations/page.tsx` 会话集卡片：把 `<ul>` 整块替换为 `<CalibrationDisagreementList disagreements={group.disagreements} />`。
- `eval-panel.tsx` 样本校准卡、运行校准卡：同样替换；两处原有 `会话`/`用例` 前缀差异由组件按 `conversationId` 是否存在自动决定。
- 移除三处对 `RESULT_VERDICT_LABELS` 的直接引用（若同文件其他地方仍用则保留 import）。

### D5. 发布与版本面板改用主题样式类

- 外层容器：`rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900`（与抽屉内其余卡片一致），去掉外层内联 `style`。
- 发布确认对话框：保留 `role="dialog"` 与 `aria-label="发布数据集版本"`；样式改为 `rounded-xl border border-gray-200 bg-white p-4 dark:border-white/10 dark:bg-gray-900`，去掉 `#fafafa`/`#d1d5db` 硬编码；错误提示用 `role="alert"` + red 主题类。
- 版本历史与差异预览：历史区不再额外套一层粗边框，改用与面板一致的分组容器 `rounded-lg border border-gray-100 p-3 dark:border-white/10`；列表项删除逐条 `borderBottom` 内联样式，改用 `divide-y divide-gray-100 dark:divide-white/10`；`DiffCaseRow` 的内联颜色改为 gray/amber/emerald 主题类并带 `dark:` 变体。
- 状态区分：草稿一致/成功提示用 emerald 主题类；不一致/草稿待发布用 amber 主题类；只读原因用 gray/amber 提示；失败用 red 主题类。保留现有文案与可访问名称（「版本与发布」「草稿与当前激活版本一致」「发布版本」「数据集版本历史」「发布数据集版本」「发布原因」「版本历史」「当前激活版本」「回滚到此版本」）。
- 备选：只在现有内联样式上补深色分支。仍然硬编码颜色且无法跟随主题类统一，不选。

## Risks / Trade-offs

- [测试对样式的断言易脆弱] → 组件与发布面板测试只断言行为、可访问名称、文案和「无硬编码内联边框」这类稳定信号（如容器 class 含 `dark:`、元素 `style` 不含 `border`），不逐条断言全部 class 字符串。
- [展开时同时只展开一条，用户可能想对比两条] → 需求以快速扫描与定位为主，单条展开减少纵向长度；如需多条可后续调整，不影响规格。
- [剪贴板 API 在非安全上下文不可用] → 捕获异常并保持按钮文案不变，不弹错误。
- [未知 verdict 代码仍可能显示英文] → 只对未收录的新代码兜底原样显示，收录值全部走中文标签；不吞掉未知值以免掩盖后端新枚举。
- [发布面板去掉内联样式可能改变既有布局细节] → 保持 DOM 分组与所有可访问名称、按钮顺序不变，靠现有行为测试与本地页面目检确认。

## Migration Plan

纯前端展示层改动，无数据迁移。合并后随 admin-next 正常构建发布；如出现视觉回归，回滚本次提交即可。
