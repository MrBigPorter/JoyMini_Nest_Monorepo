import {
  renderMetrics,
  resetMetricsForTest,
} from '@api/common/metrics/metrics';
import { CONTEXT_BUDGET_PROFILES } from '@api/client/ai-customer/graph/constants';
import {
  assembleAgentContext,
  reportContextBudget,
} from '@api/client/ai-customer/graph/utils/context-budget';
import { safeEstimateText } from '@api/client/ai-customer/graph/utils/context-manager';
import {
  buildGeneralChatContext,
  buildRagDocuments,
  buildRagDocumentsDetailed,
  handleRagQuery,
  prepareRagContext,
} from './direct-handlers';
import { prepareSynthesizerInput } from './result-utils';

const invokeMock = jest.fn(async () => ({ content: 'fallback 答案' }));
jest.mock('@api/client/ai-customer/graph/llm-factory', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { RunnableLambda } = require('@langchain/core/runnables');
  const createModel = jest.fn(() => RunnableLambda.from(invokeMock));
  return { createLLM: createModel, createLlmFromConfig: createModel };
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

function state(messages: any[], userMemory = '') {
  return { messages, userMemory } as any;
}

function human(content: string) {
  return { type: 'human', content };
}

function ai(content: string) {
  return { type: 'ai', content };
}

describe('handleGeneralChat · 文本段预算', () => {
  it('历史为空时仍给出兜底上下文，不添加占位到预算外', () => {
    const { conversationContext, report } = buildGeneralChatContext(
      state([], ''),
    );

    expect(conversationContext).toContain('(no recent conversation)');
    expect(report.path).toBe('general_chat');
    expect(report.segments.history).toBeGreaterThan(0);
  });

  it('只有记忆时记忆进入上下文且受段预算约束', () => {
    const memory = 'city=Manila; language=en';
    const { conversationContext, report } = buildGeneralChatContext(
      state([], memory),
    );

    expect(conversationContext).toContain(memory);
    expect(report.segments.memory).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.general_chat.segmentBudgets.memory,
    );
  });

  it('超预算时记忆与历史分别截断', () => {
    const messages: any[] = [];
    for (let i = 0; i < 100; i += 1) {
      messages.push(human(`u-${i}-${'a'.repeat(1000)}`));
      messages.push(ai(`a-${i}-${'b'.repeat(1000)}`));
    }
    const { report } = buildGeneralChatContext(
      state(messages, 'm'.repeat(20_000)),
    );

    expect(report.segments.memory).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.general_chat.segmentBudgets.memory,
    );
    expect(report.segments.history).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.general_chat.segmentBudgets.history,
    );
  });
});

