import { orderPromptConfig } from './order-prompt';
import { couponPromptConfig } from './coupon-prompt';
import { walletPromptConfig } from './wallet-prompt';
import { findLegacyConflicts } from '../prompt-policy';

const configs = {
  order: orderPromptConfig,
  coupon: couponPromptConfig,
  wallet: walletPromptConfig,
};

describe('优惠组合提示词接地', () => {
  for (const [domain, config] of Object.entries(configs)) {
    const text = JSON.stringify(config);

    it(`${domain} prompt 要求具体组合先调用 previewCheckout`, () => {
      expect(text).toContain('previewCheckout');
      expect(text).toContain('Do NOT infer stacking rules yourself');
      expect(text).toContain('unappliedReasons');
    });

    it(`${domain} prompt 要求无商品时查询策略与用户状态`, () => {
      expect(text).toContain('without treasureId');
      expect(text).toContain('policy and userState');
    });

    it(`${domain} prompt 要求失败降级为以结算页为准`, () => {
      expect(text).toContain('subject to the checkout page');
      expect(text).toContain('do NOT promise');
    });

    it(`${domain} prompt 不主动对无券无币用户罗列限制`, () => {
      expect(text).toContain('no unused coupons and no coins');
      expect(text).toContain('do NOT proactively list stacking restrictions');
    });

    it(`${domain} prompt 不含旧确认流程冲突措辞`, () => {
      expect(findLegacyConflicts(text)).toEqual([]);
    });
  }

  it('wallet prompt 要求渠道费率/限额先查工具且不写死', () => {
    const text = JSON.stringify(walletPromptConfig);
    expect(text).toContain('getPaymentChannels');
    expect(text).toContain('Do NOT hardcode channel names, fee rates, or limits');
  });
});
