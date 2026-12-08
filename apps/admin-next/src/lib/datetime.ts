/**
 * 固定格式的本地时间展示。
 *
 * 不使用 toLocaleString()：它跟随系统 locale，后台各页会出现
 * `12/9/2026, 1:27:21 AM` 与 `2026-12-09 01:27` 混排。空值统一为 `—`，
 * 非法时间回退原文，不丢信息。
 */

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function format(
  value: string | null | undefined,
  withSeconds: boolean,
): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const clock = withSeconds
    ? `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(
        date.getSeconds(),
      )}`
    : `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
    date.getDate(),
  )} ${clock}`;
}

/** YYYY-MM-DD HH:mm */
export function formatDateTime(value: string | null | undefined): string {
  return format(value, false);
}

/** YYYY-MM-DD HH:mm:ss */
export function formatDateTimeWithSeconds(
  value: string | null | undefined,
): string {
  return format(value, true);
}

/** HH:mm:ss */
export function formatClock(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(
    date.getSeconds(),
  )}`;
}
