import {
  ConversationContextState,
  emptyContextState,
} from '@api/client/ai-customer/graph/state';
import { SessionAttributeDef } from '@api/common/ai/session-attribute-schema';
import { getEffectiveSessionAttributeSchema } from '@api/common/ai/session-attribute-runtime';
import { isSensitiveMemoryValue } from '@api/common/ai/sensitive-value';
import {
  MAX_SLOT_VALUE_CHARS,
  isToolFactSlotKey,
  sanitizeSlotText,
} from './slot-schema';

const MAX_CORRECTIONS = 5;
const MAX_ENTITY_CHARS = 20;

/** 实体纠正与事实纠正的区分提示：出现这些词时 atoB 是数值事实，不是实体。 */
const FACT_CORRECTION_HINT = /(?:预算|金额|价钱|价格|花费|数量|额度|余额)/;
const NUMBER_LIKE =
  /^\s*(?:\d{1,7}(?:\.\d+)?|[零〇一二两三四五六七八九十百千万亿]+)\s*元?\s*$/;

/** 子句里出现这些词说明候选值是问句成分，不能当事实值。 */
const QUESTION_OR_NEGATION =
  /^(?:什么|多少|几个|几位|几元|哪个|哪款|哪件|哪里|怎么|怎样|如何|谁|何时|为什么|不是|没有|不|没|别)/;

/** 含这些词说明是问句语义，数值抽取要谨慎。 */
const QUESTION_WORDS = /(?:多少|几个|几位|几元|哪|怎么|怎样|如何|谁|吗|呢|？|\?)/;

/** 「吗/呢/么」在句尾才是疑问语气，避免误伤「号码」这类词。 */
const QUESTION_TAIL = /(?:吗|呢|么)\s*$/;

const THIRD_PARTY = /(?:朋友|同事|家人|别人)/;

/** 本轮抽取出的候选：键 → 原始值（尚未经 schema 校验）。 */
export type AttributeCandidateMap = Record<string, string>;

/** 不含槽位值的诊断信息，供指标与结构化日志使用。 */
export interface SlotDiagnostics {
  /** 本轮成功写入的键名 */
  extractedKeys: string[];
  /** 因不在 schema、类型不符或值非法被丢弃的键名 */
  droppedKeys: string[];
  /** 命中工具事实键、保留工具值而未覆盖的键名 */
  conflictKeys: string[];
  /** 本轮显式取消的键名 */
  cancelledKeys: string[];
}

export interface ContextStateUpdate {
  state: ConversationContextState;
  clarification?: string;
  slotDiagnostics?: SlotDiagnostics;
}

interface Sentence {
  text: string;
  question: boolean;
}

/**
 * 只对「代码内注册了规则」的属性做确定性抽取。
 *
 * 管理端可以在 DB 里新增属性，但新增属性只有模型抽取，没有正则兜底——
 * 不允许 DB 注入正则，避免 ReDoS。schema 里没有的键即使规则命中也不输出。
 */
const DETERMINISTIC_EXTRACTORS: Record<
  string,
  (sentence: string, clauses: string[]) => string
> = {
  recipient: (_sentence, clauses) => extractRecipient(clauses),
  budget: (sentence) => {
    if (THIRD_PARTY.test(sentence) || QUESTION_WORDS.test(sentence)) return '';
    if (!/预算/.test(sentence)) return '';
    return numberTokenUnlessNegated(sentence);
  },
  withdrawAmount: (sentence) => {
    if (QUESTION_WORDS.test(sentence)) return '';
    if (
      !/(?:提现|提款|提钱|提\s*\d|提\s*[零〇一二两三四五六七八九十百千万])/.test(
        sentence,
      )
    ) {
      return '';
    }
    return numberTokenUnlessNegated(sentence);
  },
  withdrawChannel: (sentence) => {
    const matched =
      /(?:提到|提现到|打到|转到)\s*(微信|支付宝余额|支付宝|银行卡|银联)/.exec(
        sentence,
      );
    return matched ? cleanSlotValue(matched[1]) : '';
  },
  deadline: (sentence) => {
    const matched =
      /(下(?:周|星期)[一二三四五六日天]?|本周[一二三四五六日天]?|月底|这个月内|生日前|明天|后天)/.exec(
        sentence,
      );
    return matched ? cleanSlotValue(matched[1]) : '';
  },
  refundReason: (sentence) => {
    if (QUESTION_WORDS.test(sentence)) return '';
    if (/(?:破损|破了|破的|坏了|损坏|裂了)/.test(sentence)) return '破损';
    if (
      /(?:尺码|大小)[^。！？!?\n]{0,6}(?:不对|不合|不合适|偏大|偏小)/.test(
        sentence,
      )
    ) {
      return '尺码不符';
    }
    if (/(?:少发|漏发|缺件)/.test(sentence)) return '少发漏发';
    return '';
  },
  expectedResolution: (sentence) => {
    if (/(?:换货|换一个|换新)/.test(sentence)) return '换货';
    if (/补发/.test(sentence)) return '补发';
    if (/退款|退钱/.test(sentence) && !/不(?:想|要|用)?退款|不用退款/.test(sentence)) {
      return '退款';
    }
    return '';
  },
};

