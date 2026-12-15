import { HumanMessage } from '@langchain/core/messages';
import {
  createIntentRouterNode,
  isShortFollowUpInput,
  shouldStickToPreviousIntent,
} from './intent-router.node';
import { IntentClassifier } from '@api/client/ai-customer/graph/utils/intent-classifier';

jest.mock('uuid', () => ({ v4: jest.fn(() => 'test-token') }));
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

function makeState(text: string, previousIntent: string) {
  return {
    messages: [new HumanMessage(text)],
    userId: 'u1',
    conversationId: 'c1',
    labels: [],
    intent: '',
    previousIntent,
  } as any;
}

describe('intent-router · 短回复意图粘性', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('识别中英文短回复', () => {
    expect(isShortFollowUpInput('宿务仓')).toBe(true);
    expect(isShortFollowUpInput('Metro Manila')).toBe(true);
    expect(isShortFollowUpInput('请问我的订单到哪里了')).toBe(false);
    expect(isShortFollowUpInput('show me my recent orders please')).toBe(false);
  });

  it('短回复被 embedding 判成 general 时继承上一轮域', () => {
    expect(
      shouldStickToPreviousIntent({
        userInput: '宿务仓',
        embeddingIntent: 'general',
        previousIntent: 'user',
      }),
    ).toBe(true);
  });

  it('明确切换域 / 转人工 / 长句不继承', () => {
    expect(
      shouldStickToPreviousIntent({
        userInput: '客服',
        embeddingIntent: 'general',
        previousIntent: 'user',
      }),
    ).toBe(false);
    expect(
      shouldStickToPreviousIntent({
        userInput: '查一下我的订单吧',
        embeddingIntent: 'general',
        previousIntent: 'user',
      }),
    ).toBe(false);
    expect(
      shouldStickToPreviousIntent({
        userInput: '宿务仓',
        embeddingIntent: 'user',
        previousIntent: 'user',
      }),
    ).toBe(false);
  });

  it('节点返回继承后的 intent 与 labels', async () => {
    jest.spyOn(IntentClassifier.prototype, 'classify').mockResolvedValue({
      method: 'embedding',
      intent: 'general',
      labels: [{ label: 'general', score: 0.82 }],
      rawTop5: [],
    } as any);
    const node = createIntentRouterNode(
      { type: 'online', model: 'deepseek-chat' } as any,
      {} as any,
      { aiSecurityEvent: { create: jest.fn() } } as any,
      {} as any,
    );

    const result = await node(makeState('宿务仓', 'user'));

    expect(result.intent).toBe('user');
    expect(result.labels).toEqual([
      { label: 'user', score: 0.82 },
      { label: 'general', score: 0.82 },
    ]);
  });
});
