import { describe, expect, it } from 'vitest';
import { aiIntentLabel, aiMetricDimensionLabel } from '@/lib/ai-ops-labels';

describe('ai-ops-labels', () => {
  it('维度标签翻译已知 code，ALL 显示全部', () => {
    expect(aiMetricDimensionLabel('ALL', 'ALL')).toBe('全部');
    expect(aiMetricDimensionLabel('INTENT_CLASS', 'tool')).toBe(
      '意图类型:工具型',
    );
    expect(aiMetricDimensionLabel('INTENT_CLASS', 'knowledge')).toBe(
      '意图类型:知识型',
    );
    expect(aiMetricDimensionLabel('INTENT', 'user')).toBe('意图:用户');
    expect(aiMetricDimensionLabel('INTENT', 'order')).toBe('意图:订单');
  });

  it('未知维度或取值原样回退，不吞掉信息', () => {
    expect(aiMetricDimensionLabel('INTENT', 'new-intent')).toBe(
      '意图:new-intent',
    );
    expect(aiMetricDimensionLabel('CHANNEL', 'app')).toBe('CHANNEL:app');
  });

  it('意图 code 翻译，空值显示占位符', () => {
    expect(aiIntentLabel('order')).toBe('订单');
    expect(aiIntentLabel('rag')).toBe('知识检索');
    expect(aiIntentLabel('unknown-intent')).toBe('unknown-intent');
    expect(aiIntentLabel(null)).toBe('—');
  });
});
