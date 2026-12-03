/**
 * 管理端一键触发的状态常量。
 *
 * 状态与 `eval_trigger_requests.status` 列一一对应；`active_key` 是跨实例的在途锁，
 * 只有终态才允许释放，任何中间态都必须持有。
 */
export const KB_REGRESSION_TRIGGER_STATUSES = [
  'PENDING',
  'DISPATCHED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
] as const;

export type KbRegressionTriggerStatus =
  (typeof KB_REGRESSION_TRIGGER_STATUSES)[number];

/** 终态：唯一允许把 activeKey 置空的两种状态。 */
export const KB_REGRESSION_TRIGGER_TERMINAL_STATUSES = [
  'SUCCEEDED',
  'FAILED',
] as const satisfies readonly KbRegressionTriggerStatus[];

export type KbRegressionTriggerTerminalStatus =
  (typeof KB_REGRESSION_TRIGGER_TERMINAL_STATUSES)[number];

/** 在途：持有 activeKey、需要 cron 同步的状态。 */
export const KB_REGRESSION_TRIGGER_INFLIGHT_STATUSES = [
  'PENDING',
  'DISPATCHED',
  'RUNNING',
] as const satisfies readonly KbRegressionTriggerStatus[];

export function isTerminalTriggerStatus(
  status: string,
): status is KbRegressionTriggerTerminalStatus {
  return (KB_REGRESSION_TRIGGER_TERMINAL_STATUSES as readonly string[]).includes(
    status,
  );
}

/**
 * 写入 activeKey 的唯一入口：在途返回目标基址，终态返回 null。
 * 调用方不得自行决定是否释放锁。
 */
export function activeKeyFor(
  status: KbRegressionTriggerStatus,
  targetApiBaseUrl: string,
): string | null {
  return isTerminalTriggerStatus(status) ? null : targetApiBaseUrl;
}
