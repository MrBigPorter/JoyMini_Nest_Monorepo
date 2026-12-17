# Proposal: kb-policy-governance

## Why

P3–P4c 已把优惠、钱包/KYC、订单售后、抽奖与 VIP 文档校准到代码与配置，但治理本身仍靠各域名测试零散约束：

- `owner` / `effectiveDate` / `truthType` 只覆盖已审计的 15 篇文档，其余 12 篇内置文档缺失元数据。
- 写死动态数值（渠道费率、固定金额、百分比）与未接地旧口径（如 KYC Level、24/7）只能靠人工发现；新增文档或回退文案不会被统一检查拦截。
- 同一主题的 canonical 规则（如优惠叠加矩阵、平台处罚阶梯）没有全局重复检测，后续文档可能重新写第二套矩阵。
- 审核与漂移检查没有可执行、可单元测试的治理模块；CI 目前只跑零散域名一致性测试。

本变更把治理规则固化为全量元数据要求与确定性漂移检查，为 P5 全量复测与后续维护提供门禁。

## What Changes

- 为全部内置知识文档补齐 YAML frontmatter 治理元数据 `owner`、`effectiveDate`、`truthType`（`policy` 或 `faq`）。
- 新增治理模块与漂移检查：扫描全部内置 `.md`，校验元数据完整/合法、业务键（`docId + locale`）唯一、禁止新增写死货币金额/百分比、禁止回流未接地旧口径（如 `KYC Level`、`24/7`）、禁止在 canonical 文档之外重复关键规则矩阵；已知历史遗留文档必须显式登记豁免并写明原因，新文件默认受检。
- 增加治理单测：真实文档全量通过、构造示例变更时检查必须报错、豁免登记必须与真实文件对应。
- 在 `admin-ai/knowledge-lifecycle` 主 spec 扩展治理元数据覆盖范围，并新增漂移检查 Requirement。

## Impact

- 影响面：`apps/api/src/client/ai-customer/knowledge/**`（12 篇文档元数据）、新增治理模块与测试、OpenSpec `admin-ai/knowledge-lifecycle`。
- 不改解析器逻辑、导入接口、DB schema、评测数据集、判官或 metric spec。
- 已知历史遗留文档（COD、配送政策、商品正品补偿金额、账户排障旧表述、联系客服 24/7 等）在本次不重写内容，只在治理检查中显式豁免并登记残余风险，后续小 change 清理。

## Out of Scope

- 不重写上述历史遗留文档的正文政策。
- 不改任何生产配置、workflow 或部署流程。
- 不改抽奖/VIP/订单/钱包/优惠已归档的主 spec。
