# Tasks

## 1. 共享抽样模块

- [x] 1.1 新增 `apps/api/src/admin/ai-eval/production-sampling.ts`，提供 `mulberry32`、`seedForDate`、`utcDayRange`、`normalizeIntent`、`trafficOf`、`outcomeOf`、`stratifiedSelect`、`toTurnSamples`（复用 `evaluators/deterministic.ts` 的 `pairTurns` / `roleOf`，过滤系统消息与 `isRecalled`，合并确认卡并截断）。验证：`yarn workspace @lucky/api tsc --noEmit` 通过。[Req: 生产标注样本必须从生产会话派生且可复现]
- [x] 1.2 新增 `apps/api/src/admin/ai-eval/production-sampling.spec.ts`，覆盖同 seed 结果一致、分层轮转、drill/短会话/重复首问/unknown 语言过滤、只取有 AI 回复的轮次、撤回过滤、确认卡合并与 1000/2000 截断。验证：`yarn jest src/admin/ai-eval/production-sampling.spec.ts --runInBand` 通过。[Req: 生产标注样本必须从生产会话派生且可复现]

## 2. 队列数据源与标注作用域

- [x] 2.1 在 `apps/api/src/admin/ai-eval/annotation-labels.ts` 增加 `conversationScope(conversationId)`，返回 `conversation:<id>`，`worksheetScope` 不变。验证：service 单测断言保存作用域。[Req: 会话级标注必须可归属且与质量口径隔离]
- [x] 2.2 改 `annotation-queue.service.ts` 的 `queue()`：工作表解析不到时走生产派生，固定 5 条批量查询（复用 `common/ai/handoff-rate.ts` 的流量常量），返回行结构不变并附 `meta`；空白窗口返回 200 空集与原因，DB 失败抛 503。验证：扩展后的 service 单测通过。[Req: 生产标注样本必须从生产会话派生且可复现]
- [x] 2.3 改 `annotation-queue.service.ts` 的 `save()` 与 `exportJsonl()`：生产模式按会话重查消息、`pairTurns` 校验轮次存在（否则 404）后写 `conversationScope`；导出使用完整已标注集。验证：单测覆盖保存作用域、不存在轮次 404、导出不被分页截断。[Req: 会话级标注必须可归属且与质量口径隔离]
- [x] 2.4 扩展 `annotation-queue.service.spec.ts`：空工作表目录触发生产路径、同日重复调用 caseId 序列一致、空白窗口 200、工作表模式回归用例继续通过。验证：`yarn jest src/admin/ai-eval/annotation-queue.service.spec.ts --runInBand` 通过。[Req: 生产标注样本必须从生产会话派生且可复现]

## 3. 控制器参数

- [x] 3.1 改 `annotation-queue.controller.ts`，为 queue/save/export 透传可选 `source=production|worksheet` 与 `traffic=real|sim|all`；缺省行为保持自动回退，页面不传也正常。验证：启动本地后端后带 `?source=production&traffic=all` 请求能命中生产路径（见 5.2）。[Req: 生产标注样本必须从生产会话派生且可复现]

## 4. CLI 复用共享口径

- [x] 4.1 改 `apps/api/scripts/sample-conversations.ts` 与 `apps/api/scripts/export-annotation-worksheet.ts` 改用共享模块，CLI 参数与输出格式不变。验证：改动前保存一份 `/tmp` 输出，改动后同参数重跑，diff 仅包含预期的系统消息/撤回消息过滤差异。[Req: 生产标注样本必须从生产会话派生且可复现]

## 5. 集成验证

- [x] 5.1 运行 `yarn workspace @lucky/api tsc --noEmit --pretty` 与上述 jest 命令，全部通过。验证：命令退出码 0。[Req: 生产标注样本必须从生产会话派生且可复现]
- [x] 5.2 本地库端到端：用 `EVAL_ANNOTATION_DIR=/tmp/empty-annotations make dev-api` 启动（不改 `.env`），带管理员令牌请求 `GET /v1/admin/ai-eval/annotations/queue?traffic=all`，确认 `total > 0`、`meta.source=production`、行含真实问答；PATCH 一条后 `done` 增加。验证：curl 输出符合预期，令牌不打印。[Req: 会话级标注必须可归属且与质量口径隔离]
- [x] 5.3 生产部署后只读复核：`GET https://api.joyminis.com/v1/admin/ai-eval/annotations/queue?traffic=all&limit=5` 返回 200 且 `total > 0`（12-04 的会话仍在窗口内），页面无前端改动即可看到样本。验证：curl 输出包含 `meta.source=production`。验收记录（2026-12-05）：HTTP 200、`total=38`、`meta.source=production`。[Req: 生产标注样本必须从生产会话派生且可复现]

## Workflow follow-up

- 运行 `openspec validate annotation-production-queue --strict`。
- 提交 PR 并按项目流程合并；部署后端后执行 5.3。
- 归档 change（`openspec archive annotation-production-queue`）。
