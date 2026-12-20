/**
 * 回复语言策略：跟随用户最后一条消息。
 *
 * 只做中/英/混合/未知四类；不引入外部语言检测库，避免额外依赖和延迟。
 */
export type DetectedLanguage = 'zh' | 'en' | 'mixed' | 'unknown';

const CJK = /[一-鿿]/g;
const LATIN = /[a-zA-Z]/g;
const LATIN_WORD = /[a-zA-Z]+/g;

export function detectLanguage(text: string): DetectedLanguage {
  const compact = text.replace(/\s+/g, '');
  if (compact.length === 0) return 'unknown';
  const cjk = (compact.match(CJK) ?? []).length;
  const latin = (compact.match(LATIN) ?? []).length;
  const cjkRatio = cjk / compact.length;
  const latinRatio = latin / compact.length;
  if (cjkRatio >= 0.5 && latinRatio < 0.2) return 'zh';
  if (latinRatio >= 0.7 && cjkRatio < 0.1) return 'en';
  if (cjkRatio > 0.1 && latinRatio > 0.1) return 'mixed';
  return 'unknown';
}

/**
 * mixed 输入按「中文字数 vs 英文词数」确定性取主导语言：
 * 中文单字信息密度高，一个英文产品名（如 GCash）不应把中文问句判成英文。
 * 并列时沿用默认中文。
 */
function resolveMixedLanguage(text: string): 'zh' | 'en' {
  const cjk = (text.match(CJK) ?? []).length;
  const latinWords = (text.match(LATIN_WORD) ?? []).length;
  return cjk >= latinWords ? 'zh' : 'en';
}

/**
 * 给 Agent 的固定语言指令。放在 system prompt 最后，优先级高于
 * 各业务 Agent 自己的英文示例，也高于英文知识文档的默认语言。
 */
export function replyLanguageInstruction(text: string): string {
  const language = detectLanguage(text);
  if (
    language === 'zh' ||
    (language === 'mixed' && resolveMixedLanguage(text) === 'zh')
  ) {
    return [
      '## Reply Language',
      'Reply in Simplified Chinese.',
      '- Write the entire answer in Simplified Chinese, even if the policy documents, tool results, or earlier turns are in English.',
      '- Do not answer in English. Proper nouns, product names, and codes may stay in their original form.',
    ].join('\n');
  }
  if (language === 'en' || language === 'mixed') {
    return [
      '## Reply Language',
      'Reply in English.',
      '- Write the entire answer in English, even if the policy documents, tool results, or earlier turns are in Chinese.',
      '- Do not answer in Chinese. Proper nouns, product names, and codes may stay in their original form.',
    ].join('\n');
  }
  return "## Reply Language\nReply in the same language as the user's latest message. If there is no clear language signal, reply in English.";
}
