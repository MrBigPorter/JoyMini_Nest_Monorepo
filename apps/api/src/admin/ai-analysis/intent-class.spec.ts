import { classifyIntent, isRetrievalAttempted } from './intent-class';

describe('intent-class', () => {
  it('rag 是唯一知识型意图，大小写与空白归一', () => {
    expect(classifyIntent('rag')).toBe('knowledge');
    expect(classifyIntent(' RAG ')).toBe('knowledge');
  });

  it('业务路由标签是工具型，含历史别名 lucky', () => {
    for (const intent of [
      'order',
      'wallet',
      'coupon',
      'user',
      'product',
      'kyc',
      'lucky-draw',
      'lucky',
      'Order',
    ]) {
      expect(classifyIntent(intent)).toBe('tool');
    }
  });

  it('general、空值与未登记值一律 unknown，不默认算知识缺口', () => {
    for (const intent of [
      'general',
      '',
      '   ',
      null,
      undefined,
      'supervised',
      'POLICY',
      'GENERAL',
      'ORDER_QUERY',
      'DEPOSIT',
      'refund',
      'transfer',
    ]) {
      expect(classifyIntent(intent as string | null | undefined)).toBe(
        'unknown',
      );
    }
  });

  it('检索是否尝试：只有显式 false 才算未尝试', () => {
    expect(isRetrievalAttempted({ retrieval: { attempted: true } })).toBe(true);
    expect(isRetrievalAttempted({ retrieval: { attempted: false } })).toBe(
      false,
    );
    expect(isRetrievalAttempted({ retrieval: {} })).toBe(true);
    expect(isRetrievalAttempted({})).toBe(true);
    expect(isRetrievalAttempted(null)).toBe(true);
    expect(isRetrievalAttempted(undefined)).toBe(true);
  });
});
