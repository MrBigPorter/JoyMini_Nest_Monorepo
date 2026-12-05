import {
  ANSWER_CHAR_LIMIT,
  QUESTION_CHAR_LIMIT,
  buildCandidates,
  mulberry32,
  normalizeIntent,
  outcomeOf,
  productionWindow,
  seedForDate,
  stratifiedSelect,
  toTurnSamples,
  trafficOf,
  utcDayRange,
  type CandidateConversation,
  type SamplingCandidate,
  type SamplingMessage,
} from './production-sampling';

function candidate(
  conversationId: string,
  overrides: Partial<SamplingCandidate> = {},
): SamplingCandidate {
  return {
    conversationId,
    source: 'real',
    language: 'zh',
    intent: 'general',
    outcome: 'success',
    messageCount: 4,
    firstUser: `你好，我的订单 ${conversationId}`,
    ...overrides,
  };
}

function conversation(
  id: string,
  overrides: Partial<CandidateConversation> = {},
): CandidateConversation {
  return {
    id,
    messageCount: 4,
    firstUser: `你好，我的订单 ${id}`,
    ...overrides,
  };
}

function message(
  id: string,
  source: string,
  content: string,
  minute: number,
  extra: Partial<SamplingMessage> = {},
): SamplingMessage {
  return {
    id,
    source,
    content,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
    ...extra,
  };
}

describe('production-sampling · 可复现随机', () => {
  it('同一 seed 产出同一随机序列，不同 seed 不同', () => {
    const a = mulberry32(seedForDate('2026-12-04'));
    const b = mulberry32(seedForDate('2026-12-04'));
    const c = mulberry32(seedForDate('2026-12-05'));

    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect([a(), a(), a()]).not.toEqual([c(), c(), c()]);
  });

  it('UTC 单日窗口是 [date, date+1)', () => {
    const { start, end } = utcDayRange('2026-11-21');

    expect(start.toISOString()).toBe('2026-11-21T00:00:00.000Z');
    expect(end.toISOString()).toBe('2026-11-22T00:00:00.000Z');
  });

  it('默认窗口截止到 UTC 今天，且回溯天数有上限', () => {
    const now = new Date('2026-12-05T15:30:00.000Z');
    const window = productionWindow(now);

    expect(window.date).toBe('2026-12-05');
    expect(window.end.toISOString()).toBe('2026-12-05T00:00:00.000Z');
    expect(window.start.toISOString()).toBe('2026-11-28T00:00:00.000Z');
    expect(window.lookbackDays).toBe(7);

    expect(productionWindow(now, 999).lookbackDays).toBe(30);
    expect(productionWindow(now, 0).lookbackDays).toBe(1);
  });
});

describe('production-sampling · 分层轮转', () => {
  it('同一 seed 同一候选顺序选出同一批会话', () => {
    const candidates = [
      candidate('c1'),
      candidate('c2'),
      candidate('c3', { language: 'en', outcome: 'failure' }),
      candidate('c4', { language: 'en', outcome: 'failure' }),
    ];
    const first = stratifiedSelect(candidates, { limit: 3, seed: 42 });
    const second = stratifiedSelect(candidates, { limit: 3, seed: 42 });

    expect(first.map((item) => item.conversationId)).toEqual(
      second.map((item) => item.conversationId),
    );
    expect(new Set(first.map((item) => item.conversationId)).size).toBe(3);
  });

  it('分组 key 排序后轮转，小分层不会被大分层挤掉', () => {
    const candidates = [
      candidate('zh-1'),
      candidate('zh-2'),
      candidate('en-1', { language: 'en', outcome: 'failure' }),
    ];

    const selected = stratifiedSelect(candidates, { limit: 3, seed: 42 });

    expect(selected.map((item) => `${item.language}|${item.outcome}`)).toEqual([
      'en|failure',
      'zh|success',
      'zh|success',
    ]);
  });

  it('limit 超过候选数时返回全部候选', () => {
    const candidates = [candidate('c1'), candidate('c2')];
    expect(stratifiedSelect(candidates, { limit: 30, seed: 7 })).toHaveLength(
      2,
    );
  });
});

