# Design

## Context

钱包/KYC 执行的规则与知识库、AI 提示词存在系统性漂移：

1. 提现与充值渠道的可用性、最小/最大金额、手续费率、固定手续费来自 `PaymentChannel` 配置；知识库却写死 GCash/InstaPay/PESONet/Maya 的手续费、限额与到账时间。
2. 提现校验只看最新 KYC 是否为 `APPROVED`、渠道是否启用且为提现类型、金额是否在渠道范围内、扣费后是否大于零；代码不存在 KYC 等级、日/月累计限额、账户名与证件名匹配、银行清单校验或 24/7 处理逻辑。
3. KYC 状态统一使用 `@lucky/shared` 的 `KYC_STATUS`（0 Draft、1 Reviewing、2 Rejected、3 Need More Info、4 Approved、5 Auto Rejected），但 `kyc-prompt.ts` 把 2/3 映射反了且遗漏 4/5，`kyc-tools.ts` 的 `getKycDetail` 描述仍是旧映射。
4. `kyc-prompt.ts` 与 `policy-fallback.ts` 承诺「1–3 个工作日」审核时长；代码没有固定审核 SLA。
5. OTP 有效期、重发间隔、最大尝试次数由 `OtpService` 环境变量配置，知识库写死 5 分钟 / 60 秒。

## Goals / Non-Goals

**Goals:**

- 五篇钱包/KYC 文档（withdrawal-guide、deposit-guide、wallet-troubleshooting、kyc-guide、kyc-troubleshooting）改为稳定流程、公式与状态说明，动态数值指向 App/实时配置。
- 修正 KYC 提示词、工具描述与策略兜底，使状态码、审核时长与提现资格口径与执行一致。
- 用一致性测试锁住治理元数据、状态映射、禁用旧数值/旧承诺，防止回归。

**Non-Goals:**

- 不实现 KYC 等级、日/月累计限额、账户名匹配、银行清单或固定审核 SLA。
- 不修改 `PaymentChannel` schema、渠道接口、提现/充值执行逻辑或 OTP 配置。
- 不修改判官提示、metric spec 版本、评测数据集或基准语料（留待 P5/后续分诊）。
- 不改订单/售后/抽奖/VIP 文档，不部署生产。

## Decisions

### 1. 业务裁定：只改文档与提示，不新增钱包规则

P4 对钱包域按「实现或改文档」二选一。KYC 等级、日/月限额、账户名匹配与固定审核时效涉及产品政策、并发校验与风控评估，超出规则治理范围；本次统一按现行可执行行为改写文档与 AI 口径，把上述未实现项从现行承诺中删除。后续如需实现，另起 change。

### 2. 文档分工与内容边界

- `wallet/withdrawal-guide.en.md`（`truthType: policy`）：提现前提（KYC Approved、可用余额、启用提现渠道、金额在渠道范围内）；手续费公式 `Fee = Amount × Fee Rate + Fixed Fee`、`Actual payout = Amount − Fee`；状态说明（Pending audit、Approved、Processing、Success、Rejected、Failed）；渠道清单、费率、限额与到账时间以 App 当前显示为准，不承诺固定时效/24/7。
- `wallet/deposit-guide.en.md`（`truthType: policy`）：通用充值流程；支持渠道、限额、手续费以 App 支付页实时配置为准；到账以支付渠道确认为准；不给渠道清单、固定费率/到账时长/KYC 等级表。
- `wallet/wallet-troubleshooting.en.md`（`truthType: faq`）：按真实失败原因（渠道不可用/维护、金额超限、余额不足、KYC 未通过、手续费后到账不足、OTP 冷却、支付确认延迟）排障；钱包支付只描述余额/金币抵扣入口，不写固定起付/上限或 COD 限制；链接两篇指南。
- `kyc/kyc-guide.en.md`（`truthType: policy`）：KYC 是提现前提之一；证件类型以 App 验证页/服务端启用配置为准，只接受政府签发证件，学校/公司/Barangay 证件不接受；流程为选择证件类型、按页面要求上传正面（需要时补充背面）、完成活体/自拍会话、提交；状态使用六态；审核可能包含自动与人工环节，无固定 SLA；隐私仅说明不在聊天发送证件照/证件号、只在官方页面提交、隐私请求联系客服。
- `kyc/kyc-troubleshooting.en.md`（`truthType: faq`）：照片/活体验证通用建议、上传失败排查、审核等待与状态查看、失败后联系客服；删除固定 24/48 小时、5MB、文件格式清单、手动物工承诺与证件列表。

