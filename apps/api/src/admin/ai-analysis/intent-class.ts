/**
 * 零命中的意图分类（唯一落点）。
 *
 * `AiTrace.intent` 存的是意图路由标签，不是 `flow-types.ts` 的 FlowType：
 * - `rag`：直接知识问答，必然走检索 → knowledge；
 * - `order` / `wallet` / ...：有工具或流程承接，只有资讯型问题才走知识预取 → tool；
 * - `general`：纯 LLM，从不检索 → unknown（不能因为固定 rag span 的
 *   `sourceCount=0` 被误报成知识缺口）；
 * - 历史 `supervised`、大写的 FlowType 或任何未登记值 → unknown。
 *
 * 白名单策略：未来新增意图默认 unknown，宁可少算知识缺口，不误报。
 */
export type IntentClass = 'knowledge' | 'tool' | 'unknown';

export const KNOWLEDGE_INTENTS = ['rag'] as const;

/** 含历史别名 `lucky`（旧采样/文档使用），现行标签是 `lucky-draw`。 */
export const TOOL_INTENTS = [
  'order',
  'wallet',
  'coupon',
  'user',
  'product',
  'kyc',
  'lucky-draw',
  'lucky',
] as const;

const KNOWLEDGE_SET = new Set<string>(KNOWLEDGE_INTENTS);
const TOOL_SET = new Set<string>(TOOL_INTENTS);

export function classifyIntent(
  intent: string | null | undefined,
): IntentClass {
  const normalized =
    typeof intent === 'string' ? intent.trim().toLowerCase() : '';
  if (!normalized) return 'unknown';
  if (KNOWLEDGE_SET.has(normalized)) return 'knowledge';
  if (TOOL_SET.has(normalized)) return 'tool';
  return 'unknown';
}

/**
 * 本次 turn 是否真的尝试过检索。
 *
 * 只把显式 `attempted === false` 当作未尝试：历史行与 QA seed 没有
 * `metadata.retrieval`，按「已尝试」兼容，避免把历史零命中全部丢掉。
 */
export function isRetrievalAttempted(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object') return true;
  const retrieval = (metadata as Record<string, unknown>).retrieval;
  if (!retrieval || typeof retrieval !== 'object') return true;
  return (retrieval as Record<string, unknown>).attempted !== false;
}
