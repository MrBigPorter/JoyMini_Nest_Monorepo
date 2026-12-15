import { AgentState } from '../../state';
import type { TurnSemanticSignals } from '../../utils/semantic-turn-gate';

/** 明确要求转人工的关键词 */
const EXPLICIT_TRANSFER_KEYWORDS = [
  '转人工',
  '人工客服',
  '找客服',
  '我要人工',
  '联系客服',
  'human support',
  'talk to human',
  'real person',
  'speak to agent',
];

/**
 * 咨询客服渠道（而不是要求转人工）的表达。
 *
 * 「怎么联系人工客服」「客服电话是多少」和「我要转人工」都会出现「人工客服」，
 * 但前者要的是渠道信息，后者要的是人工接管。以前一律按子串命中转人工，
 * 结果咨询类问题在检索之前就被短路，只剩离线留言。
 *
 * 判定先于 EXPLICIT_TRANSFER_KEYWORDS：只要出现「渠道名词 + 疑问/查询特征」，
 * 就归咨询式，交给知识检索；「我要人工客服的电话」也按咨询式处理。
 */
const SUPPORT_CHANNEL_QUERY: RegExp[] = [
  /客服.{0,2}(电话|热线|号码|联系方式|微信|邮箱|入口|中心)/i,
  /(电话|热线|号码|联系方式).{0,4}客服/i,
  /(怎么|如何|哪里|哪儿|在哪)[^，。!?？]{0,8}(联系|找到?|找)[^，。!?？]{0,4}客服/i,
  /客服.{0,4}(在哪|在哪里|怎么联系|怎么找|如何联系)/i,
  /(联系|找)[^，。!?？]{0,4}客服[^，。!?？]{0,6}(怎么|如何|流程|步骤|电话|方式|渠道|号码)/i,
  /(how|where)\s+(can|do|to|i)[^.!?]{0,20}(contact|reach|find)[^.!?]{0,12}(support|human)/i,
  /(contact|reach)[^.!?]{0,12}support[^.!?]{0,12}(phone|number|email|contact)/i,
];
/**
 * 负面情绪关键词 —— 分级，不用单一列表
 *
 * ⚠️ 这里全部用 `includes()` 做子串匹配，所以词的"误伤面"决定它该进哪一档：
 *   '烦'   → "麻烦帮我查下订单" 命中 → 客气话被判成投诉
 *   '没用' → "这个券我没用过"   命中 → 正常提问被判成抱怨
 *
 * 分两档的原因：
 *   强词：出现即说明用户在表达不满，单次命中就转（"投诉"不可能出现在正常咨询里）
 *   弱词：可能是客套或轻微不满，累计命中 ≥ 2 个才转（"太慢" + "差劲" 才算真的火了）
 * 这样单个弱词会交给 AI 先安抚一次，而不是一上来就把人推给人工。
 */

/** 强负面词：单次命中即转 */
const STRONG_NEGATIVE_KEYWORDS = [
  '投诉',
  '垃圾',
  '气死',
  '差劲',
  '骗子',
  '欺骗',
  'frustrated',
  'angry',
  'useless',
  'terrible',
  'complaint',
  'scam',
];

/** 弱负面词：命中 ≥ 2 个才转（单独出现可能只是客套或轻微抱怨） */
const WEAK_NEGATIVE_KEYWORDS = [
  '烦躁',
  '好烦',
  '很烦',
  '烦死',
  '烦人',
  '没有用',
  '没用处',
  '不管用',
  '太慢',
  'waste',
];

export interface TransferDecision {
  shouldTransfer: boolean;
  reason:
    | 'explicit_request'
    | 'negative_sentiment'
    | 'repeated_attempts'
    | 'support_consultation'
    | 'none';
  /**
   * 咨询式输入同时带有负面情绪信号。
   *
   * 咨询式本身不转人工；但情绪已经很重时，答案检索不到不能只给渠道指引，
   * 仍需按负面情绪转人工。只在咨询式结果里出现。
   */
  negativeSentiment?: boolean;
}

/**
 * 商品词里的"垃圾"不是骂人。
 *
 * 强词表里的 '垃圾' 也是 `includes()` 匹配，而"这个垃圾袋还有货吗"会命中
 * → 一个正常商品咨询被直接判成投诉并转人工。
 * 中文没有空格、没法用词边界，所以先把常见的商品复合词整词剥掉再匹配。
 * 只剥"垃圾袋/垃圾桶"这类复合词、不剥单字，所以"垃圾，三天就坏了"
 * 仍然会被判成负面情绪。
 */
const JUNK_PRODUCT_COMPOUNDS = [
  '垃圾袋',
  '垃圾桶',
  '垃圾箱',
  '垃圾车',
  '垃圾场',
  '垃圾分类',
  '垃圾处理器',
];

function stripProductCompounds(input: string): string {
  let text = input;
  for (const word of JUNK_PRODUCT_COMPOUNDS) {
    text = text.split(word).join('');
  }
  return text;
}