describe('production-sampling · 候选过滤', () => {
  const drillIds = new Set(['drill-1']);

  it('排除短会话、drill、空首问、重复首问与 unknown 语言', () => {
    const candidates = buildCandidates({
      conversations: [
        conversation('ok'),
        conversation('short', { messageCount: 1 }),
        conversation('drill-1'),
        conversation('no-user', { firstUser: '   ' }),
        conversation('dup', { firstUser: '你好，  我的订单 ok' }),
        conversation('unknown-lang', { firstUser: '12345' }),
        conversation('en', { firstUser: 'hello where is my order' }),
      ],
      drillConversationIds: drillIds,
      feedbackCounts: new Map(),
      latestIntentByConversation: new Map(),
    });

    expect(candidates.map((item) => item.conversationId)).toEqual(['ok', 'en']);
  });

  it('includeDrill 时保留演练会话', () => {
    const candidates = buildCandidates({
      conversations: [conversation('ok'), conversation('drill-1')],
      drillConversationIds: drillIds,
      feedbackCounts: new Map(),
      latestIntentByConversation: new Map(),
      includeDrill: true,
    });

    expect(candidates.map((item) => item.conversationId)).toEqual([
      'ok',
      'drill-1',
    ]);
  });

  it('默认纳入 real/sim/acceptance，显式 traffic 时只留对应来源', () => {
    const conversations = [
      conversation('real-1'),
      conversation('sim-1', {
        aiMetadata: { trafficSource: 'simulation_support_v1' },
      }),
      conversation('accept-1', {
        aiMetadata: { trafficSource: 'e2e_acceptance_v1' },
      }),
    ];
    const base = {
      conversations,
      drillConversationIds: [],
      feedbackCounts: new Map<string, number>(),
      latestIntentByConversation: new Map<string, string>(),
    };

    expect(buildCandidates(base).map((item) => item.source)).toEqual([
      'real',
      'sim',
      'acceptance',
    ]);
    expect(
      buildCandidates({ ...base, traffic: 'sim' }).map(
        (item) => item.conversationId,
      ),
    ).toEqual(['sim-1']);
    expect(
      buildCandidates({ ...base, traffic: 'real' }).map(
        (item) => item.conversationId,
      ),
    ).toEqual(['real-1']);
    expect(
      buildCandidates({ ...base, traffic: 'acceptance' }).map(
        (item) => item.conversationId,
      ),
    ).toEqual(['accept-1']);
  });

  it('意图归一化、流量与结果分层口径稳定', () => {
    const candidates = buildCandidates({
      conversations: [
        conversation('a', { handlerId: 'awaiting_human' }),
        conversation('b'),
      ],
      drillConversationIds: [],
      feedbackCounts: new Map([['b', 1]]),
      latestIntentByConversation: new Map([
        ['a', 'lucky-draw'],
        ['b', 'not-an-intent'],
      ]),
    });

    expect(candidates[0]).toMatchObject({
      intent: 'lucky',
      outcome: 'failure',
      source: 'real',
    });
    expect(candidates[1]).toMatchObject({
      intent: 'general',
      outcome: 'failure',
    });
    expect(outcomeOf({})).toBe('success');
    expect(normalizeIntent(undefined)).toBe('general');
    expect(trafficOf(null)).toBe('real');
    expect(trafficOf({ trafficSource: 'simulation_support_v1' })).toBe('sim');
    expect(trafficOf({ trafficSource: 'e2e_acceptance_v1' })).toBe(
      'acceptance',
    );
  });
});

describe('production-sampling · 轮次配对', () => {
  const context = {
    conversationId: 'conv-1',
    source: 'sim',
    language: 'zh',
    intent: 'general',
  };

  it('只取有 AI 回复的轮次，系统消息不算一轮', () => {
    const samples = toTurnSamples(context, [
      message('sys', 'system', '会话开始', 0),
      message('u1', 'user', '我的订单在哪', 1),
      message('a1', 'ai', '订单已发货', 2, { triggerMessageId: 'u1' }),
      message('u2', 'user', '帮我退款', 3),
    ]);

    expect(samples).toHaveLength(1);
    expect(samples[0]).toMatchObject({ turn: 1, question: '我的订单在哪' });
  });

  it('撤回的用户消息不占轮次，撤回的 AI 回复让该轮退出样本', () => {
    const samples = toTurnSamples(context, [
      message('u1', 'user', '我的订单在哪', 1),
      message('a1', 'ai', '订单已发货', 2, { triggerMessageId: 'u1' }),
      message('u2', 'user', '这句撤回了', 3, { isRecalled: true }),
      message('a2', 'ai', '已忽略', 4, { triggerMessageId: 'u2' }),
      message('u3', 'user', '帮我退款', 5),
      message('a3', 'ai', '退款已提交', 6, {
        triggerMessageId: 'u3',
        isRecalled: true,
      }),
    ]);

    expect(samples.map((sample) => sample.turn)).toEqual([1]);
  });

  it('确认卡片合并 meta 里的 title/fields/needsOtp', () => {
    const samples = toTurnSamples(context, [
      message('u1', 'user', '确认下单', 1),
      message('a1', 'ai', '请确认以下信息', 2, {
        triggerMessageId: 'u1',
        meta: {
          kind: 'confirm_card',
          title: '订单确认',
          fields: [{ label: '商品', value: 'A' }],
          needsOtp: true,
        },
      }),
    ]);

    expect(samples[0].answer).toContain('请确认以下信息');
    expect(samples[0].answer).toContain('[确认卡片] 订单确认');
    expect(samples[0].answer).toContain('- 商品：A');
    expect(samples[0].answer).toContain('- 需要短信验证码');
  });

  it('问题截断 1000、回答截断 2000，并遵守 maxTurns', () => {
    const longQuestion = '问'.repeat(1500);
    const longAnswer = '答'.repeat(3000);
    const samples = toTurnSamples(
      context,
      [
        message('u1', 'user', longQuestion, 1),
        message('a1', 'ai', longAnswer, 2, { triggerMessageId: 'u1' }),
        message('u2', 'user', '第二问', 3),
        message('a2', 'ai', '第二答', 4, { triggerMessageId: 'u2' }),
        message('u3', 'user', '第三问', 5),
        message('a3', 'ai', '第三答', 6, { triggerMessageId: 'u3' }),
      ],
      { maxTurns: 2 },
    );

    expect(samples).toHaveLength(2);
    expect(samples[0].question).toHaveLength(QUESTION_CHAR_LIMIT);
    expect(samples[0].answer).toHaveLength(ANSWER_CHAR_LIMIT);
    expect(samples[1].turn).toBe(2);
  });
});
