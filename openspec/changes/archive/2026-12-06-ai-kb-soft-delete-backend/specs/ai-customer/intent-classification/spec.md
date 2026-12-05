# Spec Delta

## ADDED Requirements

### Requirement: human_support 不得出现在注册表、示例或分类逻辑中

系统 SHALL 从意图注册表、示例导入与分类逻辑中移除 human_support；转人工 MUST 继续由规则或情绪触发；历史残留行 MUST 通过默认 dry-run、显式 `--apply` 的清理命令移除。

#### Scenario: 分类不返回 human_support

- **WHEN** 用户输入命中转人工条件
- **THEN** 分类结果不出现 human_support 标签，转人工仍由既有规则触发

#### Scenario: 清理命令默认只预览

- **WHEN** 执行 human_support 清理命令且未传 `--apply`
- **THEN** 命令只打印将删除的行数与样本，不修改任何数据

#### Scenario: 显式应用清理

- **WHEN** 执行清理命令并传入 `--apply`
- **THEN** 三张意图表中 human_support 的残留行被删除，重复执行不报错

#### Scenario: 转人工行为不变

- **WHEN** 用户表达退款、投诉等触发转人工的诉求
- **THEN** 系统仍按既有规则转人工，不依赖 human_support 示例或分数惩罚
