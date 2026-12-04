/**
 * 生产标注样本的共享抽样口径。
 *
 * 标注队列在拿不到本地工作表时按这份规则从生产库派生样本；两个离线
 * CLI（`scripts/sample-conversations.ts`、`scripts/export-annotation-worksheet.ts`）
 * 也引用同一模块，避免脚本与服务两份实现漂移。
 *
 * 全部是纯函数，只依赖 `evaluators/deterministic.ts` 的配对口径，不依赖
 * Nest / Prisma，方便单测复用。
 */
import { SIMULATION_TRAFFIC_SOURCE } from '@api/common/ai/handoff-rate';
import { detectLanguage, pairTurns, roleOf } from './evaluators/deterministic';

/** 每次队列请求最多抽多少个会话。 */
export const PRODUCTION_SAMPLE_CONVERSATIONS = 30;
/** 每个会话最多标注几轮。 */
export const PRODUCTION_MAX_TURNS = 2;
/** 默认时间窗口天数（UTC 天为桶）。 */
export const PRODUCTION_LOOKBACK_DAYS = 7;
/** 时间窗口上限，避免参数被放大成全量扫描。 */
export const PRODUCTION_MAX_LOOKBACK_DAYS = 30;
/** 问题截断长度，与工作表口径一致。 */
export const QUESTION_CHAR_LIMIT = 1000;
/** 回答截断长度，与工作表口径一致。 */
export const ANSWER_CHAR_LIMIT = 2000;

const DAY_MS = 24 * 60 * 60 * 1000;

const ALLOWED_INTENTS = new Set([
  'order',
  'wallet',
  'coupon',
  'product',
  'user',
  'kyc',
  'lucky',
  'rag',
  'general',
]);

export type TrafficSource = 'real' | 'sim';
export type SampleOutcome = 'success' | 'failure';
export type SampleLanguage = 'zh' | 'en' | 'mixed';

/** 会话级候选，字段足够写 selection JSONL 与派生队列行。 */
export interface SamplingCandidate {
  conversationId: string;
  source: TrafficSource;
  language: SampleLanguage;
  intent: string;
  outcome: SampleOutcome;
  messageCount: number;
  firstUser: string;
}

/** 抽样需要的消息切片，`isRecalled` 用于排除撤回消息。 */
export interface SamplingMessage {
  id: string;
  source: string | null | undefined;
  content: string | null | undefined;
  createdAt: Date;
  triggerMessageId?: string | null;
  meta?: unknown;
  isRecalled?: boolean | null;
}

/** 会话级上下文，原样写进每条轮次样本。 */
export interface TurnSampleContext {
  conversationId: string;
  source: string;
  language: string;
  intent: string;
}

/** 一条「用户提问 + AI 回答」，结构与工作表行对齐。 */
export interface TurnSample extends TurnSampleContext {
  turn: number;
  question: string;
  answer: string;
}

/** 生产抽样的 UTC 窗口；`date` 是窗口结束日（exclusive），也是 seed 来源。 */
export interface ProductionWindow {
  date: string;
  lookbackDays: number;
  start: Date;
  end: Date;
}

/**
 * 可复现的伪随机数生成器：同一 seed 必然产出同一序列。
 *
 * 不用 `Math.random()`——多实例、重复请求会得到不同样本。
 */
