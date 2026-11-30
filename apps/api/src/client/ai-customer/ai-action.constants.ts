/** 确认卡片凭证有效期（秒）：用户点「确认」前的窗口。 */
export const CONFIRM_TOKEN_TTL_SEC = 60;

/**
 * 非 OTP 动作确认后的执行租约（秒）。
 *
 * 正常执行是毫秒级的；这个窗口只用于兜底进程崩溃留下的孤儿行，
 * 同时让 CONFIRMED 的 expiresAt 始终是「此后再也不会变更状态」的截止线。
 */
export const EXECUTION_LEASE_SEC = 60;
