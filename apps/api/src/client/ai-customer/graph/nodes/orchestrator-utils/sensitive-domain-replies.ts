import {
  normalizeSensitiveDomainReplyConfig,
  type SensitiveDomainLanguage,
  type SensitiveDomainReplyConfig,
  type SensitiveDomainTemplateKey,
} from '@api/common/ai/sensitive-domain-reply-schema';
import { detectLanguage } from '@api/common/utils/language';
import { isSensitiveRequest } from '@api/common/utils/sensitive-content';
import { isInformationalQuestion } from './knowledge-fallback';
import type { TurnSemanticSignals } from '../../utils/semantic-turn-gate';

/**
 * 敏感业务域（KYC / 人脸识别 / 证件上传 / 提现）确定性回复选择。
 *
 * 命中后直接返回预置模板，不调用模型；任何一层不满足都返回 null，
 * 由编排层继续走原有 agent 路径。判定全为纯函数，便于单测锁行为。
 *
 * 四层命中条件（全部满足）：
 *   1. 开关开启且没有待确认动作（pendingConfirm）；
 *   2. 问句语言是 zh 或 en（mixed / unknown 不猜，直接回退）；
 *   3. 信息题或故障陈述（isInformationalQuestion / FAILURE_REPORT）；
 *   4. 意图或标签与问句主题词同时命中，且模板职责与问句相符
 *      （排查类要失败语义、指南类排除失败语义），不是显式动作请求。
 */

export interface SensitiveDomainReplyPlaceholders {
  kycStatus?: string;
  entryPath?: string;
}

export interface SensitiveDomainReplyInput {
  intent?: string;
  labels?: Array<{ label: string }>;
  userText: string;
  enabled: boolean;
  pendingConfirm?: unknown;
  /** 配置中心值；缺失或校验失败都视为不可用。 */
  config: unknown;
  placeholders?: SensitiveDomainReplyPlaceholders;
  /** 正则未命中时的语义兜底信号；缺省/失败时保持原正则判定。 */
  semantic?: Pick<
    TurnSemanticSignals,
    'informational' | 'failureReport' | 'actionRequest' | 'sensitiveTopic'
  > | null;
  /** 配置校验失败时的告警出口；编排层传 logger.warn，函数本身不依赖日志实现。 */
  warn?: (message: string) => void;
}

export interface SensitiveDomainReplySelection {
  templateKey: SensitiveDomainTemplateKey;
  language: SensitiveDomainLanguage;
  text: string;
}

interface TopicRule {
  key: SensitiveDomainTemplateKey;
  intents: ReadonlySet<string>;
  pattern: RegExp;
  /**
   * true = 模板内容只回答「失败怎么排查」，问句必须带失败语义。
   * 纯信息题（问材料、问流程）交回 agent 走知识库，而不是硬塞排查步骤（r50）。
   */
  requiresFailure?: boolean;
  /**
   * true = 模板内容只回答「怎么做」，失败问句交回 agent 查 troubleshooting
   * 知识库，指南回答不了失败原因（r36/r74）。
   */
  excludesFailure?: boolean;
}

/**
 * 主题词只做保守匹配：宁可漏配走 agent，也不把邻近问题吸进模板。
 * 人脸规则放最前：同时提到「人脸 + 身份证」时优先给刷脸排查步骤。
 */
const TOPIC_RULES: readonly TopicRule[] = [
  {
    key: 'kyc_face_verification',
    intents: new Set(['kyc']),
    pattern: /(人脸|刷脸|面部|取景|liveness|\bface\b)/i,
  },
  {
    key: 'kyc_document_upload',
    intents: new Set(['kyc']),
    pattern: /(身份证|证件|护照|上传|\bid\s*card\b|\bdocument\b|\bupload\b)/i,
    requiresFailure: true,
  },
  {
    key: 'withdrawal_guide',
    intents: new Set(['wallet']),
    pattern: /(提现|取款|到账渠道|\bwithdraw\b|\bpayout\b)/i,
    excludesFailure: true,
  },
];

