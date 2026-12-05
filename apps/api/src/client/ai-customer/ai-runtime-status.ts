/**
 * AI 运行时状态 — 进程内可读的降级标记
 *
 * ── 为什么需要它？ ──
 * checkpointer 初始化失败/显式内存模式会降级运行。指标能被 Prometheus 聚合，
 * 但健康检查需要「这个进程现在是什么状态」的直接答案，不能只靠指标推断。
 *
 * 多实例：每个进程各写各的，健康检查反映本实例真实状态；跨实例视图由
 * 指标聚合或逐实例健康检查获得。
 */

export type CheckpointerRuntimeMode =
  | 'unknown'
  | 'postgres'
  | 'memory'
  | 'memory-degraded';

export interface CheckpointerRuntimeStatus {
  mode: CheckpointerRuntimeMode;
  degraded: boolean;
  /** 降级原因（missing_database_url / init_failed / explicit_memory） */
  reason?: string;
  updatedAt?: string;
}

let current: CheckpointerRuntimeStatus = {
  mode: 'unknown',
  degraded: false,
};

export function setCheckpointerRuntimeStatus(
  status: Omit<CheckpointerRuntimeStatus, 'updatedAt'>,
): void {
  current = { ...status, updatedAt: new Date().toISOString() };
}

export function getCheckpointerRuntimeStatus(): CheckpointerRuntimeStatus {
  return { ...current };
}

/** 仅供测试：恢复到初始未知状态。 */
export function resetAiRuntimeStatusForTest(): void {
  current = { mode: 'unknown', degraded: false };
}
