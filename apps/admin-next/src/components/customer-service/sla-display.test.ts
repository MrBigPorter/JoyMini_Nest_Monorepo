import { describe, expect, it } from 'vitest';
import { describeWait } from './sla-display';

describe('describeWait 等待与 SLA', () => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);

  it('优先用 waitingSince 实时计算，轮询间隔内也推进', () => {
    const wait = describeWait(
      { waitingSince: now - 95_000, waitingSeconds: 1 },
      5,
      now,
    );

    expect(wait).toEqual({ seconds: 95, text: '1:35', breached: false });
  });

  it('达到阈值即超 SLA，与后端 evaluateSupportQueue 的 >= 口径一致', () => {
    expect(
      describeWait({ waitingSince: now - 300_000 }, 5, now)?.breached,
    ).toBe(true);
    expect(
      describeWait({ waitingSince: now - 299_000 }, 5, now)?.breached,
    ).toBe(false);
  });

  it('没有 waitingSince 时回落到 waitingSeconds 快照', () => {
    expect(describeWait({ waitingSeconds: 65 }, 5, now)).toEqual({
      seconds: 65,
      text: '1:05',
      breached: false,
    });
  });

  it('阈值未知时不把「未知」冒充成「未超时」', () => {
    expect(
      describeWait({ waitingSeconds: 600 }, null, now)?.breached,
    ).toBeNull();
    expect(
      describeWait({ waitingSeconds: 600 }, undefined, now)?.breached,
    ).toBeNull();
    expect(describeWait({ waitingSeconds: 600 }, 0, now)?.breached).toBeNull();
  });

  it('没有等待起点或秒数时返回 null', () => {
    expect(describeWait({}, 5, now)).toBeNull();
    expect(
      describeWait({ waitingSince: null, waitingSeconds: null }, 5, now),
    ).toBeNull();
  });

  it('时钟偏差导致负数时归零', () => {
    const wait = describeWait({ waitingSince: now + 5_000 }, 5, now);

    expect(wait?.seconds).toBe(0);
    expect(wait?.text).toBe('0:00');
  });
});
