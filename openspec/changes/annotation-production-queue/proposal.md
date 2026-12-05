# Proposal

## Why

生产管理端 `/ai-ops/annotations` 页面为空：标注队列只读取本地 `tools/eval/conversation/annotations/worksheet-*.jsonl`，而生产镜像不打包 `tools/`，运营无法标注任何线上会话。样本必须改为在请求时从生产库派生，才能让标注能力真正可用，且不依赖运行环境里的文件。

## What Changes

- 标注队列在解析不到本地工作表时，自动从生产库的 `Conversation` / `ChatMessage` / `AiTrace` / `AiAnswerFeedback` 派生样本（工作表模式保留，行为不变）。
- 样本口径复用现有脚本规则：UTC 时间窗口、SUPPORT 会话、排除 drill/空会话/少于 2 条消息/重复首问、`language × outcome` 分层、确定性种子、每会话最多 2 轮。
- 每行记录会话 id、轮次、问/答、意图、语言与流量来源（`real`/`sim`）；本项目当前视测试流量为真实业务流量，默认全部纳入。
- 标注以 `conversation:<会话id>` 为作用域落 `AiEvalAnnotation`，同会话同轮同标注者唯一；会话级标注仅用于运营复核与导出，**MUST NOT** 进入任何质量指标或判官校准。
- 空白窗口返回 200 空集与原因；数据库查询失败返回 503 可读消息；导出使用完整已标注集，不套分页。
- 不改前端页面、不改数据库 schema、不改模拟器与 e2e harness、不改质量指标与校准逻辑。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `admin-ai/quality-loop`: 新增一条 Requirement，规定无本地工作表时标注样本来自生产会话、可复现、以会话为作用域，并明确会话级标注不进入指标或校准；既有「标注必须可归属且不污染指标」保持不变。

## Impact

- 代码：`apps/api/src/admin/ai-eval/`（队列服务、控制器、新增抽样模块）与 `apps/api/scripts/`（改为复用共享抽样函数）。
- API：`GET /v1/admin/ai-eval/annotations/queue`、`PATCH /:caseId/:turn`、`GET /export` 增加可选 `source` / `traffic` 参数；无参数时自动回退，页面无需改动。
- 数据库：只读写既有 `Conversation` / `ChatMessage` / `AiTrace` / `AiAnswerFeedback` / `AiEvalAnnotation`，无迁移。
- 依赖与系统：不新增依赖；不改变指标、校准、评测运行与部署配置。
