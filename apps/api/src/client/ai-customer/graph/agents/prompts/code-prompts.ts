import { AgentPromptConfig } from '@api/client/ai-customer/graph/agents/prompt-builder';
import { couponPromptConfig } from './coupon-prompt';
import { kycPromptConfig } from './kyc-prompt';
import { luckyPromptConfig } from './lucky-prompt';
import { orderPromptConfig } from './order-prompt';
import { productPromptConfig } from './product-prompt';
import { userPromptConfig } from './user-prompt';
import { walletPromptConfig } from './wallet-prompt';

/**
 * 代码里维护的全部 Agent prompt —— 运行时真正的兜底来源。
 *
 * prompt-resolver 找不到 DB active override 时直接返回这里的 TS 默认配置，
 * 所以「生效提示词」不只包含 DB active 行。后台同步、模板预填、
 * 发布版本清单都从这里取同一份登记表，避免三份列表各自漂移。
 */
export const CODE_PROMPTS: Record<string, Omit<AgentPromptConfig, 'userId'>> = {
  coupon: couponPromptConfig,
  kyc: kycPromptConfig,
  'lucky-draw': luckyPromptConfig,
  order: orderPromptConfig,
  product: productPromptConfig,
  user: userPromptConfig,
  wallet: walletPromptConfig,
};

/** 代码默认 prompt 的稳定域名列表（排序后用于摘要）。 */
export const CODE_PROMPT_DOMAINS: readonly string[] =
  Object.keys(CODE_PROMPTS).sort();
