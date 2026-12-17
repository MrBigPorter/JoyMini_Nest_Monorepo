# Design

## Context

P1 已定义 `apps/api/src/client/orders/promotion-policy.ts` 的 `PROMOTION_POLICY` 与 `describePromotionPolicy()`；P2 已新增只读预览与 AI 工具。知识库与评测层尚未跟随，仍存在三处漂移：

1. `coupon-rules` 写「Most coupons cannot be combined」并列出 Free Shipping / Cashback / Bundle Deal、手动画线排除等代码不支持的规则；
2. `promotion-rules` 另写一套叠加矩阵（`Flash Sale + Coupon ❌ Never` 等），与执行策略互斥取优相反；
3. `coupon-faq` 承诺退券返券、地区限制、大小写敏感、固定 24 小时到账等无代码依据的行为；`product-faq` 也写「闪购不适用优惠券」。

## Goals / Non-Goals

**Goals:**

- 建立单篇 canonical 叠加说明，期望文本直接从策略模块读取，避免测试再次把错误文案固化。
- 文档中只保留代码/配置可验证的承诺；实时资格与金额指向结算页/预览。
- 评测 golden 与 canonical 口径一致，并通过管理端 API 发布可追溯的新版本。

**Non-Goals:**

- 不修改判官提示、metric spec 版本或评测指标口径。
- 不做钱包、订单、售后、抽奖、VIP 文档的整体审计（P4 分域处理）。
- 不新增数据库 schema、不直接写库、不部署生产。

## Decisions

### 1. Canonical 文档与链接分工

- `coupon/coupon-rules.en.md`：只在此处的 `Stacking Rules` 完整写出四条策略；逐字采用 `describePromotionPolicy().rules` 的英文句子，便于测试逐条校验。
- `common/promotion-rules.en.md`：删除 `| Scenario | Can Stack? |` 矩阵与旧叠加措辞，改为链接到 `../coupon/coupon-rules.en.md#stacking-rules`，只说明活动类型、库存先到先得、促销价/修改取消与退款/优惠券链接。
- `coupon/coupon-faq.en.md`：按代码可验证事实改写：支持券类型、领取渠道（领券中心、兑换码、抽奖奖品、系统/活动发放）、有效期/状态、每单最多一张、闪购与券取优、券与金币可叠、退券不自动恢复、无需承诺的时效删除。
- `product/product-faq.en.md`：只修正闪购与优惠券的 2 处矛盾描述，避免扩大改动面。

### 2. 治理元数据

在四篇文档 frontmatter 增加简单键值：

- `owner: ai-customer`
- `effectiveDate: 2026-12-18`
- `truthType: policy`（规则类）或 `faq`（FAQ 类）

现有 `rag-sync.service.ts` 的简易 frontmatter 解析器按单行 key: value 读取并保留扩展字段，无需改解析器。

### 3. 一致性测试改为策略驱动

`knowledge-policy-consistency.spec.ts` 导入 `describePromotionPolicy()`：

- 断言 `coupon-rules` 包含每个 `rules` 字符串原句与对应 Stacking Rules 章节；
- 断言 `promotion-rules` 链接 canonical 且不含重复矩阵/旧措辞；
- 对三篇优惠文档 + `product-faq` 统一检查禁止旧文案与未实现承诺关键词；
- 校验四篇文档 frontmatter 元数据存在且合法。

### 4. 评测数据集对齐

- 通过 `tools/eval/e2e/admin.mjs` 解析管理员令牌（不打印）调用：
  1. `POST /v1/admin/ai-eval/datasets/:id/precheck` 校验待导入行；
  2. `POST .../import` 按 `externalKey` 更新受影响用例的 `expectedAnswer`、创建 3 条新用例；
  3. `GET .../draft-diff` 复核新增/修改差异；
  4. `POST .../config/datasets/:id/versions/publish` 发布新版本（填写原因）。
- 不直接改缓存或数据库；发布后由 harness 下次运行时重新拉取新版本缓存。
- `externalKey` 保持 `knowledge:<id>`；新用例 id 为 `p3-01`、`p3-02`、`p3-03`，`metadata` 标注 `sourceType: policy-matrix`、`goldenFile: policy-consistency-p3`。
- 不运行全量评测，留到 P5 统一执行并记录四列对比。

## Risks / Trade-offs

- [新增 3 条用例改变 multi 配对顺序] → 属于数据集版本正常变化；P5 全量运行会按新版本重算配对并在报告中记录 provenance。
- [删掉旧 FAQ 承诺导致检索答案变短] → 只保留代码可验证事实；P5 全量评测验证准确率不下降，若下降按缺陷分诊。
- [frontmatter 简易解析器不识别复杂 YAML] → 仅使用单行标量值，与现有字段风格一致。
