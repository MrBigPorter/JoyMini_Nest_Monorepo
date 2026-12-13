/**
 * 促销 / 抽奖意图消歧
 *
 * 背景：促销问句和抽奖问句共享「活动 / 怎么参加」这类措辞，
 * 单靠向量召回容易把「大促活动怎么参加」吸进 lucky-draw。
 * 这里提供一组纯函数信号，供 IntentClassifier 在标签集产生后
 * 裁剪「语义上不可能的另一种意图」：
 *   - 只有促销信号 → 移除 lucky-draw
 *   - 只有抽奖信号 → 移除 coupon
 *   - 两类信号都有或都没有 → 不干预
 *
 * 词表刻意不含「活动」「怎么参加」这类共享词，避免误伤。
 */

export type PromoDrawSignal = 'promo' | 'draw' | 'mixed' | 'none';

export interface PromoDrawMatch {
  signal: PromoDrawSignal;
  /** 命中的促销词（去重，保持词表顺序） */
  promoTerms: string[];
  /** 命中的抽奖词（去重，保持词表顺序） */
  drawTerms: string[];
}

/** 促销 / 优惠类信号词 */
export const PROMO_TERMS = [
  '大促',
  '促销',
  '优惠',
  '满减',
  '折扣',
  '领券',
  '优惠券',
  '活动规则',
  '活动详情',
  'promotion',
  'promo',
  'coupon',
  'discount',
  'sale',
  'offer',
] as const;

/** 抽奖 / 转盘类信号词 */
export const DRAW_TERMS = [
  '抽奖',
  '转盘',
  '开奖',
  '中奖',
  '奖品',
  '奖池',
  '幸运',
  'lucky draw',
  'prize',
  'winner',
  'lottery',
  'raffle',
] as const;

const CJK_PATTERN = /[一-鿿]/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 中文按子串匹配（无词边界概念），英文按 `\b` 词边界匹配，
 * 这样 `withdraw` 里的 `draw` 不会误命中。
 */
function matchesTerm(text: string, term: string): boolean {
  if (CJK_PATTERN.test(term)) {
    return text.includes(term);
  }
  return new RegExp(`\\b${escapeRegExp(term)}\\b`, 'i').test(text);
}

function collectMatches(text: string, terms: readonly string[]): string[] {
  return terms.filter((term) => matchesTerm(text, term));
}

/**
 * 返回信号类别以及命中的词，便于分类器日志还原裁剪原因。
 */
export function matchPromoDrawSignal(text: string): PromoDrawMatch {
  const normalized = text ?? '';
  const promoTerms = collectMatches(normalized, PROMO_TERMS);
  const drawTerms = collectMatches(normalized, DRAW_TERMS);

  let signal: PromoDrawSignal = 'none';
  if (promoTerms.length > 0 && drawTerms.length > 0) {
    signal = 'mixed';
  } else if (promoTerms.length > 0) {
    signal = 'promo';
  } else if (drawTerms.length > 0) {
    signal = 'draw';
  }

  return { signal, promoTerms, drawTerms };
}

export function detectPromoDrawSignal(text: string): PromoDrawSignal {
  return matchPromoDrawSignal(text).signal;
}