/** 显式取消只对代码内注册的关键词生效；模型抽取的取消另行合并。 */
const CANCELLATION_TRIGGERS: Record<string, RegExp> = {
  budget: /预算/,
  recipient: /收礼人/,
  withdrawAmount: /提现/,
  withdrawChannel: /提现渠道/,
  refundReason: /退款|售后/,
  expectedResolution: /处理方式/,
  deadline: /时间要求/,
};

/**
 * 从用户陈述中确定性抽取会话属性候选。
 *
 * 只输出当前生效 schema 中存在、且代码内注册了规则的键；
 * 问句与纯否定不写；「不是 A，是 B」取 B；金额归一化为数字。
 */
export function extractUserSlots(
  text: string,
  schema: readonly SessionAttributeDef[] = getEffectiveSessionAttributeSchema(),
): AttributeCandidateMap {
  const slots: AttributeCandidateMap = {};
  if (schema.length === 0) return slots;

  const enabledKeys = new Set(schema.map((def) => def.key));
  for (const sentence of sentencesOf(text)) {
    if (sentence.question) continue;
    const clauses = sentence.text
      .split(/[，,]/)
      .map((clause) => clause.trim())
      .filter(Boolean);

    for (const [key, extract] of Object.entries(DETERMINISTIC_EXTRACTORS)) {
      if (!enabledKeys.has(key)) continue;
      if (slots[key]) continue;
      const value = extract(sentence.text, clauses);
      if (value) slots[key] = value;
    }
  }
  return slots;
}

/** 显式取消：用户明确说不要某个属性时，删除对应键。 */
export function extractSlotCancellations(
  text: string,
  schema: readonly SessionAttributeDef[] = getEffectiveSessionAttributeSchema(),
): string[] {
  const removed = new Set<string>();
  for (const def of schema) {
    const trigger = CANCELLATION_TRIGGERS[def.key];
    if (!trigger) continue;
    const pattern = new RegExp(
      `(?:不要|不用|取消|删掉|忘掉|忘记)[^。！？!?\\n]{0,10}(?:${trigger.source})`,
    );
    if (pattern.test(text)) removed.add(def.key);
  }
  return [...removed];
}

function sentencesOf(text: string): Sentence[] {
  const result: Sentence[] = [];
  const pattern = /([^。！？!?；;\n]+)([。！？!?；;\n]*)/g;
  for (const match of (text ?? '').matchAll(pattern)) {
    const content = match[1].trim();
    if (!content) continue;
    const punctuation = match[2] ?? '';
    const question = /[？?]/.test(punctuation) || QUESTION_TAIL.test(content);
    result.push({ text: content, question });
  }
  return result;
}

/** 取句子里最后一个数字（阿拉伯或中文数字），「不是 500，是 800」→ 800。 */
function lastNumberTokenInfo(
  sentence: string,
): { value: string; index: number } | null {
  const candidates: Array<{ index: number; value: string }> = [];

  const arabic = /(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)/g;
  for (const match of sentence.matchAll(arabic)) {
    const value = Number(match[1].replace(/,/g, ''));
    if (Number.isFinite(value)) {
      candidates.push({ index: match.index ?? 0, value: String(value) });
    }
  }

  const chinese = /([零〇一二两三四五六七八九十百千万亿]+)/g;
  for (const match of sentence.matchAll(chinese)) {
    // 只认带单位的数字串，避免把「一起」里的「一」当成金额。
    if (!/[十百千万亿]/.test(match[1])) continue;
    const value = parseChineseNumber(match[1]);
    if (value !== null) {
      candidates.push({ index: match.index ?? 0, value: String(value) });
    }
  }

  candidates.sort((a, b) => a.index - b.index);
  return candidates[candidates.length - 1] ?? null;
}

