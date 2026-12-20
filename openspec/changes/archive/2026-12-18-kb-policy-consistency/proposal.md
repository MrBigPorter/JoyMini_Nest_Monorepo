# Proposal

## Why

P1/P2 已把优惠叠加规则收敛为可执行策略与只读预览，但知识库仍保留旧口径：`promotion-rules` 与 `coupon-rules` 各写一套叠加矩阵，把「闪购+券」写成「永不」，`coupon-faq` 还有退券返券、商品排除、地区限制、固定到账时效等代码未兑现的承诺；一致性测试反而把「most coupons cannot be combined」锁成正确。用户会同时收到相互矛盾或超出系统能力的答复，评测 golden 也在强化旧答案。

## What Changes

- 收敛知识库优惠口径：`coupon-rules` 的 Stacking Rules 作为唯一 canonical 说明；`promotion-rules` 删除重复矩阵并链接到 canonical；`coupon-faq` 删除代码未支持的券类型、排除规则、退券/返券、激活方式与到账时效；`product-faq` 修正「闪购不适用优惠券」的矛盾表述。
- 为上述政策与 FAQ 文档补充 `owner`、`effectiveDate`、`truthType` frontmatter 元数据。
- 重写 `knowledge-policy-consistency.spec.ts`：期望规则从 `promotion-policy.ts` 的策略摘要生成，禁止旧叠加矩阵、模糊措辞与未实现承诺。
- 对齐评测：更新受影响的 `golden-kb` 用例参照答案，新增「无券泛问 / 有券问叠加 / 闪购+券」三类用例；通过管理端 API 预校验、导入并发布新数据集版本。

## Capabilities

### Modified Capabilities

- `admin-ai/knowledge-lifecycle`: 新增知识文档治理元数据、优惠口径唯一 canonical、禁止未实现承诺的一致性要求。
- `ai-quality/eval-dataset`: 新增政策类评测参照与策略/知识库同步及三类必测用例要求。

## Impact

- 影响 KB 文档：`coupon/coupon-rules.en.md`、`common/promotion-rules.en.md`、`coupon/coupon-faq.en.md`、`product/product-faq.en.md`；一致性测试 `knowledge-policy-consistency.spec.ts`。
- 影响评测数据：`golden-kb` 受影响用例的期望答案与新增 3 条用例；不改判官口径或 metric spec 版本。
- 无 API、schema、部署或环境变更；不放宽既有验收入口与配置。
- 总纲索引更新：`docs/AI-joymini/137-电商规则真源与知识库分层总纲.md`。
