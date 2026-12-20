# Tasks

## 1. 钱包知识库文档改写

- [x] 1.1 重写 `wallet/withdrawal-guide.en.md`：删除写死渠道费率/限额/到账时间/KYC 等级/账户名匹配/24/7 承诺，写明 KYC Approved 前提、手续费与实际到账公式、渠道以 App 配置为准，并补治理元数据 [Req: 钱包与 KYC 知识文档必须可治理且不写死动态规则]
- [x] 1.2 重写 `wallet/deposit-guide.en.md`：删除写死渠道清单/费率/到账时长/KYC 等级，改为通用充值流程与 App 实时配置说明，并补治理元数据 [Req: 钱包渠道费率与限额必须以实时渠道配置为准]
- [x] 1.3 重写 `wallet/wallet-troubleshooting.en.md`：按真实失败原因排障并链接指南，删除固定限额/时效/KYC 等级/钱包支付上限与 COD 限制，并补治理元数据 [Req: 提现资格与 KYC 要求必须与执行一致]

## 2. KYC 知识库文档改写

- [x] 2.1 重写 `kyc/kyc-guide.en.md`：删除 KYC 等级与固定审核时长/证件清单，写明六态状态、App 动态证件类型与通用流程、隐私边界，并补治理元数据 [Req: 钱包与 KYC 知识文档必须可治理且不写死动态规则]
- [x] 2.2 重写 `kyc/kyc-troubleshooting.en.md`：删除固定 SLA/大小/格式/人工核验承诺与固定证件列表，改为通用照片/活体/上传/等待排障并链接指南，并补治理元数据 [Req: 钱包与 KYC 知识文档必须可治理且不写死动态规则]

## 3. AI 提示词、工具与兜底修正

- [x] 3.1 修正 `kyc-prompt.ts`：状态指南改为六态真实映射，删除 1–3 工作日与「所有功能」承诺，保留只读引导边界 [Req: 钱包与 KYC 回答必须以真实状态和配置为准]
- [x] 3.2 修正 `kyc-tools.ts`：`getKycDetail` 描述与共享 KYC 状态定义一致 [Req: 钱包与 KYC 回答必须以真实状态和配置为准]
- [x] 3.3 修正 `policy-fallback.ts`：实名认证审核时长兜底不承诺固定工作日，改为以 App 状态为准 [Req: 钱包与 KYC 回答必须以真实状态和配置为准]
- [x] 3.4 修正 `wallet-prompt.ts` 与 `getPaymentChannels` 描述：回答渠道费率/限额前调用工具并只引用返回结果，去掉具体渠道名写死示例 [Req: 钱包渠道费率与限额必须以实时渠道配置为准]
- [x] 3.5 同步 `auth/dto/user-profile.response.dto.ts` 的 KYC 状态枚举与描述为六态 [Req: 钱包与 KYC 知识文档必须可治理且不写死动态规则]

## 4. 测试与验证

- [x] 4.1 在 `knowledge-policy-consistency.spec.ts` 追加钱包/KYC 块：元数据、禁写死数值/旧承诺、公式与前提、六态对齐、排障链接 [Req: 钱包与 KYC 知识文档必须可治理且不写死动态规则]
- [x] 4.2 更新 `policy-fallback.spec.ts` 期望，并在 `kyc-tools.spec.ts`/提示词测试中锁定六态映射、无固定 SLA 与钱包渠道工具约束 [Req: 钱包与 KYC 回答必须以真实状态和配置为准]
- [x] 4.3 运行相关 jest 定向测试与 `yarn workspace @lucky/api tsc --noEmit --pretty` [Req: 提现资格与 KYC 要求必须与执行一致]

## 5. 文档与归档

- [x] 5.1 更新 `docs/AI-joymini/137-电商规则真源与知识库分层总纲.md` 的 P4a 状态、矩阵与残余风险 [Req: 钱包与 KYC 知识文档必须可治理且不写死动态规则]
- [x] 5.2 运行 `openspec validate wallet-policy-grounding --strict` 并归档，同步主 specs [Req: 钱包与 KYC 知识文档必须可治理且不写死动态规则]

## Verification

 - `yarn workspace @lucky/api jest src/client/ai-customer/knowledge/knowledge-policy-consistency.spec.ts src/client/ai-customer/policy-fallback.spec.ts src/client/ai-customer/graph/tools/kyc-tools.spec.ts src/client/ai-customer/graph/agents/prompts/kyc-prompt.spec.ts src/client/ai-customer/graph/agents/prompts/promotion-prompt.spec.ts --runInBand`：5 suites / 50 tests 通过（一致性 21，其余 29）。
- `yarn workspace @lucky/api tsc --noEmit --pretty`：通过，无错误。
- `openspec validate wallet-policy-grounding --strict`：通过；归档后主 specs 同步。
- 全量评测按约定留到 P5；未修改判官、metric spec 或评测数据集。