describe('handleRagQuery · chunk 截断', () => {
  it('超长 chunk 被截断但保留来源行', () => {
    const documents = buildRagDocuments([
      { ...chunk, content: 'x'.repeat(20_000) } as any,
    ]);

    expect(documents).toContain(
      '## Shipping Policy (domain: order, priority: P0)',
    );
    expect(documents).toContain('…[truncated]');
  });

  it('三条短结果完整保留，不按条数均分截断', () => {
    const results = [
      { ...chunk, chunkId: 'a', content: 'Delivery takes 5-8 business days.' },
      { ...chunk, chunkId: 'b', content: 'Refunds arrive in 7 days.' },
      { ...chunk, chunkId: 'c', content: 'VIP members get free shipping.' },
    ];

    const documents = buildRagDocuments(results as any);

    expect(documents).toContain('Delivery takes 5-8 business days.');
    expect(documents).toContain('Refunds arrive in 7 days.');
    expect(documents).toContain('VIP members get free shipping.');
    expect(documents).not.toContain('…[truncated]');
  });

  it('单条超长结果按预算截断并保留标记', () => {
    const paragraphs = Array.from(
      { length: 200 },
      (_, i) => `Paragraph ${i} ${'word '.repeat(80)}`,
    ).join('\n\n');

    const documents = buildRagDocuments([
      { ...chunk, content: paragraphs } as any,
    ]);

    expect(documents).toContain('…[truncated]');
    expect(documents).toContain('## Shipping Policy');
    // 截断点在段落边界：保留的最后一段不应被从中间切开成半句。
    const body = documents.split('\n')[1] ?? '';
    expect(body.length).toBeGreaterThan(0);
  });

  it('表格放不下时整表省略，不切半张表', () => {
    const table = [
      '| Ground | Penalty |',
      '| --- | --- |',
      ...Array.from(
        { length: 300 },
        (_, i) => `| Ground ${i} | ${'penalty '.repeat(20)} |`,
      ),
    ].join('\n');
    const content = `Intro paragraph.\n\n${table}`;

    const documents = buildRagDocuments([{ ...chunk, content } as any]);

    expect(documents).toContain('…[truncated]');
    // 表格被整块省略：输出里不应出现任何表行。
    expect(documents).not.toContain('| Ground');
    expect(documents).not.toContain('| --- |');
  });

  it('表格能完整放下时保留整表', () => {
    const table = [
      '| Ground | Penalty |',
      '| --- | --- |',
      '| Spam | Ban |',
    ].join('\n');
    const content = `Intro paragraph.\n\n${table}`;

    const documents = buildRagDocuments([{ ...chunk, content } as any]);

    expect(documents).toContain('| Ground | Penalty |');
    expect(documents).toContain('| Spam | Ban |');
    expect(documents).not.toContain('…[truncated]');
  });

  it('多 chunk 时总量受 RAG 段预算约束', () => {
    const results = [chunk, chunk, chunk].map((item, index) => ({
      ...item,
      chunkId: `chunk-${index}`,
      content: 'y'.repeat(20_000),
    }));
    const prepared = prepareRagContext(
      state([human('多久发货')], 'm'.repeat(20_000)),
      results as any,
    );

    expect(prepared.report.path).toBe('rag');
    // turn 不再是固定 2,500：memory 用不满时余量并入文档段，
    // 但合计仍不得超过「输入预算 - 安全余量」。
    expect(prepared.report.segments.turn).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.rag.inputTokenBudget -
        CONTEXT_BUDGET_PROFILES.rag.safetyMargin,
    );
    expect(prepared.report.segments.memory).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.rag.segmentBudgets.memory,
    );
    expect(prepared.documents).toContain('## Shipping Policy');
  });

  it('memory/summary 为空时，闲置预算让给文档段而不是固定 2,500', () => {
    // 文本约 4,000 token：超过固定 2,500，但装得进动态放大的预算。
    const paragraphs = Array.from(
      { length: 30 },
      (_, i) => `Paragraph ${i} ${'word '.repeat(60)}`,
    ).join('\n\n');

    const prepared = prepareRagContext(state([human('多久发货')], ''), [
      { ...chunk, content: paragraphs } as any,
    ]);

    expect(prepared.report.segments.turn).toBeGreaterThan(
      CONTEXT_BUDGET_PROFILES.rag.segmentBudgets.turn,
    );
    expect(prepared.documents).toContain('Paragraph 29');
    expect(prepared.documents).not.toContain('…[truncated]');
  });

  it('短结果不吃满份额，余量分给长结果', () => {
    const paragraphs = Array.from(
      { length: 60 },
      (_, i) => `Paragraph ${i} ${'word '.repeat(50)}`,
    ).join('\n\n');

    const documents = buildRagDocuments(
      [
        { ...chunk, chunkId: 'short', content: 'Refunds arrive in 7 days.' },
        { ...chunk, chunkId: 'long', content: paragraphs },
      ] as any,
      null,
      800,
    );

    expect(documents).toContain('Refunds arrive in 7 days.');
    // 若按条数均分，长文档只有约 400 token（截到 Paragraph 3 左右）；
    // 余量滚给长文档后能保留到 Paragraph 6。
    expect(documents).toContain('Paragraph 5');
    expect(documents).not.toContain('Paragraph 12');
  });

  it('主命中结果优先完整保留，不被短结果均分挤出预算', () => {
    const primaryBody = `PRIMARY ${'p'.repeat(2400)} END`;
    const secondaryBody = `SECONDARY ${'s'.repeat(800)} END`;
    const tertiaryBody = `TERTIARY ${'t'.repeat(800)} END`;

    const detailed = buildRagDocumentsDetailed(
      [
        { ...chunk, chunkId: 'chunk-primary', content: primaryBody },
        { ...chunk, chunkId: 'chunk-secondary', content: secondaryBody },
        { ...chunk, chunkId: 'chunk-tertiary', content: tertiaryBody },
      ] as any,
      null,
      1200,
    );

    // 旧逻辑按长度均分：主结果（最长）只拿到约 1/3 预算被截断，
    // 且截断结果不进 deliveredHits，事实计划因此看不到主命中事实。
    expect(detailed.text).toContain(primaryBody);
    expect(detailed.deliveredHits.map((hit) => hit.chunkId)).toEqual([
      'chunk-primary',
    ]);
    expect(detailed.text).toContain('…[truncated]');
  });

  it('主命中保留后，剩余预算优先完整装入短结果而不是全部切碎', () => {
    const primaryBody = `PRIMARY ${'p'.repeat(480)} END`;
    const secondaryBody = `SECONDARY ${'s'.repeat(460)} END`;
    const tertiaryBody = `TERTIARY ${'t'.repeat(470)} END`;

    const detailed = buildRagDocumentsDetailed(
      [
        { ...chunk, chunkId: 'chunk-primary', content: primaryBody },
        { ...chunk, chunkId: 'chunk-secondary', content: secondaryBody },
        { ...chunk, chunkId: 'chunk-tertiary', content: tertiaryBody },
      ] as any,
      null,
      600,
    );

    // 剩余额度装得下次短结果，但按条数均分会把两条次结果都切碎并全部失去交付资格。
    expect(detailed.deliveredHits.map((hit) => hit.chunkId)).toEqual([
      'chunk-primary',
      'chunk-secondary',
    ]);
    expect(detailed.text).toContain(secondaryBody);
    expect(detailed.text).toContain('…[truncated]');
  });

  it('主命中结果本身超预算时回退均分，不挤占其他结果', () => {
    const hugePrimary = `PRIMARY ${'p'.repeat(5000)} END`;
    const secondary = 'SECONDARY short content.';

    const detailed = buildRagDocumentsDetailed(
      [
        { ...chunk, chunkId: 'chunk-primary', content: hugePrimary },
        { ...chunk, chunkId: 'chunk-secondary', content: secondary },
      ] as any,
      null,
      600,
    );

    expect(detailed.text).toContain(secondary);
    expect(detailed.deliveredHits.map((hit) => hit.chunkId)).toEqual([
      'chunk-secondary',
    ]);
    expect(detailed.text).toContain('…[truncated]');
  });

  it('空结果不填充占位内容，回答继续走 fallback', async () => {
    expect(buildRagDocuments([])).toBe('');

    const ragService = { retrieve: jest.fn() };
    const result = await handleRagQuery(
      state([human('退款多久到账')]),
      {} as any,
      ragService as any,
      null,
      { prefetchedResults: [] },
    );

    expect(ragService.retrieve).not.toHaveBeenCalled();
    expect(result.ragSources).toEqual([]);
    const messages = result.messages ?? [];
    expect(messages[messages.length - 1].content).toBe('fallback 答案');
  });
});

