import { describe, expect, it } from 'vitest';
import {
  applyFeedbackFilters,
  buildQualityHref,
  hasFeedbackFilters,
  parseFeedbackFilters,
  toLocalDayRangeIso,
} from '@/lib/ai-ops-quality-filters';

describe('ai-ops-quality-filters', () => {
  it('解析合法参数；未带 queue 时默认落在待办队列', () => {
    expect(
      parseFeedbackFilters(
        '?reviewStatus=PENDING&failureKind=SERVICE_ERROR&resolution=OPEN&signal=abandoned',
      ),
    ).toEqual({
      reviewStatus: 'PENDING',
      failureKind: 'SERVICE_ERROR',
      resolution: 'OPEN',
      signal: 'abandoned',
      queue: 'TODO',
      traffic: 'business',
      from: '',
      to: '',
    });
  });

  it('显式 queue=ALL 才是全量；非法队列值退回默认待办', () => {
    expect(parseFeedbackFilters('?queue=ALL').queue).toBe('ALL');
    expect(parseFeedbackFilters('?queue=SIGNAL').queue).toBe('SIGNAL');
    expect(parseFeedbackFilters('?queue=BOGUS').queue).toBe('TODO');
  });

  it('接受人工复核用的归因值', () => {
    for (const kind of [
      'KNOWLEDGE_GAP',
      'ROUTING',
      'PROMPT',
      'PRODUCT_GAP',
      'LANGUAGE',
    ]) {
      expect(parseFeedbackFilters(`?failureKind=${kind}`).failureKind).toBe(
        kind,
      );
    }
  });

  it('非法值被忽略，不产生筛选', () => {
    expect(
      parseFeedbackFilters(
        '?reviewStatus=BOGUS&failureKind=NOPE&resolution=X&signal=other',
      ),
    ).toEqual({
      reviewStatus: '',
      failureKind: '',
      resolution: '',
      signal: '',
      queue: 'TODO',
      traffic: 'business',
      from: '',
      to: '',
    });
  });

  it('应用筛选时保留无关参数，空值删除', () => {
    const current = new URLSearchParams('tab=eval&failureKind=SERVICE_ERROR');

    const next = applyFeedbackFilters(current, {
      failureKind: '',
      signal: 'abandoned',
    });

    expect(next.get('tab')).toBe('eval');
    expect(next.has('failureKind')).toBe(false);
    expect(next.get('signal')).toBe('abandoned');
  });

  it('下钻链接只带一个筛选，避免卡片数与列表数不一致', () => {
    expect(buildQualityHref({ failureKind: 'MODEL_ERROR' })).toBe(
      '/ai-ops/quality?failureKind=MODEL_ERROR',
    );
    expect(
      buildQualityHref({
        failureKind: 'MODEL_ERROR',
        signal: 'abandoned',
      }),
    ).toBe('/ai-ops/quality?failureKind=MODEL_ERROR&signal=abandoned');
    expect(buildQualityHref({})).toBe('/ai-ops/quality');
  });

  it('解析日期窗并在下钻链接中保留', () => {
    const filters = parseFeedbackFilters(
      '?queue=TODO&from=2026-11-20&to=2026-11-20',
    );

    expect(filters.from).toBe('2026-11-20');
    expect(filters.to).toBe('2026-11-20');
    expect(
      buildQualityHref({
        queue: 'TODO',
        from: filters.from,
        to: filters.to,
      }),
    ).toBe('/ai-ops/quality?queue=TODO&from=2026-11-20&to=2026-11-20');
    expect(parseFeedbackFilters('?from=2026-13-99').from).toBe('');
  });

  it('hasFeedbackFilters 只在有筛选时为 true（默认待办队列不算筛选）', () => {
    expect(
      hasFeedbackFilters({
        reviewStatus: '',
        failureKind: '',
        resolution: '',
        signal: '',
        queue: 'TODO',
        traffic: 'business',
        from: '',
        to: '',
      }),
    ).toBe(false);
    expect(
      hasFeedbackFilters({
        reviewStatus: 'PENDING',
        failureKind: '',
        resolution: '',
        signal: '',
        queue: 'TODO',
        traffic: 'business',
        from: '',
        to: '',
      }),
    ).toBe(true);
    expect(
      hasFeedbackFilters({
        reviewStatus: '',
        failureKind: '',
        resolution: '',
        signal: '',
        queue: 'ALL',
        traffic: 'business',
        from: '',
        to: '',
      }),
    ).toBe(true);
  });

  it('流量口径默认 business；显式选测试/验收流量才算筛选并保留在链接里', () => {
    expect(parseFeedbackFilters('').traffic).toBe('business');
    expect(parseFeedbackFilters('?traffic=sim').traffic).toBe('sim');
    expect(parseFeedbackFilters('?traffic=BOGUS').traffic).toBe('business');
    expect(buildQualityHref({ traffic: 'acceptance' })).toBe(
      '/ai-ops/quality?traffic=acceptance',
    );
    expect(
      hasFeedbackFilters({
        reviewStatus: '',
        failureKind: '',
        resolution: '',
        signal: '',
        queue: 'TODO',
        traffic: 'real',
        from: '',
        to: '',
      }),
    ).toBe(true);
    expect(
      hasFeedbackFilters({
        reviewStatus: '',
        failureKind: '',
        resolution: '',
        signal: '',
        queue: 'TODO',
        traffic: 'business',
        from: '',
        to: '',
      }),
    ).toBe(false);
  });
});

describe('toLocalDayRangeIso', () => {
  // 断言用本地日历构造，因此在 TZ=Asia/Shanghai 与 TZ=UTC 下都成立：
  // 区间必须覆盖本地日 00:00 到次日 00:00，而不是 UTC 日界。
  it('把 date-only 转成本地日界 ISO 区间', () => {
    const range = toLocalDayRangeIso('2026-11-24', '2026-11-24');

    expect(new Date(range.from!).getTime()).toBe(
      new Date(2026, 10, 24, 0, 0, 0, 0).getTime(),
    );
    expect(new Date(range.to!).getTime()).toBe(
      new Date(2026, 10, 25, 0, 0, 0, 0).getTime() - 1,
    );
  });

  it('只给一端时只产生一端', () => {
    const range = toLocalDayRangeIso('2026-11-24', '');

    expect(range.from).toBe(new Date(2026, 10, 24).toISOString());
    expect(range.to).toBeUndefined();
  });

  it('空值与非法日期不产生参数', () => {
    expect(toLocalDayRangeIso('', '')).toEqual({});
    expect(toLocalDayRangeIso('2026-02-30', 'abc')).toEqual({});
    expect(toLocalDayRangeIso('2026-11-24T10:00:00Z', '')).toEqual({});
  });
});
