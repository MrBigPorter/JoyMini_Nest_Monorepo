# Spec Delta

## MODIFIED Requirements

### Requirement: DB 必须是默认数据源，JSONL 仅导入导出

评测 harness SHALL 从 DB 已发布数据集版本读取数据，JSONL MUST 仅用于导入与导出。显式请求以 JSONL 作为运行数据源时 MUST 明确拒绝并说明原因；后端读取失败时 MUST 按 ai-quality/eval-dataset 的离线缓存规则处理，MUST NOT 自动回退到仓库 JSONL。

#### Scenario: 默认读取

- **WHEN** 未显式设置数据源
- **THEN** 数据集来自 DB 的已发布激活版本，报告标注来源为 DB 并记录版本与内容哈希

#### Scenario: 导出再导入

- **WHEN** 把 DB 数据集导出为 JSONL 后重新导入
- **THEN** 用例不重复，计数与内容与导出前一致

#### Scenario: 显式切 JSONL

- **WHEN** 显式请求以 JSONL 作为运行数据源
- **THEN** 系统 MUST 明确拒绝并说明 JSONL 仅用于导入导出，MUST NOT 读取 JSONL 运行

## REMOVED Requirements

### Requirement: 数据集导入必须幂等且可整体回退

**Reason**: JSONL 双读开关与整体回退路径取消，DB 成为唯一配置源；幂等导入与版本回滚能力由 ai-quality/eval-dataset 规范承接。

**Migration**: 使用 ai-quality/eval-dataset 的「数据集导入必须提供模板、模板下载与多格式上传」「数据集发布前必须展示相对激活版本的差异」；回退改用数据集版本激活指针切换，不再切换 JSONL 数据源。

### Requirement: 配置读取必须显式降级

**Reason**: 主数据源失败时自动回退 JSONL 或内置快照会让旧配置冒充当前配置，且与 DB 唯一配置源冲突。

**Migration**: 后端不可用时默认明确报错；需要离线复现时显式启用离线模式，仅使用目标已发布版本的完整本地缓存并标记 `offline=true`，详见 ai-quality/eval-dataset。

### Requirement: 主源切换必须先双读比对且可回切

**Reason**: 运行时不再保留 DB/JSONL 数据源切换开关；一次性迁移的规范化逐行比对取代运行期双读，版本回滚由激活指针负责。

**Migration**: 存量迁移删除 JSONL 前完成 DB 已发布版本与 JSONL 的规范化逐行比对，不一致即停止；运行期只读已发布版本，回滚通过激活旧版本实现。
