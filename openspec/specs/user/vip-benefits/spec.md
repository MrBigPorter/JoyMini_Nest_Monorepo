# user/vip-benefits Specification

## Purpose
规定用户 VIP 等级字段的真实含义与对外口径：当前系统只存储并展示 `vipLevel`，没有已实现的会员等级体系、升降级规则或权益；知识库与 AI 不得承诺未兑现的 VIP 权益。

## Requirements

### Requirement: VIP 等级字段必须按真实存储与展示语义描述

系统 SHALL 将 `User.vipLevel` 作为用户资料中的数值等级字段存储（默认 0），并在个人资料与管理端展示；当前展示标签为 0 普通会员、1–3 为 VIP1–VIP3。知识库 MUST NOT 将 `vipLevel` 描述为存在已实现的等级门槛、有效期、自动升级/续期/降级、消费统计进度或权益兑现。当前代码中没有 VIP 折扣、免运费、生日券、优先客服、提前抢购、返现、免费退货运费、专属客户经理或 VIP 专属活动等规则，相关文档 MUST NOT 将这些作为现行权益描述。

#### Scenario: 查看个人资料中的 VIP 等级

- **WHEN** 用户调用资料查询或查看个人资料
- **THEN** 返回 `vipLevel` 数值；AI 只能如实展示该数值/等级标签，不能据此推断或编造折扣、返现或优先服务等权益

#### Scenario: 询问如何成为 VIP 或会员费

- **WHEN** 用户询问 VIP 等级门槛、升级方式、有效期、会员费或降级规则
- **THEN** 回答说明当前没有可确认的 VIP 等级门槛/付费会员规则，不得编造订单数、消费金额、有效期或费用

### Requirement: VIP 知识文档与 AI 回答不得承诺未实现权益

`user/vip-benefits.en.md` SHALL 在 frontmatter 声明 `owner`、`effectiveDate` 与 `truthType`，正文 MUST 说明当前没有已实现的 VIP 等级计算与权益兑现，任何具体权益以 App 官方公告或客服确认为准。一致性测试 MUST 拦截旧五档等级表、权益矩阵、固定百分比/金额、免运费、生日券、优先客服、提前抢购、返现、专属客户经理与专属活动等旧文案。用户提示词 MUST 约束不得编造 VIP 权益、等级门槛或有效期。

#### Scenario: VIP 文档治理元数据完整

- **WHEN** 加载 `user/vip-benefits.en.md`
- **THEN** frontmatter 包含非空 `owner`、合法 `effectiveDate` 与 `truthType`

#### Scenario: 旧 VIP 权益承诺被拦截

- **WHEN** 一致性测试扫描 VIP 知识文档
- **THEN** 出现 Bronze/Silver/Gold/Platinum/Diamond、折扣百分比、免运费、生日券、优先客服、提前抢购、返现、免费退货运费、专属客户经理、专属活动、订单/消费门槛或固定有效期等文案时测试失败

#### Scenario: AI 不编造 VIP 权益

- **WHEN** 用户询问 VIP 权益、升级条件或折扣
- **THEN** AI 仅依据资料字段与知识文档回答当前无可确认权益，不承诺折扣、返现、免运费或优先服务