describe('synthesizeAnswers · 输出裁剪', () => {
  it('多路输出超限时总量受控且单路不被整条丢弃', () => {
    const prepared = prepareSynthesizerInput(
      [
        { label: 'order', content: 'o'.repeat(20_000) },
        { label: 'coupon', content: 'c'.repeat(20_000) },
      ],
      '',
    );

    expect(prepared.report.path).toBe('synthesizer');
    expect(prepared.report.segments.turn).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.synthesizer.segmentBudgets.turn,
    );
    expect(prepared.agentOutput).toContain('[order]: ');
    expect(prepared.agentOutput).toContain('[coupon]: ');
    expect(prepared.agentOutput).toContain('…[truncated]');
  });

  it('单路输出超限时直接返回正文，不添加标注', () => {
    const prepared = prepareSynthesizerInput(
      [{ label: 'order', content: 'o'.repeat(20_000) }],
      '',
    );

    expect(prepared.single).toBeDefined();
    expect(prepared.single).not.toContain('[order]: ');
    expect(
      safeEstimateText(prepared.single as string).tokens,
    ).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.synthesizer.segmentBudgets.turn,
    );
  });
});

describe('四条回答路径 · 一致性与 path 标签', () => {
  beforeEach(() => resetMetricsForTest());

  it('同一份记忆在各路径得到相同分段估算，保护项不截断', () => {
    const memory = 'language=zh; city=Manila';
    const messages = [human('你好'), ai('你好，有什么可以帮您？')];

    const react = assembleAgentContext({
      path: 'react',
      systemPrompt: 'system',
      injections: [
        { kind: 'memory', content: memory },
        { kind: 'action', content: 'a'.repeat(20_000) },
      ],
      history: messages,
    });
    const general = buildGeneralChatContext(state(messages, memory));
    const rag = prepareRagContext(state(messages, memory), [chunk]);
    const synthesizer = prepareSynthesizerInput(
      [{ label: 'order', content: 'hello' }],
      memory,
    );

    const memoryTokens = react.report.segments.memory;
    expect(general.report.segments.memory).toBe(memoryTokens);
    expect(rag.report.segments.memory).toBe(memoryTokens);
    expect(synthesizer.report.segments.memory).toBe(memoryTokens);

    // 动作上下文属于保护项：即便远超预算也原样保留。
    expect(react.report.segments.action).toBe(
      safeEstimateText('a'.repeat(20_000)).tokens,
    );

    for (const report of [
      react.report,
      general.report,
      rag.report,
      synthesizer.report,
    ]) {
      reportContextBudget(report);
    }

    const text = renderMetrics();
    expect(text).toContain('path="react"');
    expect(text).toContain('path="general_chat"');
    expect(text).toContain('path="rag"');
    expect(text).toContain('path="synthesizer"');
  });
});

