# Spec Delta

## MODIFIED Requirements

### Requirement: 政策类知识文档必须声明治理元数据
所有内置知识文档（政策、FAQ、操作指南、参考与排障）SHALL 在 YAML frontmatter 中声明 `owner`（非空负责人标识）、`effectiveDate`（YYYY-MM-DD）与 `truthType`（`policy` 或 `faq`）。解析器 MUST 保留并忽略未识别的扩展字段，MUST NOT 因新增字段导致正文解析失败。治理检查 MUST 覆盖知识目录下全部 `.md` 文档；任一缺失或非法元数据 MUST 报告违规。

#### Scenario: 政策文档带治理元数据
- **WHEN** 读取政策或 FAQ 类知识文档
- **THEN** frontmatter 含非空 `owner`、合法日期 `effectiveDate` 与 `truthType` 值（`policy` 或 `faq`）

#### Scenario: 全部内置文档覆盖治理元数据
- **WHEN** 治理检查扫描知识目录下全部 `.md` 文档
- **THEN** 每篇文档都声明非空 `owner`、合法 `effectiveDate` 与合法 `truthType`，无遗漏

#### Scenario: 缺失或非法元数据被拦截
- **WHEN** 任意内置文档缺少 `owner`/`effectiveDate`/`truthType`，或日期格式非法、`truthType` 不在允许值内
- **THEN** 治理检查报告该文档的违规项，测试或检查命令失败

## ADDED Requirements

### Requirement: 知识库治理漂移检查必须可执行并拦截违规
系统 SHALL 提供确定性的知识库治理漂移检查（可在单元测试与 CI 中运行），扫描知识目录下全部内置 `.md` 文档并报告违规。检查 MUST 至少覆盖：治理元数据缺失或非法、`docId + locale` 业务键重复、新增写死货币金额或百分比费率、回流未接地旧口径（如 `KYC Level`、`24/7`）、在 canonical 文档之外重复关键规则矩阵。已知未清理的历史文档 MUST 只能通过显式豁免登记（文件路径 + 规则 + 原因）跳过对应规则，MUST NOT 通过通配范围或隐式忽略绕过；未登记的新文件 MUST 默认受检且违规 MUST 导致检查失败。

#### Scenario: 元数据缺失的示例文档失败
- **WHEN** 治理检查收到一篇缺少 `owner`/`effectiveDate`/`truthType` 的示例文档
- **THEN** 检查返回元数据违规并使校验失败

#### Scenario: 写死动态数值被拦截
- **WHEN** 未被显式豁免的文档出现货币金额或百分比费率
- **THEN** 治理检查报告硬编码动态值违规

#### Scenario: 旧未接地口径回流被拦截
- **WHEN** 未被显式豁免的文档重新出现 `KYC Level` 或 `24/7` 等旧未接地表述
- **THEN** 治理检查报告旧口径违规

#### Scenario: 重复 canonical 规则被拦截
- **WHEN** 非 canonical 文档重复维护优惠叠加矩阵或平台处罚阶梯等 canonical 规则
- **THEN** 治理检查报告主题重复违规

#### Scenario: 历史豁免必须显式且可审计
- **WHEN** 某历史文档因尚未清理而豁免某项检查
- **THEN** 豁免登记包含文件路径、规则名与非空原因；登记项必须指向真实存在的内置文档，且未登记与已登记文档的其他违规仍会被拦截
