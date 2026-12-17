# Spec Delta

## ADDED Requirements

### Requirement: 钱包与 KYC 回答必须以真实状态和配置为准

AI 客服 SHALL 在回答钱包或 KYC 的具体状态、金额、限额、手续费或资格前，使用工具结果或实时渠道配置；KYC 状态码 MUST 与系统状态定义一致（0 Draft、1 Reviewing、2 Rejected、3 Need More Info、4 Approved、5 Auto Rejected (Risk)）。回答 MUST NOT 承诺固定审核时长、KYC 等级、未实现的提现限额或账户名匹配，也 MUST NOT 写死渠道费率与限额。工具失败或缺失时 MUST 引导用户查看 App 或以 App 显示为准。

#### Scenario: KYC 状态查询

- **WHEN** 用户询问自己的 KYC 状态，工具返回状态码 4
- **THEN** 回答说明状态为 Approved，并给出与服务端状态定义一致的含义和下一步

#### Scenario: 审核时长问题

- **WHEN** 用户询问实名认证审核需要多久
- **THEN** 回答不给出固定工作日承诺，说明以 App 显示的当前状态为准，长时间未更新可联系客服

#### Scenario: 渠道费率与限额问题

- **WHEN** 用户询问某个提现渠道的手续费或最小/最大金额
- **THEN** 回答引用实时渠道工具返回的启用渠道配置，不引用知识库中的固定数值，并说明手续费与实际到账的计算方式

#### Scenario: 工具失败或不可用

- **WHEN** 钱包或 KYC 工具调用失败，或本轮没有工具结果
- **THEN** 回答不编造状态、金额或限额，引导用户查看 App 或以 App 显示为准

#### Scenario: 策略兜底不承诺固定审核时长

- **WHEN** AI 运行时失败且命中实名认证审核时长兜底话术
- **THEN** 兜底回复不包含固定工作日承诺，改为以 App 显示状态为准并引导未提交用户去 App 提交资料
