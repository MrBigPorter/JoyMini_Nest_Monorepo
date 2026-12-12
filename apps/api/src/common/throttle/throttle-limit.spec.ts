import {
  DEFAULT_THROTTLE_LIMIT_PER_MIN,
  resolveThrottleLimitPerMin,
} from './throttle-limit';

describe('resolveThrottleLimitPerMin', () => {
  it('未设置时回落 60（生产默认，行为不变）', () => {
    expect(resolveThrottleLimitPerMin({})).toBe(
      DEFAULT_THROTTLE_LIMIT_PER_MIN,
    );
    expect(resolveThrottleLimitPerMin({ THROTTLE_LIMIT_PER_MIN: '  ' })).toBe(
      DEFAULT_THROTTLE_LIMIT_PER_MIN,
    );
  });

  it('正整数按原值生效（dev 放大验收吞吐）', () => {
    expect(resolveThrottleLimitPerMin({ THROTTLE_LIMIT_PER_MIN: '600' })).toBe(
      600,
    );
    expect(resolveThrottleLimitPerMin({ THROTTLE_LIMIT_PER_MIN: ' 1 ' })).toBe(
      1,
    );
  });

  it.each(['0', '-5', '1.5', 'abc', '60x'])(
    '非法值 %s 回落默认值，不变成无限制',
    (raw) => {
      expect(
        resolveThrottleLimitPerMin({ THROTTLE_LIMIT_PER_MIN: raw }),
      ).toBe(DEFAULT_THROTTLE_LIMIT_PER_MIN);
    },
  );
});
