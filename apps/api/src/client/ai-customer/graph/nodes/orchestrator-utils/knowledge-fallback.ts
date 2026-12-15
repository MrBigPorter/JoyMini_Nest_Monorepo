/**
 * 知识兜底判定：当所有 Agent 都返回“不在我范围/无法处理”这类拒绝，
 * 或 Agent 直接报错时，改用知识库回答。
 *
 * 只处理“没有可用事实”的场景；动作请求且已有工具事实时由编排层
 * 决定追加 KB 而不是替换（见 answer-grounding 的采用规则）。
 */
/**
 * 信息类问题判定。
 *
 * 注意：它 **不再** 决定是否预取知识库 —— 预取只看意图
 * （`shouldConsultKnowledge`）。保留正则只服务两个出口：
 * 1. 意图分数低于执行门槛、回落闲聊前先查一次库；
 * 2. 判断 Agent 输出是否为拒答话术。
 * 不要再把它接回主预取判据，否则「什么算信息题」会出现第二份答案。
 *
 * 为什么英文标记不写成裸 `what|how`：`how` 会命中 `show`，
 * `what` 会把所有英文问句都吞进来；这里只保留带功能词的组合。
 */
export const INFORMATIONAL = new RegExp(
  [
    // 中文
    '怎么|如何|流程|步骤|规则|政策|多久|多长时间|几天|几点|什么时候',
    '哪些|什么材料|需要什么|要准备',
    '能不能|可不可以|可以吗|是否|怎样|在哪里|哪里看',
    // 英文（必须带功能词，避免 show / what 这类误命中）
    '\\bhow (do|can|to|long|much|many|should)\\b',
    '\\bwhat (is|are|should|happens|documents?|materials?)\\b',
    '\\bwhere (can|do|is|are)\\b',
    '\\bwhich\\b',
    '\\bwhen (will|can|does|is)\\b',
    '\\bdo i need\\b',
    '\\bis there\\b',
    '\\bare there\\b',
    '\\b(policy|policies|rules?|requirements?|fees?|charges?)\\b',
  ].join('|'),
  'i',
);

/** 用户这句话是不是在问「流程/规则/政策/材料」这类信息题。 */
export function isInformationalQuestion(
  userInput: string,
  semanticSignals?: { informational?: boolean } | null,
): boolean {
  return (
    INFORMATIONAL.test(userInput) ||
    semanticSignals?.informational === true
  );
}

/**
 * 哪些意图在回答信息类问题前必须先咨询知识库。
 *
 * 不含 `general`：寒暄和助手自述没有知识库可查，强制检索只会增加延迟。
 */
export const KNOWLEDGE_CONSULT_INTENTS: ReadonlySet<string> = new Set([
  'order',
  'wallet',
  'coupon',
  'user',
  'product',
  'lucky-draw',
  'kyc',
  'rag',
]);

/**
 * 该意图的回答是否需要知识库依据。
 *
 * 判据只看意图，与问句形态无关：词表漏掉的说法会让知识库整轮缺席，
 * 而意图集合是稳定的业务边界。`pendingConfirm` 与 `general` 由调用方
 * 另行排除。
 */
export function shouldConsultKnowledge(intent: string | undefined): boolean {
  return !!intent && KNOWLEDGE_CONSULT_INTENTS.has(intent);
}

export const SCOPE_REFUSAL =
  /(不在我的服务范围|不在我负责|不在我的?职责|无法为您处理|无法处理|我这边只能|请使用对应的?功能|请使用.{0,8}查询功能|只能.{0,8}(搜索|浏览|查询)|没有直接的信息|没有相关的?信息|不方便.{0,6}(准确|指引)|怕说错|怕误导|建议.{0,10}(联系人工客服|帮助中心|页脚)|页面底部找到|没有(直接)?(查看|调取|解释)|没有权限.{0,8}(查看|解释|查询))/;

/**
 * 所有 Agent 输出都是拒绝/无信息话术，或 Agent 直接报错 → 没有可用事实，
 * 应由知识库兜底。与问句是否为信息题无关：动作请求被拒绝时，知识库里的
 * 流程/规则同样应该答出去。
 */
export function shouldUseKnowledgeFallback(
  outputs: Array<{ content: string; success?: boolean; error?: string }>,
): boolean {
  if (outputs.length === 0) return false;
  return outputs.every(
    (output) =>
      output.success === false ||
      !!output.error ||
      SCOPE_REFUSAL.test(output.content),
  );
}