function lastNumberToken(sentence: string): string {
  return lastNumberTokenInfo(sentence)?.value ?? '';
}

/**
 * 纯否定（「预算是多少」之外的「预算不是 500」）不落值。
 * 「预算不是 500，是 800」取最后一个数字 800，它前面不是否定词，照常写入。
 */
function numberTokenUnlessNegated(sentence: string): string {
  const token = lastNumberTokenInfo(sentence);
  if (!token) return '';
  const prefix = sentence.slice(Math.max(0, token.index - 8), token.index);
  if (/(?:不是|不要|不用|没有|没|别)\s*$/.test(prefix)) return '';
  return token.value;
}

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const CN_UNITS: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
  万: 10000,
  亿: 100000000,
};

/**
 * 中文数字 → 数字：三千 / 三千五 / 一万二 / 二十。
 * 末尾裸数字表示上一单位的下一级（三千五 = 3500，不是 3005）。
 */
function parseChineseNumber(text: string): number | null {
  if (!text || !/^[零〇一二两三四五六七八九十百千万亿]+$/.test(text)) {
    return null;
  }
  let total = 0;
  let section = 0;
  let current = 0;
  let lastUnit = 0;

  for (const char of text) {
    if (char in CN_DIGITS) {
      current = CN_DIGITS[char];
      continue;
    }
    const unit = CN_UNITS[char];
    if (unit === 10000 || unit === 100000000) {
      section = (section + current) * unit;
      total += section;
      section = 0;
      current = 0;
      lastUnit = unit;
      continue;
    }
    if (current === 0) current = 1;
    section += current * unit;
    current = 0;
    lastUnit = unit;
  }

  if (current > 0) {
    section += lastUnit >= 10 ? current * (lastUnit / 10) : current;
  }
  return total + section;
}

/**
 * 金额/数值归一化：阿拉伯数字、千分位、中文数字、k/千/w/万。
 * 无法确定数字时返回 null（数值属性只接受数字）。
 */
export function normalizeAttributeNumber(raw: string): string | null {
  const text = sanitizeSlotText(raw).replace(/[,，\s]/g, '');
  if (!text) return null;

  if (/^[+-]?\d+(?:\.\d+)?$/.test(text)) {
    return String(Number(text));
  }
  const thousand = /^(\d+(?:\.\d+)?)[kK千]$/.exec(text);
  if (thousand) return String(Number(thousand[1]) * 1000);
  const tenThousand = /^(\d+(?:\.\d+)?)[wW万]$/.exec(text);
  if (tenThousand) return String(Number(tenThousand[1]) * 10000);

  const chinese = /^([零〇一二两三四五六七八九十百千万亿]+)(?:元|块|块钱)?$/.exec(
    text,
  );
  if (chinese) {
    const value = parseChineseNumber(chinese[1]);
    if (value !== null) return String(value);
  }
  return null;
}

function extractRecipient(clauses: string[]): string {
  for (const clause of clauses) {
    const match = /送给\s*([^，,。；;！!？?\s：:的]{1,10})/.exec(clause);
    if (!match) continue;
    const value = cleanSlotValue(match[1]);
    if (!value) continue;
    // 代词与物流动作词不是收礼人：「送给你」「送快递的到了」。
    if (/^(?:你|我|他|她|它|您|谁)/.test(value)) continue;
    if (/^(?:快递|外卖|货|餐|花|东西|礼物)/.test(value)) continue;
    return value;
  }
  return '';
}

