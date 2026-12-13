/**
 * 长期记忆键的纯工具函数。
 *
 * 独立成文件，避免 schema/运行时模块与 `ai-memory.service.ts` 互相引用
 * 形成循环依赖；service 侧保留 re-export，旧调用方无需改动。
 */

/**
 * 抽取时禁止的业务事实 key。
 *
 * 订单、余额、支付等必须实时查询；`kyc_verified` 是稳定事实，允许保留。
 */
export function isBusinessFactKey(key: string): boolean {
  const normalized = key.toLowerCase();
  if (normalized === 'kyc_verified') return false;
  return /^(?:order|orders|balance|amount|payment|pay_|transaction|refund|kyc)/.test(
    normalized,
  );
}
