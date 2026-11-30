/** 确认卡片凭证有效期（秒）：用户点「确认」前的窗口。 */
export const CONFIRM_TOKEN_TTL_SEC = 60;

/**
 * 非 OTP 动作确认后的执行租约（秒）。
 *
 * 正常执行是毫秒级的；这个窗口既要兜底进程崩溃留下的孤儿行，又必须比
 * 最慢的外部调用（支付/优惠券/地址服务）长，否则 cron 会在执行中途把行
 * 扫成 EXPIRED，随后 markExecuted 因来源不符静默失败，审计变成假终态。
 * 取 10 分钟：远大于正常执行，孤儿行也仍能在可接受时间内收口。
 */
export const EXECUTION_LEASE_SEC = 600;