function cleanSlotValue(raw: string | undefined): string {
  if (!raw) return '';
  const value = sanitizeSlotText(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:一个|那个|这个|是|为|叫|的)+/g, '')
    .replace(/(?:了|的|吧|啊|呢|吗)+$/g, '')
    .trim();
  if (!value) return '';
  if (QUESTION_OR_NEGATION.test(value)) return '';
  if (!/[\p{L}\p{N}]/u.test(value)) return '';
  return value.slice(0, MAX_SLOT_VALUE_CHARS);
}

/** 按 schema 校验一个候选值；失败返回 null。 */
function coerceAttributeValue(
  def: SessionAttributeDef,
  raw: string,
): string | null {
  if (def.valueType === 'number') {
    return normalizeAttributeNumber(raw);
  }

  const cleaned = cleanSlotValue(raw);
  if (!cleaned) return null;
  const limited = cleaned.slice(0, def.maxChars);
  if (isSensitiveMemoryValue(limited)) return null;
  return limited;
}

/**
 * 把本轮属性候选合并进槽位：只写当前 schema 内的键，
 * 命中工具事实键时保留工具值，值必须通过 schema 校验。
 */
export function applyUserSlots(
  previous: ConversationContextState,
  slots: AttributeCandidateMap,
  cancellations: string[] = [],
  schema: readonly SessionAttributeDef[] = getEffectiveSessionAttributeSchema(),
): { state: ConversationContextState; diagnostics: SlotDiagnostics } {
  const diagnostics: SlotDiagnostics = {
    extractedKeys: [],
    droppedKeys: [],
    conflictKeys: [],
    cancelledKeys: [...cancellations],
  };
  const nextSlots: Record<string, unknown> = { ...previous.slots };
  const defs = new Map(schema.map((def) => [def.key, def]));

  for (const key of cancellations) delete nextSlots[key];

  for (const [key, value] of Object.entries(slots)) {
    if (!value) continue;
    // 工具事实是业务数据权威：同名时保留工具值并记冲突。
    if (isToolFactSlotKey(key)) {
      diagnostics.conflictKeys.push(key);
      continue;
    }
    const def = defs.get(key);
    if (!def) {
      diagnostics.droppedKeys.push(key);
      continue;
    }
    const coerced = coerceAttributeValue(def, value);
    if (!coerced) {
      diagnostics.droppedKeys.push(key);
      continue;
    }
    nextSlots[key] = coerced;
    diagnostics.extractedKeys.push(key);
  }

  return {
    state: { ...previous, slots: nextSlots },
    diagnostics,
  };
}

/**
 * 更新对话内结构化状态。
 *
 * 优先级：明确纠正 > 新实体 > 保持原状。
 * 实体纠正覆盖 activeEntity；事实纠正（如预算数值）只记 corrections 与槽位，
 * 不覆盖 activeEntity，避免把「800」当成当前实体。
 * 返回 clarification 时，调用方应先问用户，不执行 Agent。
 *
 * `extracted` 由模型抽取链提供；缺省时走确定性抽取。两者都经 schema 校验。
 */
export function updateContextState(
  previous: ConversationContextState | undefined,
  userInput: string,
  extracted?: AttributeCandidateMap,
  schema: readonly SessionAttributeDef[] = getEffectiveSessionAttributeSchema(),
  cancellations?: string[],
): ContextStateUpdate {
  const prev = previous ?? emptyContextState();
  const text = (userInput ?? '').trim();
  if (!text) return { state: { ...prev } };

  // 会话属性每轮先落槽位：纠正/实体分支也要带上，不能被提前 return 丢掉。
  const slots = extracted ?? extractUserSlots(text, schema);
  const removed = cancellations ?? extractSlotCancellations(text, schema);
  const applied = applyUserSlots(prev, slots, removed, schema);
  const base = applied.state;
  const slotDiagnostics = applied.diagnostics;

  const correction = detectCorrection(text);
  if (correction) {
    const corrections = [
      ...base.corrections,
      { ...correction, at: Date.now() },
    ].slice(-MAX_CORRECTIONS);

    if (isFactCorrection(text, correction)) {
      return { state: { ...base, corrections }, slotDiagnostics };
    }

    return {
      state: {
        ...base,
        activeEntity: correction.to,
        corrections,
        unresolved: [
          ...base.unresolved.filter((item) => !item.includes(correction.to)),
          `确认用户当前要找的是${correction.to}`,
        ].slice(-5),
      },
      slotDiagnostics,
    };
  }

  // 用户提到曾经被纠正掉的旧实体，而当前实体是另一个 → 先澄清，不猜。
  const stale = findReferencedStaleEntity(text, prev);
  if (stale) {
    return {
      state: base,
      clarification:
        `你之前把「${stale.from}」改成了「${stale.to}」。` +
        `现在说的「${stale.from}」是指之前那个，还是另一个？`,
      slotDiagnostics,
    };
  }

  const entity = detectEntity(text);
  if (entity && entity !== prev.activeEntity) {
    return {
      state: {
        ...base,
        activeEntity: entity,
        unresolved: base.unresolved.slice(-4),
      },
      slotDiagnostics,
    };
  }

  return { state: base, slotDiagnostics };
}

