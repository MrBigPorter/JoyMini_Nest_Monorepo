import { resolveExecutionOrder } from './dependency-resolver';

/**
 * 多 Agent 编排的依赖排序契约。
 *
 * DEPENDENCY_MAP 语义：key 是前置 Agent，values 依赖 key，必须先跑 key。
 *   product → [coupon, wallet]
 *   order   → [coupon, wallet]
 *   kyc     → [wallet]
 */
describe('resolveExecutionOrder · 多 Agent 依赖排序', () => {
  it('product 先于依赖它的 coupon / wallet', () => {
    expect(resolveExecutionOrder(['coupon', 'product', 'wallet'])).toEqual([
      'product',
      'coupon',
      'wallet',
    ]);
  });

  it('kyc 先于依赖它的 wallet（提现前需要 KYC）', () => {
    expect(resolveExecutionOrder(['wallet', 'kyc'])).toEqual(['kyc', 'wallet']);
  });

  it('没有依赖关系的标签保持原顺序', () => {
    expect(resolveExecutionOrder(['general', 'rag'])).toEqual([
      'general',
      'rag',
    ]);
  });

  it('没有命中任何规则时原样返回', () => {
    expect(resolveExecutionOrder(['general'])).toEqual(['general']);
    expect(resolveExecutionOrder([])).toEqual([]);
  });

  // 回归：resolver 曾只处理 DEPENDENCY_MAP 里第一条命中的规则，
  // 两个前置同时出现时第二个前置会被挪到依赖方之后（order 排在 coupon 后面）。
  // 现在改为稳定拓扑排序，两个前置都必须排在 coupon / wallet 之前。
  it('两个前置同时出现时，都排在依赖方之前', () => {
    expect(
      resolveExecutionOrder(['order', 'product', 'coupon', 'wallet']),
    ).toEqual(['order', 'product', 'coupon', 'wallet']);
  });

  it('同层候选按原始顺序稳定输出', () => {
    expect(resolveExecutionOrder(['wallet', 'product', 'coupon'])).toEqual([
      'product',
      'wallet',
      'coupon',
    ]);
  });

  it('重复 label 只保留一次，且位置取首次出现', () => {
    expect(resolveExecutionOrder(['coupon', 'product', 'coupon'])).toEqual([
      'product',
      'coupon',
    ]);
  });
});
