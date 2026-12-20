import path from 'node:path';
import { readFileSync } from 'node:fs';
import {
  KYC_STATUS_LABEL,
  ORDER_STATUS_LABEL,
  REFUND_STATUS_LABEL,
} from '@lucky/shared';
import { describePromotionPolicy } from '../../orders/promotion-policy';
import {
  LEGACY_GOVERNANCE_EXEMPTIONS,
  collectKnowledgeDocs,
  validateKnowledgeGovernance,
} from './knowledge-governance';

const knowledgeDir = __dirname;

function readKnowledgeDoc(relativePath: string): string {
  return readFileSync(path.join(knowledgeDir, relativePath), 'utf8');
}

function readFrontmatter(doc: string): Record<string, string> {
  const match = doc.match(/^---\n([\s\S]*?)\n---/);
  if (!match) {
    return {};
  }
  const fields: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const separator = line.indexOf(':');
    if (separator <= 0) {
      continue;
    }
    fields[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return fields;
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
 * AIQ-002：优惠叠加口径由可执行策略派生的唯一 canonical 文档定义。
 *
 * coupon-rules 的 Stacking Rules 是唯一完整说明，期望文本直接来自
 * describePromotionPolicy().rules；promotion-rules 只链接引用，不能维护
 * 第二套矩阵或保留「most / usually / never」等模糊或冲突措辞。
 */
describe('优惠叠加口径一致（AIQ-002）', () => {
  const couponRules = readKnowledgeDoc('coupon/coupon-rules.en.md');
  const promotionRules = readKnowledgeDoc('common/promotion-rules.en.md');
  const couponFaq = readKnowledgeDoc('coupon/coupon-faq.en.md');
  const productFaq = readKnowledgeDoc('product/product-faq.en.md');

  it('coupon-rules 的 Stacking Rules 逐条来自策略摘要', () => {
    expect(couponRules).toMatch(/^## Stacking Rules$/m);
    for (const rule of describePromotionPolicy().rules) {
      expect(couponRules).toContain(rule);
    }
  });

  it('promotion-rules 只链接 canonical 叠加章节，不再维护重复矩阵', () => {
    expect(promotionRules).toContain(
      '[Coupon Rules — Stacking Rules](../coupon/coupon-rules.en.md#stacking-rules)',
    );
    expect(promotionRules).not.toMatch(/\|\s*Scenario\s*\|\s*Can Stack\?/i);
    expect(promotionRules).not.toMatch(/Multiple coupons\s*\|\s*❌/i);
    expect(promotionRules).not.toMatch(/Flash Sale \+ Coupon\s*\|\s*❌/i);
  });

  it('优惠相关文档不再保留旧冲突措辞', () => {
    const docs = [couponRules, promotionRules, couponFaq, productFaq];
    const forbidden = [
      /Most coupons \*\*cannot\*\* be combined/i,
      /most coupons cannot be combined/i,
      /cannot be combined unless explicitly stated/i,
      /Usually not/i,
      /❌ Never/,
      /Flash Sale and Lucky Draw items are \*\*not eligible\*\* for coupon/i,
    ];
    for (const doc of docs) {
      for (const pattern of forbidden) {
        expect(doc).not.toMatch(pattern);
      }
    }
  });

  it('product-faq 的闪购优惠券指引与 canonical 一致', () => {
    expect(productFaq).not.toMatch(
      /Flash Sale and Lucky Draw items are \*\*not eligible\*\* for coupon/i,
    );
    expect(productFaq).toContain('../coupon/coupon-rules.en.md#stacking-rules');
    expect(productFaq).toMatch(/lower payable amount/i);
  });

  it.each([
    ['coupon/coupon-rules.en.md', couponRules, 'policy'],
    ['common/promotion-rules.en.md', promotionRules, 'policy'],
    ['coupon/coupon-faq.en.md', couponFaq, 'faq'],
    ['product/product-faq.en.md', productFaq, 'faq'],
  ])('%s 声明治理元数据', (_file, doc, truthType) => {
    const meta = readFrontmatter(doc);
    expect(meta.owner?.length).toBeGreaterThan(0);
    expect(meta.effectiveDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(meta.truthType).toBe(truthType);
  });

  it('政策与 FAQ 不承诺代码未实现的行为', () => {
    expect(couponRules).not.toMatch(/Free Shipping|Cashback|Bundle Deal/i);
    expect(couponRules).not.toMatch(/first N users/i);
    expect(couponRules).not.toMatch(/automatically removed/i);
    expect(couponRules).not.toMatch(/case-sensitive/i);

    expect(couponFaq).not.toMatch(/case-sensitive/i);
    expect(couponFaq).not.toMatch(/manually activated/i);
    expect(couponFaq).not.toMatch(/region-specific|Metro Manila/i);
    expect(couponFaq).not.toMatch(/up to 24 hours/i);
    expect(couponFaq).not.toMatch(/new coupon with the same terms/i);
    expect(couponFaq).not.toMatch(/distributed proportionally/i);
    expect(couponFaq).not.toMatch(/Daily Check-in|Birthday voucher/i);
    expect(couponFaq).not.toMatch(/purchased coupon/i);

    expect(promotionRules).not.toMatch(/Weekly Deals|Monthly Mega Sale/i);
    expect(promotionRules).not.toMatch(/Brand Days|Referral Bonus/i);
    expect(promotionRules).not.toMatch(/region-specific|Metro Manila/i);
    expect(promotionRules).not.toMatch(/price protection/i);
    expect(promotionRules).not.toMatch(/non-returnable/i);
  });
});

/**
 * P4a：钱包与 KYC 口径必须跟随可执行规则与实时渠道配置。
 *
 * 具体渠道费率/限额、OTP 时长、KYC 等级限额、固定审核/到账时效均未在
 * 代码中固化；知识库只能描述稳定流程、公式与真实状态，动态值指向 App。
 */
describe('钱包与 KYC 政策接地（P4a）', () => {
  const withdrawalGuide = readKnowledgeDoc('wallet/withdrawal-guide.en.md');
  const depositGuide = readKnowledgeDoc('wallet/deposit-guide.en.md');
  const walletTroubleshooting = readKnowledgeDoc(
    'wallet/wallet-troubleshooting.en.md',
  );
  const kycGuide = readKnowledgeDoc('kyc/kyc-guide.en.md');
  const kycTroubleshooting = readKnowledgeDoc('kyc/kyc-troubleshooting.en.md');
  const walletKycDocs = [
    withdrawalGuide,
    depositGuide,
    walletTroubleshooting,
    kycGuide,
    kycTroubleshooting,
  ];

  it.each([
    ['wallet/withdrawal-guide.en.md', withdrawalGuide, 'policy'],
    ['wallet/deposit-guide.en.md', depositGuide, 'policy'],
    ['wallet/wallet-troubleshooting.en.md', walletTroubleshooting, 'faq'],
    ['kyc/kyc-guide.en.md', kycGuide, 'policy'],
    ['kyc/kyc-troubleshooting.en.md', kycTroubleshooting, 'faq'],
  ])('%s 声明治理元数据', (_file, doc, truthType) => {
    const meta = readFrontmatter(doc);
    expect(meta.owner).toBe('ai-customer');
    expect(meta.effectiveDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(meta.truthType).toBe(truthType);
  });

  it('提现指南写明真实前提与手续费公式，渠道动态值指向 App', () => {
    expect(withdrawalGuide).toContain('Approved');
    expect(withdrawalGuide).toContain(
      'Fee = Withdrawal Amount × Fee Rate + Fixed Fee',
    );
    expect(withdrawalGuide).toContain(
      'Actual Payout = Withdrawal Amount − Fee',
    );
    expect(withdrawalGuide).toMatch(/shown in the App/i);
    expect(withdrawalGuide).toContain('../kyc/kyc-guide.en.md');
    expect(withdrawalGuide).toContain('wallet-troubleshooting.en.md');
  });

  it('充值指南写明渠道、限额与手续费以 App 实时配置为准', () => {
    expect(depositGuide).toMatch(/active recharge channel configuration/i);
    expect(depositGuide).toMatch(/shown in the App/i);
    expect(depositGuide).toContain('wallet-troubleshooting.en.md');
  });

  it('排障文档链接指南并按真实原因排障', () => {
    expect(walletTroubleshooting).toContain('deposit-guide.en.md');
    expect(walletTroubleshooting).toContain('withdrawal-guide.en.md');
    expect(walletTroubleshooting).toMatch(/checkout page/i);
    expect(kycTroubleshooting).toContain('kyc-guide.en.md');
  });

  it('KYC 指南包含系统六态状态名称', () => {
    for (const label of Object.values(KYC_STATUS_LABEL)) {
      expect(kycGuide).toContain(`**${label}**`);
    }
  });

  it('钱包与 KYC 文档不写死动态数值、旧等级或未实现承诺', () => {
    const forbidden: Array<[string, RegExp]> = [
      ['旧 KYC 等级', /KYC Level|Level [0-3]\b/i],
      ['24/7 承诺', /24\/7/],
      ['固定工作日承诺', /1[–-]3 business days|business days/i],
      ['固定 24/48 小时', /\b24 hours\b|\b48 hours\b/i],
      [
        '固定 OTP/到账分钟秒',
        /5 minutes|60 seconds|60s|\b30 minutes\b|30 min\b|1-3 hours|1-24 hours/i,
      ],
      ['具体金额', /₱\s?[\d,]+/],
      [
        '固定渠道名',
        /\b(GCash|PayMaya|Maya|InstaPay|PESONet|7-Eleven|MLhuillier|Palawan)\b/i,
      ],
      [
        '固定银行清单',
        /\b(BDO|BPI|Metrobank|Landbank|Security Bank|UnionBank|RCBC)\b/i,
      ],
      [
        '账户名匹配',
        /account name must match|name mismatch|marriage certificate/i,
      ],
      [
        '未实现隐私承诺',
        /encrypted|request \*\*deletion|never share.{0,20}your documents/i,
      ],
      ['不可逆承诺', /non-reversible/i],
      ['固定上传大小/格式', /\b5MB\b|JPG, PNG, or PDF/i],
      [
        '旧每日限额话术',
        /daily withdrawal cap|wait until the next day|Exceeded daily limit/i,
      ],
      [
        '旧钱包支付限制',
        /Minimum wallet payment|Maximum wallet usage|\bCOD\b/i,
      ],
      ['旧人工核验承诺', /manually verify your identity/i],
    ];
    for (const doc of walletKycDocs) {
      for (const [name, pattern] of forbidden) {
        expect({ name, matched: pattern.test(doc) }).toEqual({
          name,
          matched: false,
        });
      }
    }
  });
});

/**
 * P4b：订单与售后口径必须与可执行状态、退款申请与审核行为一致。
 *
 * 系统没有自助取消、固定天数自动完成、确认收货、评价、退货物流、
 * 品类排除、延迟补偿或固定审核/退款时效；文档不得保留这些承诺。
 */
describe('订单与售后政策接地（P4b）', () => {
  const orderManagement = readKnowledgeDoc('order/order-management.en.md');
  const refundPolicy = readKnowledgeDoc('order/refund-policy.en.md');
  const returnShippingFaq = readKnowledgeDoc('order/return-shipping-faq.en.md');
  const orderTroubleshooting = readKnowledgeDoc(
    'order/order-troubleshooting.en.md',
  );
  const contactSupport = readKnowledgeDoc('common/contact-support.en.md');
  const codPayment = readKnowledgeDoc('order/cod-payment.en.md');
  const productFaq = readKnowledgeDoc('product/product-faq.en.md');
  const orderDocs = [
    orderManagement,
    refundPolicy,
    returnShippingFaq,
    orderTroubleshooting,
  ];

  it.each([
    ['order/order-management.en.md', orderManagement, 'policy'],
    ['order/refund-policy.en.md', refundPolicy, 'policy'],
    ['order/return-shipping-faq.en.md', returnShippingFaq, 'faq'],
    ['order/order-troubleshooting.en.md', orderTroubleshooting, 'faq'],
  ])('%s 声明治理元数据', (_file, doc, truthType) => {
    const meta = readFrontmatter(doc);
    expect(meta.owner).toBe('ai-customer');
    expect(meta.effectiveDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(meta.truthType).toBe(truthType);
  });

  it('订单管理列出真实订单与退款状态名称', () => {
    for (const label of Object.values(ORDER_STATUS_LABEL)) {
      expect(orderManagement).toContain(`| ${label} |`);
    }
    for (const label of Object.values(REFUND_STATUS_LABEL)) {
      expect(orderManagement).toContain(`| ${label} |`);
    }
  });

  it('退款政策写明可执行条件与审核结果', () => {
    expect(refundPolicy).toMatch(/payment status is \*\*Paid\*\*/i);
    expect(refundPolicy).toMatch(/order status is \*\*Paid\*\*/i);
    expect(refundPolicy).toMatch(/refund status is \*\*No refund\*\*/i);
    expect(refundPolicy).toContain('**Refunding**');
    expect(refundPolicy).toContain('**Refund failed**');
    expect(refundPolicy).toMatch(/order status becomes \*\*Refunded\*\*/i);
    expect(refundPolicy).toMatch(/order status stays \*\*Paid\*\*/i);
    expect(refundPolicy).toMatch(/group fails or expires/i);
  });

  it('取消与退货路径按真实能力引导客服或 App', () => {
    expect(orderManagement).toMatch(/self-service cancel/i);
    expect(orderManagement).toMatch(/contact support/i);
    expect(returnShippingFaq).toMatch(/does not provide a self-service/i);
    expect(returnShippingFaq).toMatch(/contact support/i);
    expect(orderTroubleshooting).toContain('order-management.en.md');
    expect(orderTroubleshooting).toContain('refund-policy.en.md');
    expect(orderTroubleshooting).toContain('return-shipping-faq.en.md');
    expect(contactSupport).not.toMatch(/My Orders → Cancel/i);
    expect(contactSupport).toMatch(
      /Cancel order \| No self-service cancel.*contact support/i,
    );
  });

  it('COD 文档不承诺退货运费覆盖，退货口径只引用 Return Shipping FAQ', () => {
    expect(codPayment).not.toMatch(/Return shipping covered/i);
    expect(codPayment).not.toMatch(/free return shipping/i);
    expect(codPayment).toContain(
      '[Return Shipping FAQ](return-shipping-faq.en.md)',
    );
    expect(returnShippingFaq).toMatch(
      /does not publish a fixed return-shipping cost table/i,
    );
  });

  it('product-faq 退货口径与 canonical 一致，不保留固定时限或运费承诺', () => {
    const forbidden: Array<[string, RegExp]> = [
      ['7 天退货政策', /7[- ]day return/i],
      ['固定 7 天申请', /within \*\*7 days/i],
      ['固定 48 小时申请', /\b48 hours\b/i],
      ['退货运费可能适用', /Return shipping may apply/i],
      ['固定退货品类排除', /non-returnable|underwear|swimwear/i],
      ['自动退货换货或全额退款承诺', /return and replacement|full refund/i],
      ['闪购无退货承诺', /No returns \(unless damaged\)/i],
      ['可退货或最终销售暗示', /returnable|final sale/i],
    ];
    for (const [name, pattern] of forbidden) {
      expect({ name, matched: pattern.test(productFaq) }).toEqual({
        name,
        matched: false,
      });
    }
    expect(productFaq).toMatch(/self-service return flow/i);
    expect(productFaq).toMatch(/no fixed return window/i);
    expect(productFaq).toContain('../order/refund-policy.en.md');
    expect(productFaq).toContain('../order/return-shipping-faq.en.md');
  });

  it('订单售后文档不写死未实现承诺、固定时效或动态数值', () => {
    const forbidden: Array<[string, RegExp]> = [
      ['7 天自动完成', /7 days|seven days/i],
      ['Delivered 状态', /Delivered/i],
      ['30 天退货', /30 days/i],
      ['24-48 小时审核', /24\s*[-–]\s*48 hours/i],
      ['固定 24/48 小时', /\b24 hours\b|\b48 hours\b/i],
      ['固定工作日', /business days/i],
      ['10% 补偿券', /10% compensation|compensation coupon/i],
      [
        '退货面单/取件/上门',
        /return label|return shipping label|prepaid|courier pickup|drop-off|self-arranged/i,
      ],
      ['固定快递公司', /J&T|LBC|Ninja Van/i],
      ['固定金额', /₱\s?[\d,]+/],
      [
        '固定支付渠道清单',
        /GCash|PayMaya|Cash on Delivery|\bCOD\b|Credit\/Debit Card|Bank Transfer/i,
      ],
      [
        '自助取消步骤',
        /Click \*\*Cancel\*\*|Request Return|Request Return\/Refund|How to Cancel an Order/i,
      ],
      ['手动确认收货', /manually confirm receipt/i],
      ['评价入口', /Write Review|\*\*Completed\*\* tab/i],
      [
        '固定退货金额表',
        /Item not received|Item defective\/damaged|Changed mind|Late delivery/i,
      ],
      [
        '固定扣款退款时限',
        /temporary holds|5-12 business days|3-5 business days/i,
      ],
      [
        '固定申请时限',
        /return within 24 hours|Request a \*\*return\*\* within/i,
      ],
    ];
    for (const doc of orderDocs) {
      for (const [name, pattern] of forbidden) {
        expect({ name, matched: pattern.test(doc) }).toEqual({
          name,
          matched: false,
        });
      }
    }
  });
});

/**
 * P4c：抽奖与 VIP 口径必须与可执行发放/抽奖/拼团开奖及 VIP 字段语义一致。
 *
 * 系统没有售票抽奖、票价/未中奖退款、固定开奖/领奖时效、KYC/年龄/一人一号/
 * 渠道/税费/禁入限制，也没有 VIP 等级计算与权益兑现；文档不得保留这些承诺。
 */
describe('抽奖与 VIP 政策接地（P4c）', () => {
  const luckyDrawRules = readKnowledgeDoc('lucky-draw/lucky-draw-rules.en.md');
  const vipBenefits = readKnowledgeDoc('user/vip-benefits.en.md');

  it.each([
    ['lucky-draw/lucky-draw-rules.en.md', luckyDrawRules],
    ['user/vip-benefits.en.md', vipBenefits],
  ])('%s 声明治理元数据', (_file, doc) => {
    const meta = readFrontmatter(doc);
    expect(meta.owner).toBe('ai-customer');
    expect(meta.effectiveDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(meta.truthType).toBe('policy');
  });

  it('抽奖文档描述免费票源、原子用票、奖品类型与拼团加权开奖', () => {
    expect(luckyDrawRules).toMatch(/issued \*\*free\*\* with eligible orders/i);
    expect(luckyDrawRules).toMatch(/Tickets are \*\*not sold\*\*/i);
    expect(luckyDrawRules).toMatch(/one ticket for that order/i);
    expect(luckyDrawRules).toMatch(/human member who has an order/i);
    expect(luckyDrawRules).toMatch(/at most one ticket per activity/i);
    expect(luckyDrawRules).toMatch(/Each ticket can be used once/i);
    expect(luckyDrawRules).toContain('**1 — Coupon:**');
    expect(luckyDrawRules).toContain('**2 — Coins:**');
    expect(luckyDrawRules).toContain('**3 — Cash (wallet balance):**');
    expect(luckyDrawRules).toContain('**4 — Thanks for participating:**');
    expect(luckyDrawRules).toMatch(/Thanks for participating\*\* instead/i);
    expect(luckyDrawRules).toMatch(/no prizes configured/i);
    expect(luckyDrawRules).toMatch(/weighted by the quantity\/entries/i);
    expect(luckyDrawRules).toMatch(
      /winner's order\*\* status becomes \*\*Ready to Ship\*\*/i,
    );
    expect(luckyDrawRules).toMatch(
      /other human members' orders\*\* status becomes \*\*Completed\*\*/i,
    );
    expect(luckyDrawRules).toMatch(/automatically cancelled and refunded/i);
  });

  it('抽奖文档不保留旧售票抽奖与未实现规则', () => {
    const forbidden: Array<[string, RegExp]> = [
      [
        '售卖抽奖票',
        /Each item has a \*\*ticket price\*\*|Purchase \*\*tickets\*\* for the item|Buy lucky draw tickets/i,
      ],
      [
        '票价与未中奖退款',
        /Non-winners get their ticket price refunded|Refund is \*\*automatic\*\*|Refund goes to \*\*wallet balance\*\*/i,
      ],
      ['KYC/年龄限制', /KYC Level|18 years or older|18\+/i],
      ['一人一号', /One account per person/i],
      ['支付渠道', /\b(GCash|PayMaya)\b/i],
      [
        '固定售票与开奖时效',
        /24\s*[-–]\s*72 hours|Ticket Sales Period|Conducted within 1 hour|Via SMS \+ in-app/,
      ],
      [
        '48 小时领奖与重抽',
        /48 hours|claim within|new draw is held|Unclaimed Prizes/i,
      ],
      ['税费', /Winners are responsible for any applicable taxes/i],
      ['员工与机器人禁入', /employees and their relatives|bot participation/i],
      ['票数上限', /Maximum ticket purchase|100 tickets/i],
      ['固定金额', /₱\s?[\d,]+/],
    ];
    for (const [name, pattern] of forbidden) {
      expect({ name, matched: pattern.test(luckyDrawRules) }).toEqual({
        name,
        matched: false,
      });
    }
  });

  it('VIP 文档说明 vipLevel 仅存储/展示且当前无权益实现', () => {
    expect(vipBenefits).toContain('**`vipLevel`**');
    expect(vipBenefits).toContain('**0 — Normal**');
    expect(vipBenefits).toContain('**1 — VIP1**');
    expect(vipBenefits).toContain('**2 — VIP2**');
    expect(vipBenefits).toContain('**3 — VIP3**');
    expect(vipBenefits).toMatch(/stored field only/i);
    expect(vipBenefits).toMatch(
      /does \*\*not\*\* implement or publish any active VIP tier program/i,
    );
    expect(vipBenefits).toMatch(/No qualification or progression rules/i);
    expect(vipBenefits).toMatch(/No implemented tier benefits/i);
    expect(vipBenefits).toMatch(/No automatic evaluation/i);
    expect(vipBenefits).toMatch(/must not promise or invent VIP discounts/i);
  });

  it('VIP 文档不保留旧五档等级、权益矩阵与未实现承诺', () => {
    const forbidden: Array<[string, RegExp]> = [
      [
        '旧五档等级',
        /## Membership Tiers|\*\*(Bronze|Silver|Gold|Platinum|Diamond)\*\*/,
      ],
      [
        '订单/消费门槛',
        /(5\+|20\+|50\+) orders|₱50,000|₱200,000|top 1% spenders|Invitation only/i,
      ],
      ['固定有效期', /Lifetime|within 6 months|12 months/],
      [
        '权益矩阵',
        /\| (Free Shipping|Extra Discount|Priority Support|Birthday Voucher|Exclusive Flash Access|Cashback Rate|Free Return Shipping|Dedicated Account Manager) \|/,
      ],
      [
        '固定百分比/金额',
        /\b(3%|5%|8%|12%|0\.5%|1%|1\.5%|2%|3% off)\b|₱\s?[\d,]+/i,
      ],
      [
        '升级续期降级规则',
        /\*\*Renewal\*\*|Upgrade evaluation runs|downgraded one tier|reviewed quarterly/,
      ],
      [
        'App 进度入口与专属活动',
        /Account → My VIP|## VIP-Exclusive Events|Flash Sale Pre-access|Double Cashback Days|VIP Lucky Draw|Anniversary Gift/,
      ],
      ['24/7 客服', /24\/7/],
      ['KYC Level', /KYC Level/i],
    ];
    for (const [name, pattern] of forbidden) {
      expect({ name, matched: pattern.test(vipBenefits) }).toEqual({
        name,
        matched: false,
      });
    }
  });
});

/**
 * P4d：知识库治理元数据全量覆盖与漂移检查。
 *
 * 全部内置文档必须有 owner/effectiveDate/truthType；写死动态值、旧未接地口径、
 * 非 canonical 重复规则矩阵会被确定性检查拦截；历史豁免必须显式登记。
 */
describe('知识库治理与漂移检查（P4d）', () => {
  const validDoc = (body = '# Example\n\nSafe content.'): string =>
    [
      '---',
      'title: Example',
      'domain: common',
      'docId: example-doc',
      'locale: en',
      'owner: ai-customer',
      'effectiveDate: 2026-12-18',
      'truthType: policy',
      '---',
      '',
      body,
    ].join('\n');

  it('全部内置文档通过治理检查且无遗漏', () => {
    const docs = collectKnowledgeDocs(__dirname);
    expect(docs.length).toBe(27);
    expect(validateKnowledgeGovernance(docs)).toEqual([]);
  });

  it('示例：缺失或非法元数据被拦截', () => {
    const missingOwner = validDoc().replace('owner: ai-customer\n', '');
    const badDate = validDoc().replace(
      'effectiveDate: 2026-12-18',
      'effectiveDate: 2026-13-40',
    );
    const badTruthType = validDoc().replace(
      'truthType: policy',
      'truthType: guess',
    );
    for (const content of [missingOwner, badDate, badTruthType]) {
      const issues = validateKnowledgeGovernance(
        [{ path: 'common/example.en.md', content }],
        [],
      );
      expect(issues.some((issue) => issue.rule === 'missingMetadata')).toBe(
        true,
      );
    }
  });

  it('示例：未豁免文档写死货币金额或百分比被拦截', () => {
    const issues = validateKnowledgeGovernance(
      [
        {
          path: 'user/example.en.md',
          content: validDoc('Withdrawal fee is ₱100 and cashback is 5%.'),
        },
      ],
      [],
    );
    expect(issues.map((issue) => issue.rule)).toContain(
      'hardcodedDynamicValue',
    );
  });

  it('示例：未豁免文档回流 KYC Level 或 24/7 被拦截', () => {
    for (const body of [
      'Complete KYC Level 1 first.',
      'Support is available 24/7.',
    ]) {
      const issues = validateKnowledgeGovernance(
        [{ path: 'common/example.en.md', content: validDoc(body) }],
        [],
      );
      expect(issues.map((issue) => issue.rule)).toContain(
        'ungroundedLegacyClaim',
      );
    }
  });

  it('示例：非 canonical 文档重复规则矩阵被拦截', () => {
    const body =
      '## Stacking Rules\n\n| Scenario | Can Stack? |\n| --- | --- |';
    const issues = validateKnowledgeGovernance(
      [{ path: 'product/example.en.md', content: validDoc(body) }],
      [],
    );
    expect(issues.map((issue) => issue.rule)).toContain(
      'duplicateCanonicalTopic',
    );
  });

  it('示例：重复 docId+locale 业务键被拦截', () => {
    const doc = { path: 'common/a.en.md', content: validDoc() };
    const issues = validateKnowledgeGovernance(
      [doc, { path: 'common/b.en.md', content: validDoc() }],
      [],
    );
    expect(issues.map((issue) => issue.rule)).toContain('duplicateBusinessKey');
  });

  it('历史豁免显式登记、指向真实文档且不跳过元数据', () => {
    const docs = collectKnowledgeDocs(__dirname);
    const paths = new Set(docs.map((doc) => doc.path));
    for (const exemption of LEGACY_GOVERNANCE_EXEMPTIONS) {
      expect({
        path: exemption.path,
        exists: paths.has(exemption.path),
      }).toEqual({
        path: exemption.path,
        exists: true,
      });
      expect(exemption.reason.trim().length).toBeGreaterThan(0);
    }

    const exemptedDoc = docs.find(
      (doc) => doc.path === 'product/product-authenticity.en.md',
    );
    expect(exemptedDoc).toBeDefined();
    expect(
      validateKnowledgeGovernance(
        [
          {
            path: exemptedDoc!.path,
            content: exemptedDoc!.content.replace('owner: ai-customer\n', ''),
          },
        ],
        LEGACY_GOVERNANCE_EXEMPTIONS,
      ).map((issue) => issue.rule),
    ).toContain('missingMetadata');
  });
});
