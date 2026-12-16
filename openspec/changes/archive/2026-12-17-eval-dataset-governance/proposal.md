# Proposal

## Why

当前评测题集分裂为「DB 中一部分、仓库 JSONL 中一部分」两套配置：e2e 默认读 DB 且失败回退 JSONL，RAG、意图、任务与会话脚本直接读 `tools/eval/**/*.jsonl`。同一道题存在两份拷贝，改一边不影响另一边；仓库文件也让测试工程师无法日常维护。管理端创建数据集只有一个名称输入框，导入只有 JSON 文本框，缺少模板、逐行校验、冻结保护与发布差异，题集数量增多后难以判断「以哪个为主」。

本变更把评测题集收敛为 DB 唯一配置源，并建立公共归一化契约、数据集治理元数据与按版本只读缓存，让测试工程师能在管理端完成创建、写用例、导入、校验与发布，让各回归入口稳定消费同一份已发布数据。

## What Changes

- 定义公共归一化用例信封与递归轻量 JSON schema：兼容旧 `{fields}`，扩展 `object`/`array` 嵌套、中文标签/说明/示例，保留未知字段，作为所有套件统一的校验与渲染依据。
- 为数据集增加治理元数据：用途、状态（`active`/`frozen`/`archived`）、负责人、来源标记、规范主集标识；冻结集后端拒绝写入，支持克隆数据集。
- 支持数据集软删除：管理端确认后标记删除并从列表隐藏，历史运行/版本/审计保留；冻结集、规范主评测集与系统 `e2e:*` 拒绝删除；删除受权限与审计约束且重复/并发删除幂等。
- 管理端数据集列表在分类与搜索结果内分页（每页 10 条），支持翻页、筛选重置页码、页码越界回退与加载失败重试。
- 管理端升级数据集创建、写用例与导入体验：预置模板创建向导、schema 驱动递归表单、CSV/JSONL/JSON 模板与上传、服务端预校验（不写库，返回行号/字段路径/错误码/中文原因、重复与留出集泄露提示、新增/更新/跳过数量）、发布前差异确认与版本历史。
- 运行前按已发布版本读取并缓存到本地 `tools/eval/.runtime/datasets/<dataset>/<versionId>/`；缓存为只读派生数据，可删重建；默认后端不可用即显式报错，仅在显式 offline 且缓存完整时运行并标记 `offline=true`。
- **BREAKING**：移除 harness 的 JSONL 降级回退与 `EVAL_DATASET_SOURCE=jsonl` 路径；既有 spec 中「JSONL 双读 / 回退快照」改为 DB 唯一配置源 + 显式离线缓存，JSONL 仅作导入导出格式。
- 一次性迁移在用题集 JSONL 为公共契约数据，经管理端 API 幂等导入并发布，规范化 diff 验证无差异后删除运行目录中的在用题集 JSONL（git 历史保留）。
- 为后续「评测小助手」保留稳定 API 边界：助手只能调用与管理端相同的 API，经预校验与人工确认，不直连 DB、不自动发布或登记基线；本期不引入模型调用。

## Capabilities

### New Capabilities

- `ai-quality/eval-dataset`: 评测题集的公共归一化用例契约、递归 schema、治理元数据与冻结/克隆/软删除、管理端列表分页与创建/导入预校验/发布差异、按版本只读缓存与各 runner 的统一消费语义。

### Modified Capabilities

- `admin-ai/quality-loop`: 修改数据集数据源相关条款，去掉 JSONL 降级回退双读，改为 DB 已发布版本唯一配置源与显式离线缓存，并存历史导入幂等和版本发布约束。

## Impact

- 后端：`apps/api/src/admin/ai-eval/eval-schema.ts`、数据集服务/控制器/DTO、Prisma schema 与迁移（数据集治理元数据与软删除字段）；预校验/差异/克隆/软删除接口；权限沿用 VIEWER 只读、ADMIN/SUPER_ADMIN 写与审计。
- 管理端：`apps/admin-next` 评测集列表分组与分页、删除确认与保护、创建向导、schema 表单、导入预览、发布差异、版本与冻结保护。
- 评测工具：新增 `tools/eval/dataset-cache.mjs`、`tools/eval/dataset_client.py`、`tools/eval/migrate-datasets.mjs`；切换 e2e、RAG、意图 replay/查重、任务、会话、校验与 benchmark 入口；移除运行目录在用题集 JSONL。
- 契约与文档：同步 `openspec/specs/admin-ai/quality-loop/spec.md` 等主 spec 与 `tools/eval/README.md`。
- 不在范围：不改检索/任务算法与指标定义，不改标注/校准页面，不清理 DB 历史 `e2e:*` 临时集，不新建独立 Suite 编排 UI，不实现 AI 小助手模型调用。
