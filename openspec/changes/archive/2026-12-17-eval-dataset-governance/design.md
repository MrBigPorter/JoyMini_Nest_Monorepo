# Design

## Context

现状与动机见 `proposal.md`。可复用的既有基础：

- 后端已有 `AiEvalCase` 通用字段与行级版本、不可变 `EvalDatasetVersion` 快照、发布/激活/回滚、`contentHash` 幂等发布、运行钉住数据集版本、审计与角色守卫。
- 现有轻量 schema 只支持 `{fields}` 与四种原始类型；导入仅接收已解析的 `cases` 数组，管理端只提供 JSON 文本框。
- e2e 的 `dataset-source.mjs` 默认读 DB 但在失败时自动回退 JSONL 并标 degraded；RAG、意图、任务、会话、校验与 benchmark 直接读取仓库 JSONL。

## Goals / Non-Goals

**Goals:**

- DB 已发布版本成为唯一配置源；所有 harness 共用一套下载、校验与缓存实现。
- 公共用例信封与递归 schema 覆盖所有套件，扩展不破坏存量数据与历史版本。
- 管理端可完成「模板建集 → 写/导入 → 预校验 → 确认 → 发布 → 差异/回滚」闭环。
- 冻结/留出集后端保护、操作审计、运行 provenance 可追溯。
- 数据集支持软删除并从列表隐藏，历史运行/版本/审计保留；管理端列表在分类与搜索结果内分页。

**Non-Goals:**

- 不改检索、任务、判官算法与指标口径。
- 不清理 DB 内历史 `e2e:*` 数据集。
- 不做独立 Suite 编排界面，不实现 AI 小助手模型调用。
- 不删除 git 历史中的 JSONL，仅删除运行目录在用文件。
- 不做数据集物理删除，不提供软删除恢复界面，不做后端列表接口分页改造。

## Decisions

### 1. 数据集治理元数据：`AiEvalDataset.metadata Json?`

新增可空 JSON 列，形状：

```json
{
  "purpose": "rag | intent | task | conversation | ...",
  "status": "active | frozen | archived",
  "owner": "owner-id-or-name",
  "frozen": true,
  "system": false,
  "canonicalFor": "rag-e2e"
}
```

软删除状态使用独立可空列 `deletedAt`/`deletedBy`（见第 10 节），不塞进治理 `metadata`，便于列表过滤与并发条件更新。

- 选择 JSON 而非多个枚举列：治理字段仍会演进，避免每次加维度都迁移；`status` 与 `frozen` 在服务层归一化，`frozen=true` 或 `status=frozen` 任一命中即只读。
- 冻结保护放在数据集服务的统一写入口（新增、导入、编辑、软删、恢复、schema 变更、克隆目标校验），不依赖前端隐藏按钮；标注提升若写入校准数据集也走同一入口。
- 历史 `e2e:*` 不自动标记清理，仅通过 `system` 标识在列表默认收起。
- 备选：独立治理表。字段少、1:1 关系，独立表增加联表与迁移成本，不采用。

### 2. 递归轻量 schema：统一 AST，兼容 `{fields}`

在现有 `eval-schema.ts` 上扩展类型：

- 基础：`string`、`number`、`boolean`、`string[]`（保留 `maxLength`、`enum`）。
- 复合：`object`（`properties`、`required`、`additionalProperties`，默认允许未知键）、`array`（`items`、`minItems`、`maxItems`，`items` 可为任意节点）。
- 展示元信息：`title`、`description`、`placeholder`、`example`，不参与校验语义。
- 文档根既接受旧 `{ fields: Record<string, FieldSpec> }`，也接受新 `{ type: "object", properties, required?, additionalProperties? }`；内部归一化为同一递归节点，旧格式等价转换为根对象且默认 `additionalProperties=true`。
- 校验遍历 `question`、`answer`、`expectedAnswer`、`expect`、`expected`、`metadata`、`tags` 中由 schema 声明的字段；错误统一为 `{ row?, path, code, message }`，`path` 使用点号与数组下标（如 `metadata.turns[0].role`），`code` 为稳定枚举（`required`、`type`、`max_length`、`enum`、`min_items`、`max_items`、`unknown_field` 等），`message` 为中文可读原因。兼容测试原有断言时保留旧 `{ field, reason }` 投影。
- 递归深度与节点数设上限（如 16 层、500 节点）防极端 schema 拖垮校验；字段总数限制从 50 扩展为节点数上限。
- 备选：引入 JSON Schema 库。公共契约只需有限子集且需中文元信息与稳定错误码，自研轻量实现避免新依赖与错误文案漂移。

