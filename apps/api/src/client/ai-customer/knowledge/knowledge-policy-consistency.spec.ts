import path from 'node:path';
import { readFileSync } from 'node:fs';

const knowledgeDir = __dirname;

function readKnowledgeDoc(relativePath: string): string {
  return readFileSync(path.join(knowledgeDir, relativePath), 'utf8');
}

/**
 * AIQ-001：假货处罚只能有一个真源。
 *
 * platform-rules 的分级处罚表是唯一阶梯；product-authenticity 只能引用它，
 * 不能再写一套「首次永久封禁 + 法律行动」，否则同一问题检索到两篇时
 * 模型会逐字引用冲突版本。
 */
describe('假货处罚口径一致（AIQ-001）', () => {
  const platformRules = readKnowledgeDoc('common/platform-rules.en.md');
  const productAuthenticity = readKnowledgeDoc(
    'product/product-authenticity.en.md',
  );

  it('platform-rules 保留唯一的分级处罚阶梯', () => {
    expect(platformRules).toMatch(
      /\|\s*Selling prohibited items\s*\|\s*Warning \+ delist\s*\|\s*7-day suspension\s*\|\s*Permanent ban\s*\|/,
    );
  });

  it('product-authenticity 引用 platform-rules，不再复述处罚阶梯', () => {
    expect(productAuthenticity).toContain(
      '[Platform Rules](../common/platform-rules.en.md)',
    );
    expect(productAuthenticity).not.toMatch(/First offense/i);
    expect(productAuthenticity).not.toMatch(/permanent account suspension/i);
    expect(productAuthenticity).not.toMatch(/legal action/i);
    expect(productAuthenticity).not.toMatch(/Automatic permanent ban/i);
  });
});

/**
 * AIQ-002：优惠券叠加口径只能有一个说法。
 *
 * coupon-rules 的「Most coupons cannot be combined」是真源；
 * promotion-rules 不能把同一规则写成「Multiple coupons ❌ Never」。
 */
describe('优惠券叠加口径一致（AIQ-002）', () => {
  const couponRules = readKnowledgeDoc('coupon/coupon-rules.en.md');
  const promotionRules = readKnowledgeDoc('common/promotion-rules.en.md');

  it('coupon-rules 保留 most 的叠加表述', () => {
    expect(couponRules).toMatch(
      /Most coupons \*\*cannot\*\* be combined with other promos/,
    );
  });

  it('promotion-rules 不再写 Multiple coupons Never，并与 coupon-rules 一致', () => {
    expect(promotionRules).not.toMatch(
      /Multiple coupons\s*\|\s*❌\s*Never/i,
    );
    expect(promotionRules).toMatch(
      /Multiple coupons.*most coupons cannot be combined with other promos/i,
    );
    expect(promotionRules).toContain(
      '[Coupon Rules](../coupon/coupon-rules.en.md)',
    );
  });
});
