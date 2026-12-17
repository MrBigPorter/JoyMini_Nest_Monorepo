# Design: kb-policy-governance

## Context

知识文档目录 `apps/api/src/client/ai-customer/knowledge` 现有 27 篇 `.md`。P3–P4c 给已审计的 15 篇加了 `owner: ai-customer`、`effectiveDate: 2026-12-18`、`truthType: policy|faq`，并在 `knowledge-policy-consistency.spec.ts` 中按域名写定向禁止清单。剩余 12 篇缺治理元数据；另有一些历史文档仍含未实现承诺/写死数值（COD、配送政策、正品补偿、账户排障、联系客服 24/7、拼团时效、商品 FAQ 退货时限等），P4d 不重写其正文，只显式登记为遗留债务。

## Goals

- 全部内置 `.md` 具备治理元数据，新增文档遗漏会被测试拦截。
- 把治理检查做成纯函数模块，可对真实目录运行，也可对“示例变更”字符串输入运行，单元测试直接证明违规会报错。
- 全量检查随 `knowledge-policy-consistency.spec.ts`（CI 已跑 `yarn workspace @lucky/api test`）执行，不改 workflow。
- 历史豁免集中登记，要求文件存在、规则匹配、原因非空，避免暗箱忽略。

## Non-Goals

- 不改知识解析器、入库 API、DB schema、检索逻辑。
- 不重写历史遗留文档正文（留后续小 change）。
- 不改评测数据集、判官、metric spec。
- 不加新依赖、不改 CI workflow。

## Decisions

### D1 治理模块位置与接口
新增 `apps/api/src/client/ai-customer/knowledge/knowledge-governance.ts`，导出：

- `parseKnowledgeFrontmatter(content): Record<string,string>`
- `validateKnowledgeGovernance(docs: KnowledgeDoc[], exemptions?: GovernanceExemption[]): GovernanceIssue[]`
- `collectKnowledgeDocs(rootDir): KnowledgeDoc[]`
- `LEGACY_GOVERNANCE_EXEMPTIONS`：显式豁免列表（path、rule、reason）。

纯函数只接收字符串文档列表，便于测试构造示例变更；真实测试调用 `collectKnowledgeDocs(__dirname)` 扫描目录。规则枚举：`missingMetadata`、`duplicateBusinessKey`、`hardcodedDynamicValue`、`ungroundedLegacyClaim`、`duplicateCanonicalTopic`。

### D2 治理规则
- 元数据：`owner` 非空、`effectiveDate` 满足 `YYYY-MM-DD` 且为合法日历日期、`truthType` ∈ `policy|faq`。所有内置文档强制。
- 业务键：`docId + locale` 不得重复（缺字段按其余规则报错，不额外 panic）。
- 写死动态值：货币金额 `₱\s?[\d,]+`、百分比 `\b\d+(?:\.\d+)?%`。现有历史豁免：`order/cod-payment.en.md`、`order/shipping-policy.en.md`、`product/product-authenticity.en.md`。
- 旧未接地表述：`KYC Level`、`24/7`。历史豁免：`order/cod-payment.en.md`、`user/account-troubleshooting.en.md`（`KYC Level`）；`common/contact-support.en.md`（`24/7`）。
- canonical 主题重复：
  - 优惠叠加矩阵只在 `coupon/coupon-rules.en.md`；其他文档不得含 `## Stacking Rules` 或 `| Scenario | Can Stack?`。
  - 平台处罚阶梯只在 `common/platform-rules.en.md`；其他文档不得含 `| Selling prohibited items |`。
  - 抽奖/VIP 旧规则通过现有 P4c 定向测试拦截；治理检查不重复维护长清单。

### D3 豁免可审计
豁免按 (path, rule) 精确匹配，不接受目录通配。测试断言：每条豁免有非空 reason、path 对应真实存在的文档。豁免不跳过元数据与业务键检查。后续清理历史文档时同步删除对应豁免。

### D4 元数据补齐分类
按现有 15 篇口径：规则/政策/指南类 `truthType: policy`，FAQ/参考/排障类 `truthType: faq`。补齐 12 篇：
`common/contact-support`(faq)、`common/platform-rules`(policy)、`common/privacy-policy`(policy)、`common/report-seller`(policy)、`order/cod-payment`(policy)、`order/shipping-policy`(policy)、`product/group-buying-guide`(policy)、`product/product-authenticity`(policy)、`product/review-guide`(policy)、`product/size-guide`(faq)、`user/account-guide`(policy)、`user/account-troubleshooting`(faq)。`effectiveDate` 统一 `2026-12-18`，`owner: ai-customer`。

### D5 测试
在 `knowledge-policy-consistency.spec.ts` 追加 P4d 块：
1. 真实目录 `validateKnowledgeGovernance(collectKnowledgeDocs(__dirname), LEGACY_GOVERNANCE_EXEMPTIONS)` 返回空；
2. 构造示例文档分别触发缺元数据、重复业务键、硬编码 ₱/%、旧 KYC Level/24/7、非 canonical 重复矩阵，断言报告对应规则；
3. 豁免登记全部指向真实文件且有非空原因；
4. 新增无人豁免违规示例（如给 `vip-benefits` 加 `₱100`）必须被拦截。
现有 P3/P4a/P4b/P4c 定向测试保留。

## Risks

- 历史文档豁免清单会让这些文档除登记规则外的其他违规仍可被检，但正文旧承诺仍存在于线上知识库；已在 doc 137 残余风险登记，待后续清理。
- 百分比/货币正则可能误伤合法静态说明；通过精确豁免与测试锁定当前集合，后续政策需要具体数值时应改为引用 App/配置或新增显式登记评审。
- `truthType` 为 `policy|faq` 二值，部分参考/how-to 文档归类略有主观；已在 design 记录规则，后续若新增第三类需另走 change。