### 3. `externalKey` 生成策略

- 手写用例省略时生成 `manual:<uuid>`，编辑不变。
- 导入省略时按规范化题干（沿用 NFKC + trim + lowercase + 空白压缩）计算 `auto:<sha256前16位>`，保证重复导入幂等；同一批内该生成键冲突时按重复题干处理。
- 显式提供 `externalKey` 优先，长度上限 128、同数据集唯一；模板中保留该列并说明。

### 4. 预校验、差异与发布接口

在现有数据集控制器增加（均沿用角色守卫，读写分离）：

- `POST /datasets/:id/precheck`：输入 `{ rows, sourceFormat? }`，只读校验。返回 `{ total, validCount, errors[], warnings[], summary: { willCreate, willUpdate, willSkip } }`。错误按行聚合，字段错误含 `path/code/message`；查重检查同数据集规范化题干、跨数据集相同题干、与冻结留出集重复（命中留出集为阻断级 warning/error，按请求确认策略可显式放行并在审计记录）。不写用例、不写审计。
- `GET /datasets/:id/draft-diff`：以激活版本为基线，比较当前未删除用例与激活版本快照，返回新增/修改/删除的用例标识与字段级变化摘要，以及未发布数量。
- `PATCH /datasets/:id/metadata`：更新治理元数据；冻结/归档切换写审计。
- `POST /datasets/:id/clone`：复制 schema 与 active version（无 active 则当前有效用例），创建新数据集草稿；不创建冻结/治理状态；目标重名返回 409。
- 发布沿用 `EvalDatasetVersionService.publish`，控制器接收并审计 `reason`；发布前服务端可复核草稿仍存在，内容 hash 幂等沿用。
- 导入提交沿用现有 `import` 接口的幂等语义，接收行经与预校验相同的校验管线；预校验与提交共享同一纯函数管线，避免预览与真实结果不一致。

### 5. 导入格式解析

- 管理端解析 CSV/JSONL/JSON 为信封行数组后调用预校验；CSV 复杂单元格是 JSON 字符串，解析失败即行级错误。服务端是唯一校验权威，前端即时校验仅用于体验。
- 模板与导出由管理端基于数据集当前 schema 生成：JSONL 每行一个信封对象，CSV 列固定信封字段；模板含中文说明与示例行（示例值来自 schema `example`）。导出快照只读，不参与运行。

### 6. 共享缓存与客户端：Node 实现、Python 调用

- `tools/eval/dataset-cache.mjs` 为唯一实现，提供 CLI 与导出函数：
  - 参数：`--dataset <name|id>`（默认由各入口传入主集名）、`--version-id <id>`、`--offline`（或 `EVAL_OFFLINE=1`）、`--output-json`。
  - 解析版本：查询数据集版本接口，默认 active 已发布版本；指定 `--version-id` 时只接受属于该数据集的已发布版本。
  - 缓存路径：`tools/eval/.runtime/datasets/<datasetId>/<versionId>/`，含 `cases.jsonl` 与 `meta.json`；`meta.json` 记录 `datasetId/name/versionId/version/contentHash/rowCount/cacheSha256/fetchedAt`。`cacheSha256` 对 `cases.jsonl` 字节计算。
  - 命中判定：目录、`meta.json`、版本一致且本地文件 sha256 等于 `cacheSha256` 才命中。
  - 下载：分页拉取版本快照（兼容服务端页大小上限 200），按公共契约校验行，写入同父目录临时目录后原子 rename；并发下若目标已存在则校验其摘要，合法即复用。
  - 失败：未 `--offline` 时任何获取/校验失败均非零退出，不读旧缓存；`--offline` 只查本地合法缓存，缺失或损坏即报错。
  - 输出：返回/打印 `{ path, meta }`，日志不含 token；鉴权复用现有 `EVAL_TOKEN` 或容器签发方式。
