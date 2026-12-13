import type { ChatConversation } from '@/type/types';
import { formatCountdown } from './handoff-display';

export interface WaitDisplay {
  /** 已等待秒数（非负整数）。 */
  seconds: number;
  /** `m:ss` 展示文本。 */
  text: string;
  /**
   * true = 已达到 SLA 阈值；false = 未达到；
   * null = 阈值未知（配置未加载/非法），此时只显示等待时长，不冒充「未超时」。
   */
  breached: boolean | null;
}

/**
 * 等待人工接入的时长展示。
 *
 * 优先用 `waitingSince`（epoch ms）按当前时间实时计算，避免列表 30s 轮询
 * 之间显示停止不动；老接口没有该字段时回落到 `waitingSeconds` 快照。
 * 超时判定与后端 `evaluateSupportQueue` 一致：`等待 >= 阈值` 即算超 SLA。
 */
export function describeWait(
  wait: Pick<ChatConversation, 'waitingSince' | 'waitingSeconds'>,
  thresholdMinutes: number | null | undefined,
  now = Date.now(),
): WaitDisplay | null {
  let seconds: number | null = null;
  if (
    typeof wait.waitingSince === 'number' &&
    Number.isFinite(wait.waitingSince)
  ) {
    seconds = Math.max(0, Math.floor((now - wait.waitingSince) / 1000));
  } else if (
    typeof wait.waitingSeconds === 'number' &&
    Number.isFinite(wait.waitingSeconds)
  ) {
    seconds = Math.max(0, Math.floor(wait.waitingSeconds));
  }
  if (seconds === null) return null;

  const thresholdSeconds =
    typeof thresholdMinutes === 'number' &&
    Number.isFinite(thresholdMinutes) &&
    thresholdMinutes > 0
      ? thresholdMinutes * 60
      : null;

  return {
    seconds,
    text: formatCountdown(seconds) ?? '0:00',
    breached: thresholdSeconds === null ? null : seconds >= thresholdSeconds,
  };
}
