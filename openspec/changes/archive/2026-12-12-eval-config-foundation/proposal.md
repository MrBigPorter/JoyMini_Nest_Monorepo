# Proposal

## Why

评测的配置对象目前散落在三处：判官 prompt、输入规范与指标口径写死在代码常量里，数据集与预期答案写死在仓库 JSONL 里，运行结果才落在 DB。结果是换判官口径、换模型、改预期答案都必须发版，数据集不能在线编辑，也没有版本与回滚。

本轮不改变任何判分行为，先把「配置对象 + 不可变版本 + 可回退导入」的底座立起来，为后续数据集主源（I2）、多判官（I3）与管理端配置面（I4）提供可验收的锚点。

## What Changes

- 新增评测配置实体：判官（evaluator）、判官版本、评测规则、规则到判官的指派、判官分数记录；版本只增不改，回滚只切换激活指针。
- 预置两个内置判官：`strict-v2`（忠实度）与 `correctness-v1`（答案正确性），各一条 v1；预置幂等、并发安全、不可删除、只能停用。
- 数据集新增输入 schema 与期望输出 schema，导入与写入按 schema 校验；用例新增行级版本、软删恢复与一等 `expectedAnswer` 字段。
- 新增幂等导入：把 195 条 golden 用例（163 正 / 32 负）导入 DB，重导不产生重复，不覆盖被运行引用的历史版本。
- 新增 JSONL 双读开关：默认仍读 JSONL；打开后从 DB 读取。DB 读取失败时显式降级并标注来源，降级数据不得启动运行或登记基线。
- 判官、规则、数据集 schema 的写操作落审计。

不改变：判官 prompt 文本、判官输入 hash、指标口径与版本、运行结果数值、管理端页面（留到 I4）。

## Capabilities

### New Capabilities

（无。本轮不新建 capability。）

### Modified Capabilities

- `admin-ai/quality-loop`: 新增 6 条 Requirement，覆盖评测配置对象版本化、内置判官预置、数据集 schema、用例行级版本、幂等导入与可回退、读取降级。既有要求（判官标准版本化随运行留存、批量导入、用例限长查重、`expect` 唯一权威、基线准入）保持不变。

## Impact

- **DB**：新增 5 张评测配置表；`ai_eval_datasets` 增加两个 schema 字段；`ai_eval_cases` 增加版本、软删与 `expectedAnswer` 字段；新增迁移与幂等回填。
- **API**：`admin/ai-eval` 增加 evaluator 版本读写、数据集导入、schema 校验与按来源读取用例；现有数据集/用例接口的删除语义改为软删，列表默认只返回有效行。
- **Harness**：`tools/eval/e2e` 增加 DB 读取与导入路径，开关默认仍为 JSONL；新增双读一致性与降级测试。
- **不涉及**：`apps/admin-next` 页面、Flutter、生产部署、env 与 workflow 变更。
