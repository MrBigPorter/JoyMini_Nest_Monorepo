# wallet/withdrawal-limits Specification

## Purpose
规定充值/提现渠道的费率、限额与可用状态只能来自实时渠道配置，提现资格与 KYC 要求必须与可执行规则一致，钱包与 KYC 知识文档不得写死动态数值或承诺未实现的规则。

## Requirements

### Requirement: 钱包渠道费率与限额必须以实时渠道配置为准

系统 SHALL 从启用的渠道配置读取充值/提现渠道的可用性、最小/最大金额、固定金额、手续费率与固定手续费，并用于客户端展示、接口校验与 AI 回答。提现手续费 MUST 按「金额 × 手续费率 + 固定手续费」计算，实际到账 MUST 为「申请金额 − 手续费」。知识库与 AI MUST NOT 写死任何具体渠道的费率、限额或可用状态。

#### Scenario: 渠道配置变化后生效

- **WHEN** 运营修改某个渠道的最小金额、最大金额、手续费率或固定手续费
- **THEN** 客户端渠道配置接口、提现校验与 AI 渠道工具返回新值，知识库与 AI 回答不再引用旧数值

#### Scenario: 提现手续费与实际到账

- **WHEN** 用户按某渠道申请提现一笔金额
- **THEN** 系统按该渠道的手续费率与固定手续费计算手续费，实际到账为申请金额减去手续费

#### Scenario: 渠道不可用

- **WHEN** 渠道被停用或维护，或提现请求使用了非提现类型渠道
- **THEN** 客户端渠道列表不返回该渠道，提现请求被拒绝

### Requirement: 提现资格与 KYC 要求必须与执行一致

提现请求 SHALL 仅要求：最新 KYC 记录为已通过（APPROVED）、渠道启用且类型为提现、金额处于该渠道最小/最大范围内、扣除手续费后实际到账金额大于零；OTP 校验 MUST 按当前应用配置与流程执行。系统 MUST NOT 宣称存在 KYC 等级、日/月累计限额、账户名与证件名匹配、固定到账时效或 24/7 处理，除非有对应可执行规则。

#### Scenario: KYC 未通过拒绝提现

- **WHEN** 用户最新 KYC 状态不是 Approved 时申请提现
- **THEN** 系统拒绝提现并提示需先完成 KYC 认证

#### Scenario: 金额不在渠道范围内

- **WHEN** 用户申请金额低于或高于所选提现渠道的最小/最大金额
- **THEN** 系统拒绝提现并返回金额范围错误

#### Scenario: 手续费后实际到账不大于零

- **WHEN** 申请金额扣除手续费后实际到账金额小于或等于零
- **THEN** 系统拒绝提现

#### Scenario: 未实现的规则不得对外承诺

- **WHEN** 知识库或 AI 描述提现资格、限额或到账时效
- **THEN** 不得出现 KYC 等级限额、日/月累计限额、账户名匹配、固定到账时长或 24/7 处理的现行承诺

### Requirement: 钱包与 KYC 知识文档必须可治理且不写死动态规则

钱包与 KYC 知识文档 SHALL 在 frontmatter 声明 owner、effectiveDate 与 truthType，只描述稳定的流程、状态与公式；动态渠道费率、限额与可用状态 MUST 指向 App 或实时配置，审核时效 MUST 指向 App 显示的当前状态而非固定时长。一致性测试 MUST 拦截已删除的等级、固定限额、固定时效、渠道硬编码与未实现承诺。

#### Scenario: 治理元数据完整

- **WHEN** 加载钱包与 KYC 的指南及排障文档
- **THEN** 每篇文档 frontmatter 都包含 owner、effectiveDate 与 truthType，且 truthType 为 policy 或 faq

#### Scenario: 动态数值不得写死

- **WHEN** 一致性测试扫描钱包与 KYC 文档
- **THEN** 出现固定渠道费率、固定限额、固定 OTP 或审核时长、旧 KYC 等级与未实现承诺时测试失败

#### Scenario: KYC 状态口径与系统一致

- **WHEN** 文档或 AI 说明 KYC 状态
- **THEN** 状态名称与系统状态定义一致：Draft、Reviewing、Rejected、Need More Info、Approved、Auto Rejected (Risk)
