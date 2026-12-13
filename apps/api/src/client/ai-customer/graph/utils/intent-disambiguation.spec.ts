import {
  detectPromoDrawSignal,
  matchPromoDrawSignal,
} from './intent-disambiguation';

describe('intent-disambiguation', () => {
  describe('detectPromoDrawSignal', () => {
    it('返回 promo：促销 / 优惠问句', () => {
      expect(detectPromoDrawSignal('大促活动怎么参加')).toBe('promo');
      expect(detectPromoDrawSignal('这周有什么优惠')).toBe('promo');
    });

    it('返回 draw：抽奖 / 转盘问句', () => {
      expect(detectPromoDrawSignal('抽奖活动怎么参加')).toBe('draw');
      expect(detectPromoDrawSignal('幸运大转盘什么时候开奖')).toBe('draw');
    });

    it('返回 mixed：两类信号同时出现', () => {
      expect(detectPromoDrawSignal('大促抽奖怎么参加')).toBe('mixed');
      expect(detectPromoDrawSignal('discount and lottery rules')).toBe('mixed');
    });

    it('返回 none：共享措辞不构成信号', () => {
      expect(detectPromoDrawSignal('活动怎么参加')).toBe('none');
      expect(detectPromoDrawSignal('我的订单到哪了')).toBe('none');
      expect(detectPromoDrawSignal('')).toBe('none');
    });

    it('英文按词边界匹配：withdraw 不得命中 draw', () => {
      expect(detectPromoDrawSignal('How do I withdraw balance?')).toBe('none');
      expect(detectPromoDrawSignal('withdrawal failed')).toBe('none');
    });

    it('英文信号大小写不敏感', () => {
      expect(detectPromoDrawSignal('Any PROMOTION this week?')).toBe('promo');
      expect(detectPromoDrawSignal('Prize list')).toBe('draw');
    });

    it('中英混合按两类信号判定', () => {
      expect(detectPromoDrawSignal('coupon 怎么领')).toBe('promo');
      expect(detectPromoDrawSignal('lucky draw 怎么参加')).toBe('draw');
    });
  });

  describe('matchPromoDrawSignal', () => {
    it('返回命中词，便于日志还原裁剪原因', () => {
      const match = matchPromoDrawSignal('大促活动怎么参加');
      expect(match.signal).toBe('promo');
      expect(match.promoTerms).toContain('大促');
      expect(match.drawTerms).toEqual([]);
    });

    it('mixed 同时给出两边命中词', () => {
      const match = matchPromoDrawSignal('大促抽奖怎么参加');
      expect(match.signal).toBe('mixed');
      expect(match.promoTerms).toContain('大促');
      expect(match.drawTerms).toContain('抽奖');
    });
  });
});
