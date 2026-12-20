/**
 * 查询语言判定与归一化。
 *
 * 检索（归一化召回）与查询改写（触发判定）共用同一套规则，
 * 避免两处各维护一份 Tagalog 词表而漂移。
 */

/** 非全局 CJK 正则：`.test()` 不会因 lastIndex 产生状态。 */
export const HAS_CJK_RE = /[㐀-䶿一-鿿豈-﫿]/;

/**
 * 区分性 Tagalog 词：只有出现这些词才把查询当作非英文。
 * `at / sa / na / ay / ko / mo` 刻意不在这里——英文句子里的 `at` 很常见，
 * 放进触发器会让纯英文查询被误改写。它们只作为归一化停用词。
 */
export const TAGALOG_TRIGGER_WORDS = new Set([
  'ang',
  'ng',
  'mga',
  'ano',
  'sino',
  'paano',
  'saan',
  'kailan',
  'bakit',
  'magkano',
  'patakaran',
  'parusa',
  'apela',
  'pagpapadala',
  'kailangan',
  'mayroon',
]);

/** 归一化时移除的功能词：Tagalog 助词 + 英文疑问/虚词。实词与编号不在此列。 */
const NORMALIZE_STOPWORDS = new Set([
  ...TAGALOG_TRIGGER_WORDS,
  'sa',
  'na',
  'at',
  'ay',
  'si',
  'ni',
  'ko',
  'mo',
  'niya',
  'nito',
  'ito',
  'para',
  'po',
  'ba',
  'naman',
  'din',
  'rin',
  'lang',
  'yung',
  'iyong',
  'ako',
  'kami',
  'tayo',
  'kayo',
  'sila',
  'nila',
  'kanya',
  'akin',
  'iyo',
  'namin',
  'natin',
  'ninyo',
  'niyo',
  'may',
  'walang',
  'hindi',
  'oo',
  'kung',
  'kapag',
  'dahil',
  'pero',
  'upang',
  'mula',
  'hanggang',
  'tungkol',
  'pwede',
  'maaari',
  'meron',
  'nasa',
  'daw',
  'raw',
  'nga',
  'pa',
  'muna',
  'talaga',
  'the',
  'a',
  'an',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'am',
  'has',
  'have',
  'had',
  'do',
  'does',
  'did',
  'doing',
  'what',
  'how',
  'where',
  'when',
  'why',
  'which',
  'who',
  'this',
  'that',
  'these',
  'those',
  'it',
  'its',
  'of',
  'to',
  'for',
  'in',
  'on',
  'by',
  'from',
  'as',
  'into',
  'and',
  'or',
  'but',
  'if',
  'then',
  'than',
  'so',
  'not',
  'there',
  'here',
  'my',
  'your',
  'our',
  'their',
  'his',
  'her',
  'i',
  'me',
  'you',
  'we',
  'they',
  'he',
  'she',
  'him',
  'them',
  'us',
  'can',
  'could',
  'should',
  'would',
  'will',
  'shall',
  'may',
  'might',
  'must',
  'please',
  'about',
  'with',
]);

/**
 * 纯英文问句里残留的疑问/程度填充词。它们不在 NORMALIZE_STOPWORDS 里，
 * 但会阻止 Meilisearch 命中（matchingStrategy=last 时剩余词全部参与匹配）：
 * `How much is shipping?` 归一化后若残留 `much` → `much shipping` 0 命中；
 * `How long does delivery take?` 残留 `long delivery take` → 命中 product-faq。
 * 只用于 normalizeEnglishQuery，不改非英文归一化契约。
 */
const ENGLISH_QUESTION_FILLERS = new Set([
  'much',
  'many',
  'long',
  'take',
  'takes',
  'usually',
  'typically',
  'normally',
  'often',
  'soon',
  'fast',
  'quick',
  'quickly',
]);

/** 查询是否含非英文标记（CJK 或区分性 Tagalog 词）。 */
export function isNonEnglishQuery(text: string): boolean {
  if (!text) return false;
  if (HAS_CJK_RE.test(text)) return true;
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .some((token) => TAGALOG_TRIGGER_WORDS.has(token));
}

/**
 * 生成归一化查询：只对非英文查询生效，去掉功能词、保留实词与编号。
 * 归一化后与原文相同或为空时返回 null，调用方只搜原串。
 */
export function normalizeNonEnglishQuery(text: string): string | null {
  const input = text?.trim() ?? '';
  if (!input || !isNonEnglishQuery(input)) return null;

  const kept: string[] = [];
  for (const raw of input.split(/\s+/)) {
    const token = raw
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
      .toLowerCase();
    if (!token) continue;
    // 含 CJK 的片段整体保留；纯拉丁片按停用词过滤。数字/编号不在停用词表里，
    // 因此订单号、SKU、金额与产品名会原样保留。
    if (HAS_CJK_RE.test(token) || !NORMALIZE_STOPWORDS.has(token)) {
      kept.push(token);
    }
  }

  if (kept.length === 0) return null;
  const normalized = kept.join(' ');
  return normalized === input.toLowerCase().replace(/\s+/g, ' ')
    ? null
    : normalized;
}

/**
 * 生成纯英文查询的归一化串：去掉疑问/虚词，保留实词与编号。
 *
 * 与 normalizeNonEnglishQuery 分开是为了不改写它的既有契约（纯英文返回 null）。
 * 检索层用它解决自然语言英文改写问句被 Meilisearch 停用词稀释的问题：
 * `When will this order be shipped?` → `order shipped`。
 * 没有停用词被移除时返回 null，带编号/原样的查询保持原串搜索。
 */
export function normalizeEnglishQuery(text: string): string | null {
  const input = text?.trim() ?? '';
  if (!input || isNonEnglishQuery(input)) return null;

  const kept: string[] = [];
  let removedStopword = false;
  for (const raw of input.split(/\s+/)) {
    const token = raw
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
      .toLowerCase();
    if (!token) continue;
    if (NORMALIZE_STOPWORDS.has(token) || ENGLISH_QUESTION_FILLERS.has(token)) {
      removedStopword = true;
      continue;
    }
    kept.push(token);
  }

  if (!removedStopword || kept.length === 0) return null;
  return kept.join(' ');
}