所有文档 frontmatter 增加 `owner: ai-customer`、`effectiveDate: 2026-12-18`、`truthType: policy|faq`，与现有单行键值 frontmatter 解析器兼容。

### 3. AI 提示词、工具与兜底修正

- `kyc-prompt.ts`：状态指南改为 0 Draft、1 Reviewing（不承诺固定时长，说明以 App 状态为准，长时间未更新联系客服）、2 Rejected、3 Need More Info、4 Approved（说明 KYC 已通过，提现等流程可使用；不再宣称「所有功能」）、5 Auto Rejected (Risk)；更新顶部注释与示例，保持只读引导边界。
- `kyc-tools.ts`：`getKycDetail` 描述改为六态映射；状态码仍直接返回系统数值，提示词按统一含义解释。
- `policy-fallback.ts`：审核时长兜底改为「审核时长以 App 当前显示状态为准；未提交请先到 App 提交资料；长时间未更新可联系客服」。
- `wallet-prompt.ts`：新增一条硬规则：回答提现渠道可用性、手续费或最小/最大金额前调用 `getPaymentChannels`，只引用工具返回结果，不写死数值；`getPaymentChannels` 工具描述去掉具体渠道名示例，改为「configured withdrawal channels」。
- `auth/dto/user-profile.response.dto.ts`：同步 KYC 字段枚举与描述为六态，避免 Swagger/FieldMeta 与真实状态不一致（仅文档元数据，无行为变化）。

### 4. 测试策略

在 `knowledge-policy-consistency.spec.ts` 追加钱包/KYC 一致性块：

- 五篇文档 frontmatter 元数据存在且 truthType 匹配；
- 禁写死正则：旧 KYC Level 表、固定 ₱ 限额/费率、固定 OTP 5 分钟/60 秒、固定审核 24/48 小时或 1–3 工作日、固定 30 分钟/1-3 小时到账、24/7、旧渠道名清单与固定银行清单、未实现账户名匹配/加密/删除承诺；
- 指南必须包含关键真实规则：KYC Approved 前提、手续费公式与实际到账公式、渠道配置指向 App；
- 排障文档必须链接指南；KYC 文档六态名称与 `KYC_STATUS_LABEL` 对齐。

更新 `policy-fallback.spec.ts` 期望，新增对 `kyc-tools` 描述的断言（在 `kyc-tools.spec.ts`），并在 `wallet-prompt.spec.ts` 断言钱包渠道工具约束（或新建 `kyc-prompt.spec.ts` 断言六态与无固定 SLA）。定向运行相关 spec 与类型检查，不跑全量评测。

## Risks / Trade-offs

- [删除旧渠道/限额细节后回答变短] → 以 App/工具为准是正确口径；P5 评测如出现命中率/准确率变化按缺陷分诊，不为顾全文案恢复写死数值。
- [评测基准语料 `tools/eval/benchmarks/landing-50/` 仍含旧承诺] → 属于基准夹具，不在本次改动范围；登记为残余风险，P5 评估是否另起 change 更新语料与 golden。
- [前端/其他文档仍可能引用旧状态码描述] → 本次修 `user-profile.response.dto.ts` 与 KYC 工具/提示；其余通过 `rg` 复核后登记。
