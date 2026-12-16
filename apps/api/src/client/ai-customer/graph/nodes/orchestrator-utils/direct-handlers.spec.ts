import { HumanMessage } from '@langchain/core/messages';
import {
  buildGeneralChatContext,
  handleGeneralChat,
  handleRagQuery,
  prepareRagContext,
  retrieveKnowledge,
  toRagCitations,
} from './direct-handlers';
import { createLlmFromConfig } from '@api/client/ai-customer/graph/llm-factory';

// 合成/生成阶段的模型调用：必须包成 Runnable，pipe 才会真正走 invoke。
const invokeMock = jest.fn(async () => ({ content: '答案：5-8 个工作日。' }));
jest.mock('@api/client/ai-customer/graph/llm-factory', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { RunnableLambda } = require('@langchain/core/runnables');
  const createModel = jest.fn(() => RunnableLambda.from(invokeMock));
  return { createLLM: createModel, createLlmFromConfig: createModel };
});

jest.mock('@api/admin/ai-config/ai-config.runtime', () => ({
  getAiConfig: jest.fn(),
}));

import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';

describe('toRagCitations', () => {
  it('保留引用元数据，并截断内容预览', () => {
    const longContent = 'x'.repeat(1800);
    const citations = toRagCitations([
      {
        chunkId: 'chunk-1',
        chunkIndex: 0,
        content: longContent,
        documentId: 'doc-1',
        title: 'Refund Policy',
        domain: 'order',
        docId: 'refund-policy',
        keywords: ['refund'],
        priority: 'P0',
        contentType: 'policy',
        score: 0.91,
      },
    ]);

    expect(citations).toEqual([
      {
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        docId: 'refund-policy',
        title: 'Refund Policy',
        domain: 'order',
        score: 0.91,
        content: 'x'.repeat(1500),
      },
    ]);
  });
});

const chunk = {
  chunkId: 'chunk-1',
  chunkIndex: 0,
  content: 'Delivery takes 5-8 business days.',
  documentId: 'doc-1',
  title: 'Shipping Policy',
  domain: 'order',
  docId: 'shipping-policy',
  keywords: ['shipping'],
  priority: 'P0',
  contentType: 'policy',
  score: 0.9,
};

describe('retrieveKnowledge · 双语检索', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getAiConfig as jest.Mock).mockReset();
  });

  it('改写成功 → 原问句 + 英文变体一起检索', async () => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };
    const rewriteService = { rewrite: jest.fn(async () => 'shipping time') };

    const results = await retrieveKnowledge(
      '多久发货',
      ragService as any,
      rewriteService as any,
    );

    expect(ragService.retrieve).toHaveBeenCalledWith('多久发货', {
      topK: 5,
      queryVariants: ['shipping time'],
    });
    expect(results).toEqual([chunk]);
  });

  it('改写失败 → 只用原问句，不阻塞检索', async () => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };
    const rewriteService = {
      rewrite: jest.fn(async () => {
        throw new Error('model timeout');
      }),
    };

    await retrieveKnowledge(
      '多久发货',
      ragService as any,
      rewriteService as any,
    );

    expect(ragService.retrieve).toHaveBeenCalledWith('多久发货', {
      topK: 5,
      queryVariants: undefined,
    });
  });

  it('没有改写服务 → 只用原问句', async () => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };

    await retrieveKnowledge('多久发货', ragService as any);

    expect(ragService.retrieve).toHaveBeenCalledWith('多久发货', {
      topK: 5,
      queryVariants: undefined,
    });
  });

  it('配置中心改 answerTopK → 检索条数跟随配置', async () => {
    (getAiConfig as jest.Mock).mockReturnValue(8);
    const ragService = { retrieve: jest.fn(async () => [chunk]) };

    await retrieveKnowledge('多久发货', ragService as any);

    expect(ragService.retrieve).toHaveBeenCalledWith('多久发货', {
      topK: 8,
      queryVariants: undefined,
    });
  });
});

