/**
 * 审计常量向后兼容入口。
 *
 * module/action 的唯一来源是 `@lucky/shared`；这里只做 re-export，
 * 避免既有调用方大范围改 import。新增代码请直接从 `@lucky/shared` 引入。
 */
export { AUDIT_MODULE, AUDIT_ACTION } from '@lucky/shared';

export const AUDIT_WRITE_FAILURES_TOTAL = 'ai_audit_write_failures_total';
export const AUDIT_BASELINE_TOTAL = 'ai_audit_baseline_total';