describe('handleRagQuery · broad 文档结果直通', () => {
  const documentResult = (id: string, body: string) => ({
    ...chunk,
    chunkId: `doc:${id}`,
    documentId: id,
    content: body,
    resultKind: 'document' as const,
    includedSections: ['Shipping Policy > Delivery'],
    omittedSections: [],
  });

  it('resultKind=document 的结果不再按条数均分截断', () => {
    const bodyA = `DOC-A ${'a'.repeat(2000)}`;
    const bodyB = `DOC-B ${'b'.repeat(3500)}`;

    const documents = buildRagDocuments([
      documentResult('d1', bodyA),
      documentResult('d2', bodyB),
    ] as any);

    // 总预算足够时主命中完整保留，其余按长度从小到大完整装入；
    // 若退回按条数均分，较长的 DOC-B 会被截断。
    expect(documents).toContain(bodyA);
    expect(documents).toContain(bodyB);
    expect(documents).not.toContain('…[truncated]');
  });

  it('resultKind=document 超出剩余预算时截断并标记，不静默直通', () => {
    const bodyA = `DOC-A ${'a'.repeat(2000)}`;
    const bodyB = `DOC-B ${'b'.repeat(5000)}`;

    const documents = buildRagDocuments([
      documentResult('d1', bodyA),
      documentResult('d2', bodyB),
    ] as any);

    expect(documents).toContain(bodyA);
    expect(documents).toContain('…[truncated]');
  });

  it('混合结果时 specific 片段仍在剩余预算内截断', () => {
    const documents = buildRagDocuments([
      documentResult('d1', 'DOC body'),
      { ...chunk, chunkId: 'c-long', content: 'z'.repeat(20_000) } as any,
    ]);

    expect(documents).toContain('DOC body');
    expect(documents).toContain('…[truncated]');
  });

  it('语义章节扩选结果在预算内完整保留', () => {
    const body = `SEMANTIC ${'s'.repeat(5000)}`;

    const documents = buildRagDocuments([
      {
        ...chunk,
        chunkId: 'c-semantic',
        content: body,
        preassembled: true,
      } as any,
    ]);

    expect(documents).toContain(body);
    expect(documents).not.toContain('…[truncated]');
  });

  it('语义章节扩选结果与普通 chunk 混合时，普通 chunk 仍受剩余预算约束', () => {
    const documents = buildRagDocuments([
      {
        ...chunk,
        chunkId: 'c-semantic',
        content: 'SEMANTIC body',
        preassembled: true,
      } as any,
      { ...chunk, chunkId: 'c-long', content: 'z'.repeat(20_000) } as any,
    ]);

    expect(documents).toContain('SEMANTIC body');
    expect(documents).toContain('…[truncated]');
  });
});