- `tools/eval/dataset_client.py` 通过子进程调用同一 Node CLI，解析 JSON 输出并提供 Python 行适配（字段到各脚本原结构），不重复实现 HTTP/缓存逻辑。
- 备选：Node/Python 各写一份客户端。会漂移鉴权、校验与缓存规则，不采用。

### 7. Runner 切换与 provenance

- 统一参数 `--dataset`、`--version-id`、`--offline`，旧参数保留为别名并映射（如 RAG `--golden` → `--dataset`）。
- e2e `dataset-source.mjs` 改为调用共享缓存；删除 `EVAL_DATASET_SOURCE=jsonl` 与 degraded 回退，失败即抛出。保留 `report.datasetProvenance` 并补充 `datasetId/versionId/version/contentHash/offline`。
- RAG `run.py`、`faithfulness*.py` 改读缓存；`version_snapshot` 写数据集 version 与 hash。
- 意图 `replay.py`、`check_duplicates.py` 默认 `intent-golden`；`baseline.json` 的键从文件路径改为数据集名，并记录 `datasetVersionId/contentHash`；`run-replay.sh` 透传参数与 token。
- 任务、会话、校验、benchmark 同样改为读取已发布快照；manual labels、selection 等仍作为证据/临时输入参数，不迁入题集。
- `validate.py` 的 schema 校验复用公共契约规则（通过 Node CLI 或同步的 JSON schema 子集），避免两套规则。

### 8. 迁移与清理

`tools/eval/migrate-datasets.mjs` 分阶段、可重复执行：

1. `--dry-run`：读取存量 JSONL，映射为公共信封（原 `id` → `externalKey`），输出目标数据集、条数、schema、校验错误；不写库。
2. `--apply`：通过管理端数据集与导入 API 幂等创建/导入，发布并记录版本；`golden-kb` 已存在则比对 externalKey 与内容，不重建，保持 195 条与现有激活版本。
3. `--verify`：拉取 DB 激活版本规范化行，与源 JSONL 规范化结果逐行比对；无差异才打印可删除清单。
4. 人工确认后再删除运行目录在用 JSONL；冻结集导入后立即写入 `frozen` 元数据。证据/夹具文件（manual-labels、calibration、schema 示例、verdicts/corpus 等）不迁移。

### 9. 权限与审计

沿用 `JwtAuthGuard + RolesGuard`：读取 SUPER_ADMIN/ADMIN/VIEWER，写入 SUPER_ADMIN/ADMIN（含数据集软删除）。写操作沿用现有审计通道记录 actor、目标、动作、from/to、reason；重复删除不重复审计；预校验与 draft-diff 不写审计。VIEWER 写入返回 403 且无副作用。后续 AI 助手仅能调用这些 API，使用独立 actor 标识并在 metadata/审计标记辅助来源，本期不开放模型路径。

### 10. 数据集软删除与保护