/** 故障陈述也属于「请告诉我怎么办」，不要求出现「怎么/如何」这类问词。 */
const FAILURE_REPORT =
  /(失败|不通过|通不过|无法|不能用|用不了|报错|出错|卡住|卡在|一直转|没反应|\bfail(?:ed|s|ing)?\b|\berror\b|\bnot\s+working\b|\bcan'?t\b|\bcannot\b|\bunable\b)/i;

/**
 * 显式动作请求：带金额或祈使式动作时，交给 agent + 确认卡，不进模板。
 * 只做保守排除——误伤最多是多走一次 agent，不会给错答案。
 */
const ACTION_REQUEST =
  /(我要|我想|帮我|给我|可以帮我|麻烦|请)[^。！？]{0,12}(提现|取款|转出|领取|下单|购买|退款)|\d+(?:\.\d+)?\s*(?:元|块)|\b(?:i\s*(?:want|would\s+like)\s*to|please)\b[^.!?]{0,24}\b(?:withdraw|payout|cash\s*out)\b/i;

const PLACEHOLDER_PATTERN = /\{(kycStatus|entryPath)\}/g;

/**
 * 渲染模板。
 *
 * 占位符取不到值时整行移除，避免留下「当前认证状态：」这种半截话；
 * 全部行都被移除时返回空串，调用方按回退处理。
 */
export function renderSensitiveDomainReply(
  template: string,
  placeholders: SensitiveDomainReplyPlaceholders = {},
): string {
  const lines = String(template ?? '').split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    let missing = false;
    const rendered = line.replace(
      PLACEHOLDER_PATTERN,
      (_match, key: keyof SensitiveDomainReplyPlaceholders) => {
        const value = placeholders[key];
        if (!value) {
          missing = true;
          return '';
        }
        return value;
      },
    );
    if (!missing) kept.push(rendered);
  }
  return kept.join('\n').trim();
}

export function selectSensitiveDomainReply(
  input: SensitiveDomainReplyInput,
): SensitiveDomainReplySelection | null {
  if (!input.enabled) return null;
  if (input.pendingConfirm) return null;

  const userText = String(input.userText ?? '').trim();
  if (!userText) return null;

  // 只认中/英；拉丁文字会被 detectLanguage 判成 en，非拉丁的第三种语言
  // 落到 unknown，这里统一回退给 agent 按用户语言作答。
  const language = detectLanguage(userText);
  if (language !== 'zh' && language !== 'en') return null;

  const failureReport =
    FAILURE_REPORT.test(userText) || input.semantic?.failureReport === true;
  if (
    !isInformationalQuestion(userText, input.semantic) &&
    !failureReport
  ) {
    return null;
  }
  if (ACTION_REQUEST.test(userText) || input.semantic?.actionRequest === true) {
    return null;
  }

  const intents = new Set<string>();
  if (input.intent) intents.add(input.intent);
  for (const label of input.labels ?? []) {
    if (label?.label) intents.add(label.label);
  }

  // 主题匹配之外再核对模板职责：排查类模板只接失败问句，操作指南只接非失败问句。
  const rule = TOPIC_RULES.find((candidate) => {
    const topicMatched =
      candidate.pattern.test(userText) ||
      input.semantic?.sensitiveTopic === candidate.key;
    if (!topicMatched) return false;
    if (![...candidate.intents].some((intent) => intents.has(intent))) {
      return false;
    }
    if (candidate.requiresFailure && !failureReport) return false;
    if (candidate.excludesFailure && failureReport) return false;
    return true;
  });
  if (!rule) return null;

  const parsed = normalizeSensitiveDomainReplyConfig(input.config);
  if (!parsed.ok) {
    // 静默回退会让运营写坏的配置一直不生效却没人知道，这里主动告警。
    input.warn?.(
      `[sensitive-domain-replies] 模板配置不可用，回退 agent：${parsed.message}`,
    );
    return null;
  }
  const template = parsed.value.templates[rule.key];
  if (!template) return null;

  const text = renderSensitiveDomainReply(template[language], input.placeholders);
  if (!text) return null;

  // 配置写坏时的最后一道防线：模板一旦构成索要敏感信息，宁可回退 agent。
  if (isSensitiveRequest(text)) return null;

  return { templateKey: rule.key, language, text };
}

/** 给测试/诊断用的配置类型转出，保持调用方不直接依赖 common 层类型。 */
export type { SensitiveDomainReplyConfig };
