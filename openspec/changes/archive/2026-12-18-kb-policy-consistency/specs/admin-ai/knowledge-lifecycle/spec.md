## ADDED Requirements

### Requirement: 政策类知识文档必须声明治理元数据
政策与 FAQ 类知识文档 SHALL 在 YAML frontmatter 中声明 `owner`（非空负责人标识）、`effectiveDate`（YYYY-MM-DD）与 `truthType`（`policy` 或 `faq`）。解析器 MUST 保留并忽略未识别的扩展字段，MUST NOT 因新增字段导致正文解析失败。

#### Scenario: 政策文档带治理元数据
- **WHEN** 读取政策或 FAQ 类知识文档
- **THEN** frontmatter 含非空 `owner`、合法日期 `effectiveDate` 与 `truthType` 值（`policy` 或 `faq`）

### Requirement: 优惠叠加口径必须由唯一 canonical 文档定义
优惠叠加政策 SHALL 只在 `coupon-rules` 的 Stacking Rules 章节完整定义。`promotion-rules` 及其他文档 MUST 链接引用该章节，MUST NOT 维护第二套叠加矩阵或使用与执行策略冲突的「多数 / 默认 / 永不」措辞。canonical 中的规则文本 MUST 与可执行策略摘要逐条一致，一致性测试 MUST 从策略模块生成期望而不是写死旧文案。

#### Scenario: canonical 与可执行策略一致
- **WHEN** 运行知识库一致性测试
- **THEN** `coupon-rules` 包含策略模块输出的每条规则；`promotion-rules` 包含指向 canonical 章节的链接且不含重复叠加矩阵

#### Scenario: 冲突旧文案被拦截
- **WHEN** 文档中出现「Most coupons」「Usually not」「Flash Sale + Coupon ❌ Never」或「unless explicitly stated」等旧口径
- **THEN** 一致性测试失败并指出冲突文档

### Requirement: 知识文档不得承诺代码未实现的行为
政策与 FAQ 文档 SHALL 只陈述已由代码、配置或只读接口支持的行为；MUST NOT 承诺不存在的券类型、商品排除、退券/返券、激活步骤、地区限制、固定到账时效或价格保护。具体资格、余额、库存与最终金额 MUST 引导用户查看结算页、结算预览或实时账户信息。

#### Scenario: 禁止未实现承诺
- **WHEN** 检查 `coupon-rules`、`coupon-faq`、`promotion-rules` 与 `product-faq`
- **THEN** 不包含未实现承诺或旧冲突表述，且涉及实时资格与金额的说明指向结算页或结算预览
