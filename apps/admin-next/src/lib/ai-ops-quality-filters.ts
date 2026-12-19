export const REVIEW_STATUS_VALUES = ['PENDING', 'REVIEWED', 'IGNORED'] as const;
export type FeedbackReviewStatus = (typeof REVIEW_STATUS_VALUES)[number];

export const FAILURE_KIND_VALUES = [
  'MODEL_ERROR',
  'SERVICE_ERROR',
  'EXPECTED_TRANSFER',
  'UNEXPECTED_TRANSFER',
  'USER_ABANDONED',
  'REPEATED_QUESTION',
  'KNOWLEDGE_GAP',
  'ROUTING',
  'PROMPT',
  'PRODUCT_GAP',
  'LANGUAGE',
  'UNKNOWN',
] as const;
export type FeedbackFailureKind = (typeof FAILURE_KIND_VALUES)[number];

export const RESOLUTION_VALUES = [
  'OPEN',
  'CONFIRMED',
  'EXCLUDED',
  'ADDED_TO_EVAL',
  'FIXED_PENDING_VERIFY',
  'CLOSED',
  'NO_ISSUE',
] as const;
export type FeedbackResolution = (typeof RESOLUTION_VALUES)[number];

export const SIGNAL_VALUES = [
  'transferred',
  'repeated_question',
  'abandoned',
] as const;
export type FeedbackSignal = (typeof SIGNAL_VALUES)[number];

export const QUEUE_VALUES = ['ALL', 'TODO', 'SIGNAL'] as const;
export type FeedbackQueue = (typeof QUEUE_VALUES)[number];

export const FEEDBACK_TRAFFIC_VALUES = [
  'business',
  'real',
  'sim',
  'acceptance',
  'all',
] as const;
export type FeedbackTraffic = (typeof FEEDBACK_TRAFFIC_VALUES)[number];

/** 默认业务口径（real + sim，排除验收流量）；测试/验收流量要显式选择才进队列。 */
export const DEFAULT_FEEDBACK_TRAFFIC: FeedbackTraffic = 'business';

/**
 * 质量页是「待分诊」工作台：URL 不带 `queue` 时默认落在待办队列，
 * 这样 KPI「待分诊」= `summary.pending` = 列表总数（同一 actionable 口径）。
 * 要看全量必须先显式选 `queue=ALL`，空参数不再表示「全部」——
 * 否则「打开页面看到待办」与「KPI 口径」会互相打架。
 *
 * `ALL` 只是前端哨兵，请求列表时不发送该值。
 */
export const DEFAULT_FEEDBACK_QUEUE: FeedbackQueue = 'TODO';

export interface FeedbackFilters {
  reviewStatus: '' | FeedbackReviewStatus;
  failureKind: '' | FeedbackFailureKind;
  resolution: '' | FeedbackResolution;
  signal: '' | FeedbackSignal;
  /** 解析结果永远有值（缺省 TODO）；`''` 只用于「清除筛选」删除 URL key。 */
  queue: '' | FeedbackQueue;
  /** 解析结果永远有值（缺省 business）；`''` 只用于「清除筛选」删除 URL key。 */
  traffic: '' | FeedbackTraffic;
  from: string;
  to: string;
}

export const EMPTY_FEEDBACK_FILTERS: FeedbackFilters = {
  reviewStatus: '',
  failureKind: '',
  resolution: '',
  signal: '',
  queue: DEFAULT_FEEDBACK_QUEUE,
  traffic: DEFAULT_FEEDBACK_TRAFFIC,
  from: '',
  to: '',
};