export function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates 洗牌，随机源由 seed 决定。 */
export function shuffle<T>(items: T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** 日期字符串 → 稳定 seed；沿用 CLI 的字符和算法，保证口径不变。 */
export function seedForDate(date: string): number {
  return [...date].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
}

/** UTC 当天 0 点。 */
export function utcDayStart(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

/** UTC 单日窗口 `[date, date+1)`。 */
export function utcDayRange(date: string): { start: Date; end: Date } {
  const start = utcDayStart(date);
  return { start, end: new Date(start.getTime() + DAY_MS) };
}

/**
 * 默认生产窗口：UTC `[今天-lookbackDays, 今天)`。
 *
 * 截止到昨天而不是包含今天，原因是当天会话仍在增长，含今天会让同一天的
 * 重复请求结果漂移。`date` 取窗口结束日（今天 0 点，exclusive），可作 seed。
 */
export function productionWindow(
  now: Date = new Date(),
  lookbackDays: number = PRODUCTION_LOOKBACK_DAYS,
): ProductionWindow {
  const days = Math.min(
    Math.max(Math.trunc(lookbackDays), 1),
    PRODUCTION_MAX_LOOKBACK_DAYS,
  );
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  return {
    date: end.toISOString().slice(0, 10),
    lookbackDays: days,
    start: new Date(end.getTime() - days * DAY_MS),
    end,
  };
}

/** 追踪里的意图归一化：`lucky-draw` 兼容为 `lucky`，白名单外归 `general`。 */
export function normalizeIntent(rawIntent: string | null | undefined): string {
  if (!rawIntent) return 'general';
  const intent = rawIntent === 'lucky-draw' ? 'lucky' : rawIntent;
  return ALLOWED_INTENTS.has(intent) ? intent : 'general';
}

/**
 * 流量来源：`simulation_support_v1` 记 `sim`，其余（含无元数据）记 `real`。
 * 本项目当前视模拟流量为真实业务流量，默认两者都纳入。
 */
export function trafficOf(metadata: unknown): TrafficSource {
  const record =
    metadata && typeof metadata === 'object'
      ? (metadata as Record<string, unknown>)
      : {};
  return record.trafficSource === SIMULATION_TRAFFIC_SOURCE ? 'sim' : 'real';
}

/**
 * 会话结果：转人工或收到过反馈记为 failure，否则 success。
 * 只作为分层维度，不参与任何质量指标。
 */
export function outcomeOf(input: {
  handlerId?: string | null;
  hasFeedback?: boolean;
}): SampleOutcome {
  return input.handlerId === 'awaiting_human' || input.hasFeedback === true
    ? 'failure'
    : 'success';
}

/** 首条用户消息的语言；unknown 的会话不进入候选。 */
export function languageOf(text: string): SampleLanguage | 'unknown' {
  return detectLanguage(text);
}

/** 会话候选的输入切片；调用方按 createdAt,id 排好序再传进来。 */
export interface CandidateConversation {
  id: string;
  handlerId?: string | null;
  aiMetadata?: unknown;
  messageCount: number;
  /** 首条用户消息；空串或缺失的会话会被过滤。 */
  firstUser: string;
}

export interface BuildCandidatesInput {
  conversations: CandidateConversation[];
  drillConversationIds: Iterable<string>;
  feedbackCounts: ReadonlyMap<string, number>;
  latestIntentByConversation: ReadonlyMap<string, string>;
  /** 需要纳入的流量；默认 all（real 与 sim 都视为真实业务流量）。 */
  traffic?: TrafficSource | 'all';
  includeDrill?: boolean;
}

/**
 * 会话切片 → 分层抽样候选。
 *
 * 过滤顺序沿用离线脚本：消息数 < 2、drill、首问为空、首问重复（空白与大小写
 * 归一后去重）、unknown 语言；流量筛选在去重之后，保持「同一首问只留先出现
 * 的会话」的既有口径。调用方负责传入确定顺序，结果才可复现。
 */
export function buildCandidates(
  input: BuildCandidatesInput,
): SamplingCandidate[] {
  const drillIds = new Set(input.drillConversationIds);
  const traffic = input.traffic ?? 'all';
  const candidates: SamplingCandidate[] = [];
  const seenFirstUser = new Set<string>();

  for (const conversation of input.conversations) {
    if (conversation.messageCount < 2) continue;
    if (!input.includeDrill && drillIds.has(conversation.id)) continue;

    const firstUser = conversation.firstUser ?? '';
    if (!firstUser.trim()) continue;
    const dedupeKey = firstUser.replace(/\s+/g, '').toLowerCase();
    if (seenFirstUser.has(dedupeKey)) continue;
    seenFirstUser.add(dedupeKey);

    const source = trafficOf(conversation.aiMetadata);
    if (traffic !== 'all' && traffic !== source) continue;

    const language = languageOf(firstUser);
    if (language === 'unknown') continue;

    candidates.push({
      conversationId: conversation.id,
      source,
      language,
      intent: normalizeIntent(
        input.latestIntentByConversation.get(conversation.id),
      ),
      outcome: outcomeOf({
        handlerId: conversation.handlerId,
        hasFeedback: (input.feedbackCounts.get(conversation.id) ?? 0) > 0,
      }),
      messageCount: conversation.messageCount,
      firstUser,
    });
  }

  return candidates;
}

/**
 * 按 `language|outcome` 分层轮转抽样。
 *
 * 分组 key 排序后逐个洗牌，再按排序后的 key 轮转取，保证同一 seed 与同一
 * 候选顺序下结果稳定。调用方需保证候选顺序确定（会话按 createdAt,id 排序）。
 */
export function stratifiedSelect(
  candidates: SamplingCandidate[],
  options: { limit: number; seed: number },
): SamplingCandidate[] {
  const limit = Math.max(0, Math.trunc(options.limit));
  if (limit === 0 || candidates.length === 0) return [];

  const random = mulberry32(options.seed);
  const groups = new Map<string, SamplingCandidate[]>();
  for (const candidate of candidates) {
    const key = `${candidate.language}|${candidate.outcome}`;
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }

  const groupKeys = [...groups.keys()].sort();
  for (const key of groupKeys) {
    groups.set(key, shuffle(groups.get(key) ?? [], random));
  }

  const selected: SamplingCandidate[] = [];
  const cap = Math.min(limit, candidates.length);
  let cursor = 0;
  while (selected.length < cap) {
    const key = groupKeys[cursor % groupKeys.length];
    const bucket = groups.get(key) ?? [];
    if (bucket.length > 0) selected.push(bucket.shift()!);
    cursor += 1;
    if (groupKeys.every((item) => (groups.get(item) ?? []).length === 0)) break;
  }
  return selected;
}

interface ConfirmCardView {
  title?: string;
  fields: Array<{ label?: string; value?: string }>;
  needsOtp?: boolean;
}

function asConfirmCard(meta: unknown): ConfirmCardView | null {
  if (!meta || typeof meta !== 'object') return null;
  const record = meta as Record<string, unknown>;
  if (record.kind !== 'confirm_card') return null;
  return {
    title: typeof record.title === 'string' ? record.title : undefined,
    fields: Array.isArray(record.fields)
      ? (record.fields as Array<{ label?: string; value?: string }>)
      : [],
    needsOtp: record.needsOtp === true,
  };
}

/**
 * 回答正文：确认卡片的正文只有一句「请确认…」，真正内容是 meta 里的
 * title + fields，必须一并带上，否则标注者无法判断卡片内容。
 */
function renderAnswer(content: string, meta: unknown, limit: number): string {
  const answer = content.slice(0, limit);
  const card = asConfirmCard(meta);
  if (!card) return answer;
  const lines = [
    `[确认卡片] ${card.title ?? ''}`,
    ...card.fields.map(
      (field) => `- ${field.label ?? ''}：${field.value ?? ''}`,
    ),
    card.needsOtp ? '- 需要短信验证码' : '',
  ].filter(Boolean);
  return `${answer}\n\n${lines.join('\n')}`.slice(0, limit);
}

/**
 * 会话消息 → 轮次样本。
 *
 * - 先剔除撤回消息，再按用户消息分轮（`pairTurns`），只保留有 AI 回复的轮次；
 * - `turn` 是用户消息序号（从 1 开始），与工作表口径一致；
 * - 问题截断 1000、回答截断 2000，确认卡合并 meta。
 */
export function toTurnSamples(
  context: TurnSampleContext,
  messages: SamplingMessage[],
  options: {
    maxTurns?: number;
    questionLimit?: number;
    answerLimit?: number;
  } = {},
): TurnSample[] {
  const maxTurns = options.maxTurns ?? PRODUCTION_MAX_TURNS;
  const questionLimit = options.questionLimit ?? QUESTION_CHAR_LIMIT;
  const answerLimit = options.answerLimit ?? ANSWER_CHAR_LIMIT;

  const usable = messages.filter((message) => !message.isRecalled);
  const metaById = new Map(usable.map((message) => [message.id, message.meta]));

  const turns = pairTurns(
    usable.map((message) => ({
      id: message.id,
      role: roleOf(message.source),
      content: message.content ?? '',
      createdAt: message.createdAt,
      triggerMessageId: message.triggerMessageId ?? null,
    })),
  ).filter((turn) => turn.ai);

  return turns.slice(0, Math.max(0, maxTurns)).map((turn) => ({
    ...context,
    turn: turn.turn,
    question: turn.user.content.slice(0, questionLimit),
    answer: renderAnswer(
      turn.ai?.content ?? '',
      turn.ai ? metaById.get(turn.ai.id) : undefined,
      answerLimit,
    ),
  }));
}
