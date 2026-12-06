# Spec Delta

## MODIFIED Requirements

### Requirement: 管理端页面必须如实呈现失败、禁用与未知

页面 SHALL 区分「加载中」「已禁用（无权限或开关关闭）」「请求失败」「无数据」四种状态；空值与未知 SHALL 显示为「未知」或「未检查」。外部运行的覆盖率与跨运行抖动 SHALL 按服务端口径呈现，不得另算；历史运行缺少这些字段时 MUST 显示「未记录」，MUST NOT 显示 0 或「暂无」。MUST NOT 把 403 吞成成功或 `undefined`，MUST NOT 用 0 或「暂无」代替未知，MUST NOT 把前端推断当作后端事实。同一页面的汇总数字与列表 MUST 使用同一口径与同一筛选条件。

#### Scenario: 无权限访问

- **WHEN** 当前角色无权访问某写操作或评测开关关闭
- **THEN** 页面 MUST 显示禁用态与原因，MUST NOT 渲染写入口或成功提示

#### Scenario: 指标未知

- **WHEN** 后端未返回某指标或请求失败
- **THEN** 页面 MUST 显示「未知」或「未检查」，MUST NOT 显示 0

#### Scenario: 前端推断

- **WHEN** 页面根据现有字段推断出某结论
- **THEN** 该结论 MUST 标注「推断」，MUST NOT 与后端事实同等呈现

#### Scenario: 历史运行缺少覆盖率

- **WHEN** 某次运行未记录覆盖率或判定翻转率
- **THEN** 页面 MUST 显示「未记录」，MUST NOT 显示 0、MUST NOT 用其他字段推算

#### Scenario: 历史运行缺少判官状态

- **WHEN** 历史 EXTERNAL 运行未记录 `judgeUnavailable`，但存在判官失败且已判用例为 0
- **THEN** 页面 MUST 显示「判官状态未记录」，MUST NOT 显示「判官正常」，MUST NOT 展示 `0/0` 或 0% 结论

#### Scenario: 两次运行不可比

- **WHEN** 差异接口返回不可比原因
- **THEN** 页面 MUST 展示原因，MUST NOT 渲染差异数字

#### Scenario: 汇总与列表同源

- **WHEN** 页面同时展示汇总卡片与下方列表
- **THEN** 两者 MUST 使用同一筛选条件与同一统计口径，数字不一致时 MUST 解释差异来源

### Requirement: 质检证据必须可追溯

质检卡片 SHALL 展示关联链路的失败步骤、错误摘要与建议归因；匹配 MUST 优先按消息标识精确匹配，回退到会话最新时 MUST 标「近似」；链路已清理时 MUST 标「证据已过期」。MUST NOT 在无链路时伪造归因，MUST NOT 展示与当前记录不对应的链路。评测基线 MUST 以可读标识呈现运行时间、模式、用例数与通过率，MUST NOT 只展示运行标识。

#### Scenario: 精确匹配

- **WHEN** 反馈可定位到具体消息的链路
- **THEN** 卡片 MUST 展示该链路中失败步骤的错误摘要

#### Scenario: 仅会话级匹配

- **WHEN** 只能回退到会话最新链路
- **THEN** 证据 MUST 标注「近似」

#### Scenario: 链路已清理

- **WHEN** 关联链路已超过保留期被清理
- **THEN** 卡片 MUST 标注「证据已过期」，MUST NOT 展示其他链路顶替

#### Scenario: 选择评测基线

- **WHEN** 运营打开基线选择器
- **THEN** 每个选项 MUST 至少显示运行时间、模式、用例数与通过率，MUST 标记当前基线