describe('handleRagQuery · 预取结果复用', () => {
  beforeEach(() => jest.clearAllMocks());

  const state = (text: string) =>
    ({ messages: [new HumanMessage(text)], userMemory: '' }) as any;

  it('传入预取结果时不再检索一次', async () => {
    const ragService = { retrieve: jest.fn() };

    const result = await handleRagQuery(
      state('退款多久到账'),
      {} as any,
      ragService as any,
      null,
      {
        prefetchedResults: [chunk],
      },
    );

    expect(ragService.retrieve).not.toHaveBeenCalled();
    expect(result.ragSources?.map((s: any) => s.docId)).toEqual([
      'shipping-policy',
    ]);
  });

  it('RAG 回答使用 temperature 0 降低生成波动', async () => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };

    await handleRagQuery(
      state('退款多久到账'),
      {} as any,
      ragService as any,
      null,
      {},
    );

    expect(createLlmFromConfig).toHaveBeenCalledWith(expect.anything(), {
      temperature: 0,
    });
  });

  it('改写失败不影响用户可见回答', async () => {
    const ragService = { retrieve: jest.fn(async () => [chunk]) };
    const rewriteOk = { rewrite: jest.fn(async () => 'shipping time') };
    const rewriteFails = { rewrite: jest.fn(async () => null) };

    const withRewrite = await handleRagQuery(
      state('退款多久到账'),
      {} as any,
      ragService as any,
      null,
      { queryRewriteService: rewriteOk as any },
    );
    const withoutRewrite = await handleRagQuery(
      state('退款多久到账'),
      {} as any,
      ragService as any,
      null,
      { queryRewriteService: rewriteFails as any },
    );

    const lastContent = (r: any) => r.messages[r.messages.length - 1].content;
    expect(lastContent(withRewrite)).toBe(lastContent(withoutRewrite));
  });
});

describe('direct-handlers · 同轮上下文覆盖', () => {
  const oldState = {
    activeEntity: '',
    slots: { codeword: '旧暗号' },
    corrections: [],
    unresolved: [],
  };
  const nextState = {
    ...oldState,
    slots: { codeword: '紫色小猫' },
  };

  const stateWith = (contextState: any) =>
    ({
      messages: [new HumanMessage('你好')],
      userMemory: '',
      rollingSummary: '',
      pendingConfirm: null,
      contextState,
    }) as any;

  const logger = () =>
    ({ log: jest.fn(), debug: jest.fn(), warn: jest.fn() }) as any;

  beforeEach(() => jest.clearAllMocks());

  it('buildGeneralChatContext 优先使用传入状态', () => {
    const { conversationContext } = buildGeneralChatContext(
      stateWith(oldState),
      nextState,
    );

    expect(conversationContext).toContain('紫色小猫');
    expect(conversationContext).not.toContain('旧暗号');
  });

  it('prepareRagContext 优先使用传入状态', () => {
    const { summary } = prepareRagContext(
      stateWith(oldState),
      [chunk],
      null,
      nextState,
    );

    expect(summary).toContain('紫色小猫');
    expect(summary).not.toContain('旧暗号');
  });

  it('handleGeneralChat 把传入状态注入 prompt', async () => {
    await handleGeneralChat(
      stateWith(oldState),
      {} as any,
      logger(),
      nextState,
    );

    const calls = invokeMock.mock.calls as any[];
    const rendered = JSON.stringify(calls[calls.length - 1]?.[0]);
    expect(rendered).toContain('紫色小猫');
    expect(rendered).not.toContain('旧暗号');
  });

  it('handleRagQuery 的 fallback 也使用传入状态', async () => {
    const ragService = { retrieve: jest.fn(async () => []) };

    await handleRagQuery(
      stateWith(oldState),
      {} as any,
      ragService as any,
      null,
      undefined,
      nextState,
    );

    const calls = invokeMock.mock.calls as any[];
    const rendered = JSON.stringify(calls[calls.length - 1]?.[0]);
    expect(rendered).toContain('紫色小猫');
    expect(rendered).not.toContain('旧暗号');
  });
});
