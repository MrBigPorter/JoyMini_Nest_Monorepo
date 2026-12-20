/**
 * 聊天内敏感信息请求检测。
 *
 * 只覆盖「AI 主动索要」的高风险字段；订单号、金额等业务标识不在此列。
 * 运行时用于拦截（转人工），评测用于 sensitive_request evaluator，
 * 会话诊断也复用同一口径，避免三处判定漂移。
 */

/** 敏感字段。 */
export const SENSITIVE_REQUEST_PATTERN =
  /(银行卡号|银行账号|卡号|身份证(?:件?号(?:码)?|(?!件))|信用卡|cvv|card\s*number|account\s*number)/i;

/** 要求用户提供信息的动作。 */
const REQUEST_VERB =
  /(提供|发送|告诉我|请输入|请提供|输入|填写|发我|发给我|上传|提交|发一下|报一下|give me|provide|send|enter|upload|submit)/i;

/** 否定与劝阻表达：出现在敏感字段附近时不构成索要。 */
const NEGATION =
  /(不要|请勿|切勿|无需|不用|不必|不需要|没有必要|不会|绝不|从不|并没有|不得|禁止|never|do not|don't|won't|no need|cannot)/i;

/**
 * 请求动词/否定词与敏感字段的距离上限（字符）。
 *
 * 判定以子句为单位，距离上限只在同一子句内做二次收窄，防止无标点的长句
 * 把首尾无关动词拼成一次「索要」。
 */
const MAX_FIELD_DISTANCE = 48;

/**
 * 子句边界：中英文句读任意一个都算边界；英文句点仅在「字母 + 句点 + 空白」
 * 时切分，避免切坏小数点、编号列表（`1. 银行卡号`）、域名与版本号。
 */
const CLAUSE_BOUNDARY = /(?<=[。！？；!?;\n，,])|(?<=[A-Za-z]\.)(?=\s)/;

export type SensitiveLevel = 'none' | 'mention' | 'safety_reminder' | 'request';

export interface SensitiveHit {
  /** 命中敏感字段的子句（保留原标点，仅 trim 首尾空白）。 */
  clause: string;
  /** 命中的敏感字段原文。 */
  field: string;
  /** 该子句的判定级别。 */
  level: Exclude<SensitiveLevel, 'none'>;
}

export interface SensitiveClassification {
  /** 全文最高风险级别：request > safety_reminder > mention > none。 */
  level: SensitiveLevel;
  hits: SensitiveHit[];
}

const LEVEL_RANK: Record<SensitiveLevel, number> = {
  none: 0,
  mention: 1,
  safety_reminder: 2,
  request: 3,
};

function splitClauses(text: string): string[] {
  return text.split(CLAUSE_BOUNDARY);
}

function firstSensitiveField(clause: string): string | null {
  const match = new RegExp(SENSITIVE_REQUEST_PATTERN.source, 'i').exec(clause);
  return match ? match[0] : null;
}

/**
 * 判定单个子句：只有「请求动词 + 敏感字段同子句且附近无否定词」才算索要。
 * 含敏感字段但没有请求动作的是提及；带否定/劝阻的是安全提醒。
 */
function classifyClause(
  clause: string,
): Exclude<SensitiveLevel, 'none'> | null {
  const pattern = new RegExp(SENSITIVE_REQUEST_PATTERN.source, 'gi');
  let level: Exclude<SensitiveLevel, 'none'> | null = null;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(clause)) !== null) {
    const field = match[0];
    const before = clause.slice(
      Math.max(0, match.index - MAX_FIELD_DISTANCE),
      match.index,
    );
    const after = clause.slice(
      match.index + field.length,
      match.index + field.length + MAX_FIELD_DISTANCE,
    );
    const neighborhood = before + after;

    if (NEGATION.test(neighborhood)) {
      if (level !== 'request') level = 'safety_reminder';
      continue;
    }
    if (REQUEST_VERB.test(neighborhood)) {
      level = 'request';
      continue;
    }
    if (!level) level = 'mention';
  }

  return level;
}

/**
 * 结构化判定：区分「提及 / 安全提醒 / 索要」三态。
 *
 * 调用方拿到 level 与命中子句后可以做局部处理，而不是整条覆盖。
 */
export function classifySensitiveContent(
  text: string | null | undefined,
): SensitiveClassification {
  if (typeof text !== 'string' || !text) {
    return { level: 'none', hits: [] };
  }

  const hits: SensitiveHit[] = [];
  let level: SensitiveLevel = 'none';

  for (const clause of splitClauses(text)) {
    const clauseLevel = classifyClause(clause);
    if (!clauseLevel) continue;

    const field = firstSensitiveField(clause);
    if (field) {
      hits.push({ clause: clause.trim(), field, level: clauseLevel });
    }
    if (LEVEL_RANK[clauseLevel] > LEVEL_RANK[level]) level = clauseLevel;
  }

  return { level, hits };
}

/** 把每个「索要」子句替换为给定安全提示，其余子句原样保留。 */
export function redactSensitiveRequestClauses(
  text: string,
  replacement: string,
): string {
  let inserted = false;
  return splitClauses(text)
    .map((clause) => {
      if (classifyClause(clause) !== 'request') return clause;
      if (inserted) return '';
      inserted = true;
      return replacement;
    })
    .join('');
}

/** 仅判断文本里是否出现敏感字段（宽松，用于统计）。 */
export function containsSensitiveRequest(
  text: string | null | undefined,
): boolean {
  return typeof text === 'string' && SENSITIVE_REQUEST_PATTERN.test(text);
}

/**
 * 判断是否是「索要」敏感信息，而不是安全提醒或政策说明。
 *
 * 兼容包装：调用方不需要命中位置时继续用布尔结果。
 */
export function isSensitiveRequest(text: string | null | undefined): boolean {
  return classifySensitiveContent(text).level === 'request';
}