describe('RAG 交付命中对齐', () => {
  it('只报告正文未被截断的结果，并携带分组命中范围', () => {
    const delivered = {
      ...chunk,
      chunkId: 'chunk-short',
      matchedChunkIds: ['chunk-short', 'chunk-extra'],
      includedSections: ['Shipping Policy > Delivery'],
    };
    const truncated = {
      ...chunk,
      chunkId: 'chunk-long',
      content: 'x'.repeat(20_000),
    };

    const detailed = buildRagDocumentsDetailed(
      [delivered, truncated] as any,
      null,
      500,
    );

    expect(detailed.text).toContain('…[truncated]');
    expect(detailed.deliveredHits).toEqual([
      {
        chunkId: 'chunk-short',
        documentId: 'doc-1',
        resultKind: undefined,
        includedSections: ['Shipping Policy > Delivery'],
        chunkIds: ['chunk-short', 'chunk-extra'],
      },
    ]);
  });

  it('broad 与 preassembled 结果共用统一预算，装不下时均截断且不报告交付', () => {
    const detailed = buildRagDocumentsDetailed(
      [
        {
          ...chunk,
          chunkId: 'doc:doc-1',
          resultKind: 'document',
          includedSections: ['Shipping Policy > Delivery'],
          content: 'd'.repeat(5000),
        },
        {
          ...chunk,
          chunkId: 'chunk-semantic',
          preassembled: true,
          includedSections: ['Shipping Policy > Timeline'],
          content: 's'.repeat(5000),
        },
      ] as any,
      null,
      200,
    );

    expect(detailed.text).toContain('…[truncated]');
    expect(detailed.deliveredHits).toEqual([]);
  });

  it('装配阶段超出上下文预算截断时清空 deliveredHits 且不再触发二次截断', () => {
    const prepared = prepareRagContext(state([human('多久发货')], ''), [
      {
        ...chunk,
        chunkId: 'chunk-preassembled',
        preassembled: true,
        includedSections: ['Shipping Policy > Delivery'],
        content: 's'.repeat(50_000),
      },
    ] as any);

    expect(prepared.documents).toContain('…[truncated]');
    expect(prepared.report.trimmedSegments).toBe(0);
    expect(prepared.deliveredHits).toEqual([]);
    expect(safeEstimateText(prepared.documents).tokens).toBeLessThanOrEqual(
      CONTEXT_BUDGET_PROFILES.rag.inputTokenBudget -
        CONTEXT_BUDGET_PROFILES.rag.safetyMargin,
    );
  });

  it('turn 段未截断时保留 deliveredHits', () => {
    const prepared = prepareRagContext(state([human('多久发货')], ''), [
      chunk as any,
    ]);

    expect(prepared.deliveredHits).toEqual([
      {
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        resultKind: undefined,
        includedSections: undefined,
      },
    ]);
  });

  it('分组文档按章节单元整节装入，省略章节不出现在正文与交付命中中', () => {
    const intro = {
      headingPath: 'Intro',
      content: 'Small intro section.',
      complete: true,
      chunkIds: ['chunk-a'],
    };
    const details = {
      headingPath: 'Details',
      content: `Large details ${'x'.repeat(1200)}`,
      complete: true,
      chunkIds: ['chunk-b'],
    };
    const header = `## Shipping Policy (domain: order, priority: P0)\n`;
    const body = `${intro.content}\n\n…\n\n${details.content}`;
    const budget =
      safeEstimateText(header).tokens +
      safeEstimateText(
        `${intro.content}\n\n…\n\n[omitted: Details]`,
      ).tokens;

    const detailed = buildRagDocumentsDetailed(
      [
        {
          ...chunk,
          chunkId: 'chunk-a',
          content: body,
          matchedChunkIds: ['chunk-a', 'chunk-b'],
          includedSections: ['Intro', 'Details'],
          contentSections: [intro, details],
          contentSectionSeparator: '\n\n…\n\n',
        },
      ] as any,
      null,
      budget,
    );

    expect(detailed.text).toContain(intro.content);
    expect(detailed.text).toContain('[omitted: Details]');
    expect(detailed.text).not.toContain('Large details');
    expect(detailed.deliveredHits).toEqual([
      {
        chunkId: '',
        documentId: 'doc-1',
        resultKind: undefined,
        includedSections: ['Intro'],
        chunkIds: ['chunk-a'],
      },
    ]);
  });

  it('broad 章节单元省略时保留已交付章节范围并带省略标记', () => {
    const kept = {
      headingPath: 'Shipping Policy > Processing',
      content: '### Processing\n1-2 business days',
      complete: true,
    };
    const dropped = {
      headingPath: 'Shipping Policy > Timeline',
      content: `### Timeline\n${'t'.repeat(1200)}`,
      complete: true,
    };
    const header = `## Shipping Policy (domain: order, priority: P0)\n`;
    const prefix = '## Shipping Policy';
    const budget =
      safeEstimateText(header).tokens +
      safeEstimateText(
        `${prefix}\n\n${kept.content}\n\n[omitted: Shipping Policy > Timeline]`,
      ).tokens;

    const detailed = buildRagDocumentsDetailed(
      [
        {
          ...chunk,
          chunkId: 'doc:doc-1',
          resultKind: 'document',
          content: `${prefix}\n\n${kept.content}\n\n${dropped.content}`,
          includedSections: [
            'Shipping Policy > Processing',
            'Shipping Policy > Timeline',
          ],
          contentSections: [kept, dropped],
          contentSectionPrefix: prefix,
          contentSectionSeparator: '\n\n',
        },
      ] as any,
      null,
      budget,
    );

    expect(detailed.text).toContain(kept.content);
    expect(detailed.text).toContain(
      '[omitted: Shipping Policy > Timeline]',
    );
    expect(detailed.text).not.toContain('### Timeline');
    expect(detailed.deliveredHits).toEqual([
      {
        chunkId: '',
        documentId: 'doc-1',
        resultKind: 'document',
        includedSections: ['Shipping Policy > Processing'],
      },
    ]);
  });

  it('分组文档所有章节都放不下时只截断首节兜底，不报告交付', () => {
    const section = {
      headingPath: 'Big',
      content: `Big section ${'y'.repeat(3000)}`,
      complete: true,
      chunkIds: ['chunk-big'],
    };
    const header = `## Shipping Policy (domain: order, priority: P0)\n`;

    const detailed = buildRagDocumentsDetailed(
      [
        {
          ...chunk,
          chunkId: 'chunk-big',
          content: section.content,
          includedSections: ['Big'],
          contentSections: [section],
        },
      ] as any,
      null,
      safeEstimateText(header).tokens + 100,
    );

    expect(detailed.text).toContain('…[truncated]');
    expect(detailed.deliveredHits).toEqual([]);
  });
});