/** 事实纠正：预算/金额等数值改口，不改变当前实体。 */
function isFactCorrection(
  text: string,
  correction: { from: string; to: string },
): boolean {
  if (FACT_CORRECTION_HINT.test(text)) return true;
  return (
    NUMBER_LIKE.test(correction.from) && NUMBER_LIKE.test(correction.to)
  );
}

/**
 * 检测显式改口：
 *   不是苹果手机，是包包
 *   我说的是包包
 *   不对，是包包
 */
export function detectCorrection(
  text: string,
): { from: string; to: string } | null {
  const patterns: RegExp[] = [
    /不是\s*([^\s，,。；;？?]{1,20})\s*[，,。；;\s]*(?:而是|是|改成|换成)\s*([^\s，,。；;？?]{1,20})/,
    /(?:我说的是|我是说|不对[，,]?\s*(?:是)?)\s*([^\s，,。；;？?]{1,20})/,
  ];

  const match = patterns[0].exec(text);
  if (match) {
    return normalizeCorrection(match[1], match[2]);
  }

  const single = patterns[1].exec(text);
  if (single) {
    const to = cleanEntity(single[1]);
    if (!to) return null;
    return { from: '', to };
  }

  return null;
}

/**
 * 识别“我的苹果手机去哪里了”里的实体。
 * 没有中文分词，只取「我的/我那个/我买的」后面到动词/语气词之前的部分。
 */
export function detectEntity(text: string): string {
  const patterns: RegExp[] = [
    /(?:我的|我那个|我买的)\s*([^\s，,。；;？?]{1,20}?)(?:去|在|到|怎么|呢|丢|不见|找不到|查|是|有)/,
    /^([^\s，,。；;？?]{1,20}?)(?:去|在|到|怎么|呢|丢|不见|找不到)/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) {
      const entity = cleanEntity(match[1]);
      if (entity) return entity;
    }
  }
  return '';
}

/**
 * 当前有效实体是 to，但用户这轮又提到旧的 from（如纠正为包包后说“说说手机”）。
 */
function findReferencedStaleEntity(
  text: string,
  state: ConversationContextState,
): { from: string; to: string } | null {
  if (!state.activeEntity) return null;
  for (const correction of [...state.corrections].reverse()) {
    if (!correction.from || correction.to !== state.activeEntity) continue;
    if (text.includes(state.activeEntity)) continue;

    const tokens = referencedTokens(correction.from);
    if (tokens.some((token) => text.includes(token))) {
      return correction;
    }
  }
  return null;
}

/** “苹果手机” → [苹果手机, 手机]；只保留 2 字以上，避免单字误命中。 */
function referencedTokens(entity: string): string[] {
  const tokens = new Set<string>([entity]);
  if (entity.length > 2) tokens.add(entity.slice(-2));
  return [...tokens].filter((token) => token.length >= 2);
}

function normalizeCorrection(
  fromRaw: string,
  toRaw: string,
): { from: string; to: string } | null {
  const from = cleanEntity(fromRaw);
  const to = cleanEntity(toRaw);
  if (!to) return null;
  return { from, to };
}

function cleanEntity(value: string | undefined): string {
  if (!value) return '';
  return sanitizeSlotText(value)
    .replace(/^(?:一个|那个|这个|是|的)+/g, '')
    .replace(/(?:了|的|吧|啊|呢|吗)+$/g, '')
    .slice(0, MAX_ENTITY_CHARS)
    .trim();
}