- 新增 Prisma 迁移为 `AiEvalDataset` 增加可空 `deletedAt DateTime?` 与 `deletedBy String?`；默认列表查询增加 `deletedAt: null`，不影响历史运行/版本对数据集的按 id 引用。
- 新增 `DELETE /v1/admin/ai-eval/datasets/:id`（ADMIN/SUPER_ADMIN）：在事务内读取数据集；已删除则直接返回成功且不写审计（幂等）；冻结、`canonicalFor` 规范主集、系统 `e2e:*`（`system` 或名称前缀 `e2e:`）返回 400；否则执行条件更新 `updateMany({ where: { id, deletedAt: null }, data: { deletedAt, deletedBy } })`，仅当受影响行数为 1 时写审计（动作、actor、目标、原因）。受影响为 0 视为并发已删除，返回成功且不重复审计。
- 所有写入口统一经过 `assertDatasetWritable`：先拒绝 `deletedAt != null` 的数据集（编辑、新增/删除/恢复用例、导入、发布、克隆源），再检查系统与冻结保护；已删除数据集仍允许按 id 读取历史版本、运行与审计。
- 管理端详情抽屉提供删除操作，仅普通/自建集可点击；点击后弹确认框，展示数据集名称与用例数，确认调用删除接口并刷新列表、关闭抽屉；取消不请求接口。

### 11. 管理端数据集列表分页与失败态

- 分页在前端完成，不改现有数据集列表接口契约。`DatasetListPanel` 对当前分类与搜索过滤后的数据集按 `pageSize = 10` 切片展示，底部分页条显示「第 x / y 页 · 共 N 个」与上一页/下一页，边界按钮禁用。
- 页码为组件本地状态：切换分类或修改搜索词时重置为第 1 页；数据集数量变化（如删除、刷新）后按总页数夹紧，当前页为空时回退到最后一个有效页，避免空白页。
- 列表请求失败时在列表区域显示明确错误与重试按钮，重试触发 `refreshDatasets`；失败态不渲染旧页卡片，避免半页旧数据误导。

## Risks / Trade-offs

- [递归 schema 过于复杂导致校验与表单难维护] → 限制支持节点子集与深度/节点上限，表单提供原始 JSON 兜底，错误路径统一。
- [CSV 复杂单元格 JSON 容易写错] → 模板提供示例与中文说明，预校验返回行号+字段路径+修正提示，前端提供错误下载。
- [schema 变更使存量草稿不合法] → 变更前预校验并展示不合法行；历史版本快照不可变，仅影响后续写入。
- [导入半批失败造成困惑] → 预校验与确认预览、强调幂等 externalKey 与可重试；提交结果为逐条计数，重复提交跳过已写入相同内容。
- [跨数据集查重成本随数据量增长] → 预校验按规范化题干批量查询并使用现有题干索引/分组查询；必要时限制单批 100 条（沿用现有上限）。
- [缓存并发写损坏] → 版本目录不可变、临时目录原子 rename、读取前 sha256 校验；损坏即重下。
- [离线模式读到过期版本] → 报告强制记录 `versionId/contentHash/offline`，基线登记要求不得为 offline 运行（沿用降级禁止规则）。
- [删除 JSONL 后历史脚本/报告不可读] → 先通过规范化 diff 验证，报告按钉住版本保存 provenance，旧报告仍可从 git 历史与 DB 读取；删除前人工确认。
- [冻结保护遗漏内部写入口如标注提升] → 所有用例写入收敛到数据集服务的统一入口并补测试覆盖。
- [软删除误删冻结/留出或系统证据集] → 后端统一保护检查拒绝冻结、规范主集与系统集，前端仅对可删集展示入口并二次确认。
- [并发或重复删除重复写审计] → 事务内按 `deletedAt: null` 条件更新，仅成功写入者记审计；重复请求幂等返回。
- [分页后删除导致空白页] → 页码按总数动态夹紧，筛选变化重置第 1 页并补组件测试。

## Migration Plan

1. 先发布后端迁移与兼容接口，`AiEvalDataset.metadata` 可空，旧数据无影响。
2. 执行迁移脚本 `--dry-run` → `--apply` → `--verify`，核对条数、版本、externalKey 与规范化 diff。
3. 切换共享缓存与各 runner；按入口逐个冒烟（小型 e2e/RAG/replay/task/conversation），确认 provenance 字段存在。
4. 删除运行目录在用题集 JSONL，更新 README 与主 spec；保留导出/备份工具。
5. 回滚策略：后端 schema 列可空，回退应用代码不破坏旧数据；数据集版本回滚只切激活指针；缓存在 `.runtime` 可随时删除重建。
