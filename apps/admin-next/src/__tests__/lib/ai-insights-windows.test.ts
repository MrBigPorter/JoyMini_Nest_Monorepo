import { describe, expect, it } from 'vitest';
import {
  formatUtcAsOf,
  insightComparisonWindows,
} from '@/lib/ai-insights-windows';

function lengthOf(window: { from: string; to: string }): number {
  return new Date(window.to).getTime() - new Date(window.from).getTime();
}

describe('insightComparisonWindows', () => {
  it('今天 vs 昨天同一时段：两期等长，本期从 UTC 0 点开始', () => {
    const now = new Date('2026-12-12T06:30:00.000Z');
    const { current, previous } = insightComparisonWindows('today', now);

    expect(current.from).toBe('2026-12-12T00:00:00.000Z');
    expect(current.to).toBe('2026-12-12T06:30:00.000Z');
    expect(previous.from).toBe('2026-12-11T00:00:00.000Z');
    expect(previous.to).toBe('2026-12-11T06:30:00.000Z');
    expect(lengthOf(current)).toBe(lengthOf(previous));
  });

  it('近 7 天 vs 前 7 天：两期都是 7 天且首尾相接', () => {
    const now = new Date('2026-12-12T06:30:00.000Z');
    const { current, previous } = insightComparisonWindows('last7', now);

    expect(lengthOf(current)).toBe(7 * 24 * 60 * 60 * 1000);
    expect(lengthOf(previous)).toBe(7 * 24 * 60 * 60 * 1000);
    expect(previous.to).toBe(current.from);
  });

  it('输出完整 ISO 时间，便于后端精确截取而不扩到整天', () => {
    const windows = insightComparisonWindows(
      'today',
      new Date('2026-12-12T06:30:00.000Z'),
    );
    expect(windows.current.from).toContain('T');
    expect(windows.current.to).toContain('T');
  });
});

describe('formatUtcAsOf', () => {
  it('按 UTC 输出 HH:mm', () => {
    expect(formatUtcAsOf(new Date('2026-12-12T06:05:00.000Z'))).toBe('06:05');
  });
});