function parseDate(value: string | null): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
    ? value
    : '';
}

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 按本地日历构造日界；构造后回读，过滤 2026-02-30 这类溢出日期。 */
function localDayStart(value: string): Date | null {
  const match = DATE_ONLY_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

/**
 * URL 里保持 `YYYY-MM-DD`，请求前转成本地日界 ISO 区间：
 * `[本地该日 00:00, 次日 00:00)`，结束端减 1ms 对齐后端的 `lte`。
 * 后端对含 "T" 的值按时间戳解析，因此不会按服务器时区重新解释日期。
 */
export function toLocalDayRangeIso(
  from: string,
  to: string,
): { from?: string; to?: string } {
  const fromStart = from ? localDayStart(from) : null;
  const toStart = to ? localDayStart(to) : null;
  const toEnd = toStart
    ? new Date(
        new Date(
          toStart.getFullYear(),
          toStart.getMonth(),
          toStart.getDate() + 1,
        ).getTime() - 1,
      )
    : null;
  return {
    ...(fromStart ? { from: fromStart.toISOString() } : {}),
    ...(toEnd ? { to: toEnd.toISOString() } : {}),
  };
}

function pick<T extends readonly string[]>(
  values: T,
  raw: string | null,
): '' | T[number] {
  if (!raw) return '';
  return (values as readonly string[]).includes(raw) ? (raw as T[number]) : '';
}

/** 解析 URL 参数；非法值静默忽略，避免脏链接让页面报错。 */
export function parseFeedbackFilters(search: string): FeedbackFilters {
  const params = new URLSearchParams(search);
  const queue = pick(QUEUE_VALUES, params.get('queue'));
  const traffic = pick(FEEDBACK_TRAFFIC_VALUES, params.get('traffic'));
  return {
    reviewStatus: pick(
      REVIEW_STATUS_VALUES,
      params.get('reviewStatus'),
    ) as FeedbackFilters['reviewStatus'],
    failureKind: pick(
      FAILURE_KIND_VALUES,
      params.get('failureKind'),
    ) as FeedbackFilters['failureKind'],
    resolution: pick(
      RESOLUTION_VALUES,
      params.get('resolution'),
    ) as FeedbackFilters['resolution'],
    signal: pick(
      SIGNAL_VALUES,
      params.get('signal'),
    ) as FeedbackFilters['signal'],
    // 缺失/非法都退回默认待办队列；只有显式 `queue=ALL` 才是全量。
    queue: queue || DEFAULT_FEEDBACK_QUEUE,
    // 缺失/非法都退回业务口径；测试/验收流量需显式选择。
    traffic: traffic || DEFAULT_FEEDBACK_TRAFFIC,
    from: parseDate(params.get('from')),
    to: parseDate(params.get('to')),
  };
}

/** 在现有参数上应用筛选；空值删除 key，保留无关参数。 */
export function applyFeedbackFilters(
  current: URLSearchParams,
  patch: Partial<FeedbackFilters>,
): URLSearchParams {
  const next = new URLSearchParams(current.toString());
  for (const key of [
    'reviewStatus',
    'failureKind',
    'resolution',
    'signal',
    'queue',
    'traffic',
    'from',
    'to',
  ] as const) {
    if (!(key in patch)) continue;
    const value = patch[key];
    if (value) next.set(key, value);
    else next.delete(key);
  }
  return next;
}

/** 单参数下钻链接：清空其他筛选，保证卡片数 = 列表数。 */
export function buildQualityHref(filters: Partial<FeedbackFilters>): string {
  const params = new URLSearchParams();
  for (const key of [
    'reviewStatus',
    'failureKind',
    'resolution',
    'signal',
    'queue',
    'traffic',
    'from',
    'to',
  ] as const) {
    const value = filters[key];
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return query ? `/ai-ops/quality?${query}` : '/ai-ops/quality';
}

export function hasFeedbackFilters(filters: FeedbackFilters): boolean {
  return Boolean(
    filters.reviewStatus ||
    filters.failureKind ||
    filters.resolution ||
    filters.signal ||
    // 默认待办队列与默认业务口径不算筛选条件，「清除筛选」后应回到默认。
    filters.queue !== DEFAULT_FEEDBACK_QUEUE ||
    filters.traffic !== DEFAULT_FEEDBACK_TRAFFIC ||
    filters.from ||
    filters.to,
  );
}
