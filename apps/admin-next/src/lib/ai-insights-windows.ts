const DAY_MS = 24 * 60 * 60 * 1000;

export type InsightComparisonMode = 'today' | 'last7';

export interface InsightWindow {
  from: string;
  to: string;
}

export interface InsightComparisonWindows {
  mode: InsightComparisonMode;
  current: InsightWindow;
  previous: InsightWindow;
}

function utcStartOfDay(now: Date): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

/**
 * 计算「本期 / 对比期」两个等长区间。
 *
 * - today：本期从 UTC 当日 00:00 到现在，对比期是昨天同一时段（长度相同）；
 * - last7：本期近 7 天，对比期是再往前 7 天。
 *
 * 一律用完整 ISO 时间，后端据此精确截取，不会扩到整天。
 */
export function insightComparisonWindows(
  mode: InsightComparisonMode,
  now: Date = new Date(),
): InsightComparisonWindows {
  if (mode === 'today') {
    const start = utcStartOfDay(now);
    return {
      mode,
      current: { from: new Date(start).toISOString(), to: now.toISOString() },
      previous: {
        from: new Date(start - DAY_MS).toISOString(),
        to: new Date(now.getTime() - DAY_MS).toISOString(),
      },
    };
  }

  const end = now.getTime();
  const start = end - 7 * DAY_MS;
  return {
    mode,
    current: {
      from: new Date(start).toISOString(),
      to: new Date(end).toISOString(),
    },
    previous: {
      from: new Date(start - 7 * DAY_MS).toISOString(),
      to: new Date(start).toISOString(),
    },
  };
}

/** 「截至 HH:mm（UTC）」：今日窗口的截止时刻，按 UTC 展示。 */
export function formatUtcAsOf(now: Date = new Date()): string {
  const hh = String(now.getUTCHours()).padStart(2, '0');
  const mm = String(now.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}
