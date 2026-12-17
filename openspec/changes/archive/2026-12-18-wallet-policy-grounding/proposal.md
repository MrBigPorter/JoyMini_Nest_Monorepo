# Proposal

## Why

钱包与 KYC 知识文档把渠道费率、单笔限额、KYC Level 0–3 交易限额、固定到账/审核时效、银行与 OTP 细节写成了现行政策，但实际执行以 `PaymentChannel` 配置、最新 KYC 是否通过和 OTP 开关为准，代码并不存在 KYC 等级限额、月/日累计限额、账户名匹配校验或固定审核 SLA。与此同时 KYC Agent 提示词与工具描述把状态码 2/3/4 解释错位，并承诺“1–3 个工作日”审核时效。结果用户会得到与可执行规则不一致的答案，评测也会把错误文案判成正确。

## What Changes

- 重写钱包与 KYC KB 文档：删除写死的渠道费率/限额表、KYC 等级与日/月限额、固定审核/到账时效、固定 OTP 有效期/重发间隔、银行与钱包支付限额等无代码依据的承诺；改为说明渠道配置、手续费公式、实际提现前置条件（KYC 已通过、渠道有效、金额在渠道限额内、按配置完成 OTP）与真实 KYC 状态。
- 修正 KYC 相关 AI 提示词与工具描述中的状态码映射（0 Draft、1 Reviewing、2 Rejected、3 Need More Info、4 Approved、5 Auto Rejected），删除固定审核 SLA 承诺；策略兜底的 KYC 时长回答不再给出 1–3 个工作日。
- 在一致性测试中锁定钱包/KYC 文档的治理元数据、动态值禁写与状态口径，确保配置变更不会让文档出现旧数字。
- 明确业务裁定：本阶段不实现 KYC 等级、日/月交易限额、账户名匹配或固定 SLA；文档按现状改写为“以 App 展示与渠道配置为准”。

## Capabilities

### New Capabilities

- `wallet/withdrawal-limits`: 钱包充提渠道配置、提现资格与手续费计算的行为契约，以及钱包/KYC 知识文档不得写死动态数值或承诺未实现规则。

### Modified Capabilities

- `ai-customer/answer-grounding`: 新增钱包/KYC 回答必须以实时工具与真实状态为准、不得承诺固定审核时效或未实现等级限额的要求。

## Impact

- KB：`apps/api/src/client/ai-customer/knowledge/wallet/{withdrawal-guide,deposit-guide,wallet-troubleshooting}.en.md`、`apps/api/src/client/ai-customer/knowledge/kyc/{kyc-guide,kyc-troubleshooting}.en.md`
- AI 提示词与工具描述：`apps/api/src/client/ai-customer/graph/agents/prompts/kyc-prompt.ts`、`apps/api/src/client/ai-customer/graph/tools/kyc-tools.ts`、`apps/api/src/client/ai-customer/policy-fallback.ts`
- 测试：`apps/api/src/client/ai-customer/knowledge/knowledge-policy-consistency.spec.ts`、`apps/api/src/client/ai-customer/policy-fallback.spec.ts`、`apps/api/src/client/ai-customer/graph/tools/kyc-tools.spec.ts`（及必要的提示词测试）
- 不改数据库 schema，不改钱包/KYC/支付接口行为，不改判官与 metric spec 版本；评测数据集如需对齐留待全量复测阶段评估。
