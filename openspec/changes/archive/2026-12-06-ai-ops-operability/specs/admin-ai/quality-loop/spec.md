# Spec Delta

## MODIFIED Requirements

### Requirement: 知识质量分必须区分解析质量与有效性

知识侧 SHALL 分别呈现解析质量（结构检查通过情况）与有效性（检索命中与引用正确）；解析质量 MUST 展示通过与否及各项检查明细，分档 MUST 与通过判据同源；版本 MUST 区分生效版本与最新写入版本。MUST NOT 把解析分称作检索质量，MUST NOT 用分档阈值替代通过判据，MUST NOT 让「当前版本」有两种含义。列表一行 MUST 只呈现一个质量口径并标注量纲；解析检查未采集时 MUST 显示「未采集」，MUST NOT 显示 100 分。双源相似度与审核结果 MUST 带版本与生成时间；正文已更新而审核结果版本落后时 MUST 标记「已过期」，MUST NOT 作为当前质量展示。

#### Scenario: 文档解析检查

- **WHEN** 查看某知识文档
- **THEN** 页面 MUST 展示解析通过情况与四项检查明细，MUST NOT 只给一个百分制总分

#### Scenario: 版本语义

- **WHEN** 页面展示版本
- **THEN** 生效版本与最新写入版本 MUST 分别标注

#### Scenario: 解析检查未采集

- **WHEN** 文档没有解析检查明细
- **THEN** 质量列 MUST 显示「未采集」，MUST NOT 显示 100 分或绿色通过

#### Scenario: 单行单一口径

- **WHEN** 同一文档同时存在解析分与审核相似度
- **THEN** 列表 MUST 只显示其中一种并标注量纲，另一种 MUST 放在校对视图内展示

#### Scenario: 正文更新后审核结果过期

- **WHEN** 文档正文已更新，审核结果仍对应旧版本
- **THEN** 审核结果 MUST 标记「已过期」或不再展示，MUST NOT 继续作为当前质量分值