/**
 * 话题式提法：问「怎么举报/识别/防骗」，或把「骗子」指向卖家。
 *
 * `scam` / `骗子` 既是情绪词也是话题词。裸关键词匹配会把
 * 「paano i-report ang scam seller?」判成负面情绪直接转人工（rz31），
 * 用户只是要举报流程。这里用「举报/识别 + 骗子」或「卖家 + 骗子」的
 * 共现把话题词和情绪词分开；第一人称指责（你们这是骗子吧、I got scammed）
 * 不带这些结构，仍然按情绪处理。
 */
const SCAM_TOPIC_QUERY: RegExp[] = [
  /(卖家|商家|店铺)[^。！？]{0,10}(骗子|诈骗|欺诈)/i,
  /(骗子|诈骗|欺诈)[^。！？]{0,10}(卖家|商家|店铺)/i,
  /(举报|投诉|报案)[^。！？]{0,6}(骗子|诈骗|欺诈)/i,
  /(识别|分辨|防范|预防)[^。！？]{0,8}(骗子|诈骗|欺诈)/i,
  /\b(report|reporting|avoid|identify|spot|recognize)\b[^.!?]{0,30}\b(scam|scammer|fraud)\b/i,
  /\b(scam|scammer|fraud)\s+(seller|listing|account)s?\b/i,
];

/** 话题式问句里按话题词剥掉，不再参与情绪判定。 */
const SCAM_TOPIC_TERMS = [
  '骗子',
  '欺骗',
  '诈骗',
  '欺诈',
  'scam',
  'scammer',
  'fraud',
  '投诉',
  'complain',
  'complaint',
];

function stripScamTopicTerms(input: string): string {
  if (!SCAM_TOPIC_QUERY.some((pattern) => pattern.test(input))) return input;
  let text = input;
  for (const term of SCAM_TOPIC_TERMS) {
    text = text.split(term).join(' ');
  }
  return text;
}

export function detectTransferRequest(
  input: string,
  state: typeof AgentState.State,
): TransferDecision {
  // 先剥掉"垃圾袋/垃圾桶"这类商品复合词，避免把它们当成骂人（见上方注释）；
  // 再剥掉话题式问句里的"骗子/scam"（举报流程 vs 指责平台，见 SCAM_TOPIC_QUERY）
  const lowerInput = stripScamTopicTerms(
    stripProductCompounds(input.toLowerCase()),
  );

  // 负面情绪信号先算好：咨询式也要带走它，供检索未命中时兜底
  const strongNegativeHit = STRONG_NEGATIVE_KEYWORDS.some((keyword) =>
    lowerInput.includes(keyword),
  );
  // 单个弱词可能只是客套（"想确认下快递是不是太慢"），累计 ≥ 2 个才算真的不满
  const weakHits = WEAK_NEGATIVE_KEYWORDS.filter((keyword) =>
    lowerInput.includes(keyword),
  ).length;
  const negativeSentiment = strongNegativeHit || weakHits >= 2;

  // 1. 咨询客服渠道 → 不转人工，交给编排层先检索
  //    必须先于显式关键词判断，否则「怎么联系人工客服」会被当成转人工请求
  if (SUPPORT_CHANNEL_QUERY.some((pattern) => pattern.test(lowerInput))) {
    return {
      shouldTransfer: false,
      reason: 'support_consultation',
      negativeSentiment,
    };
  }

  // 2. 明确关键词 → 强制转
  if (
    EXPLICIT_TRANSFER_KEYWORDS.some((keyword) => lowerInput.includes(keyword))
  ) {
    return { shouldTransfer: true, reason: 'explicit_request' };
  }

  // 3. 强负面词单次即转；弱负面词累计 ≥ 2 个才转
  if (negativeSentiment) {
    return { shouldTransfer: true, reason: 'negative_sentiment' };
  }

  // 4. 循环检测 → 同一意图连续 3 次
  const repeated = state.intent === state.previousIntent;
  const repeatCount = repeated ? (state.repeatCount ?? 0) + 1 : 0;
  if (repeatCount >= 3) {
    return { shouldTransfer: true, reason: 'repeated_attempts' };
  }

  // 5. 默认不转
  return { shouldTransfer: false, reason: 'none' };
}

/**
 * 语义兜底：正则命中时保留快路结果；正则判 `none` 时才采用模型信号。
 *
 * 语义信号不可用/解析失败时为 null，原样返回正则结果；不改变已有转人工原因。
 * 优先级与正则路径一致：咨询客服渠道 > 明确转人工 > 负面情绪。
 */
export function applySemanticTransferSignals(
  base: TransferDecision,
  semantic: Pick<
    TurnSemanticSignals,
    'wantsHumanAgent' | 'asksSupportChannel' | 'negativeSentiment'
  > | null | undefined,
): TransferDecision {
  if (!semantic) return base;

  if (base.shouldTransfer) {
    return base;
  }
  if (base.reason === 'support_consultation') {
    if (base.negativeSentiment || !semantic.negativeSentiment) return base;
    return { ...base, negativeSentiment: true };
  }

  if (semantic.asksSupportChannel) {
    return {
      shouldTransfer: false,
      reason: 'support_consultation',
      negativeSentiment: semantic.negativeSentiment,
    };
  }

  if (semantic.wantsHumanAgent) {
    return { shouldTransfer: true, reason: 'explicit_request' };
  }

  if (semantic.negativeSentiment) {
    return { shouldTransfer: true, reason: 'negative_sentiment' };
  }

  return base;
}
